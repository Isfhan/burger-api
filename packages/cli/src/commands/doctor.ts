/** Doctor command — validates project structure and reports issues. */

import { Command } from 'commander';
import { existsSync, readFileSync } from 'fs';
import { join, relative, resolve, sep } from 'path';
import { pathToFileURL } from 'url';
import {
    CONVENTION_DEFAULTS,
    compareEntryAndBuildConfig,
    resolveBuildConfig,
} from '../utils/config';
import { scanApiRoutes, ensureAppDirEnv } from '../utils/scanner';
import { PROJECT_HINT } from '../utils/build/project';
import {
    ECOSYSTEM_VERSIONS,
    SECURITY_FIXES,
} from '../utils/ecosystem-versions';
import type { BuildConfig } from '../types/index';
import {
    success,
    error as logError,
    info,
    newline,
    header,
    warning,
} from '../utils/logger';

export interface CheckResult {
    name: string;
    /** false = an error that makes `doctor` exit 1. */
    pass: boolean;
    message: string;
    /**
     * For passing checks: `info` = optional/not applicable, `warning` =
     * works but likely a mistake. Absent = plain success.
     */
    severity?: 'info' | 'warning';
}

function check(
    name: string,
    pass: boolean,
    message: string,
    severity?: CheckResult['severity']
): CheckResult {
    return severity ? { name, pass, message, severity } : { name, pass, message };
}

const CONVENTION_EXTS = ['.ts', '.js', '.mjs'] as const;

/** Oldest Bun with the October 2026 security fixes. */
export const MIN_BUN = '1.4.4';

/** Oldest Node per release line with the October 2026 security fixes. */
const MIN_NODE: Record<number, string> = { 24: '24.22.1', 26: '26.12.1' };

/** Runtime version checks: Bun must be patched; an old Node is a warning. */
export function runtimeChecks(
    bunVersion: string,
    nodeVersion: string | undefined
): CheckResult[] {
    const results: CheckResult[] = [];
    const bunOk = Bun.semver.order(bunVersion, MIN_BUN) >= 0;
    results.push(
        check(
            'Bun version',
            bunOk,
            bunOk
                ? bunVersion
                : `${bunVersion} is older than ${MIN_BUN} and misses security fixes. Run: bun upgrade`
        )
    );
    if (nodeVersion) {
        const version = nodeVersion.replace(/^v/, '');
        const major = Number.parseInt(version, 10);
        const min = MIN_NODE[major];
        const ok =
            major > 26 ||
            (min !== undefined && Bun.semver.order(version, min) >= 0);
        results.push(
            ok
                ? check('Node version', true, version)
                : check(
                      'Node version',
                      true,
                      `${version} misses security fixes. Use Node ${MIN_NODE[24]}+ or ${MIN_NODE[26]}+ for the node target`,
                      'warning'
                  )
        );
    }
    return results;
}

/** `node --version`, or undefined when Node is not installed. */
function installedNodeVersion(): string | undefined {
    try {
        const out = Bun.spawnSync(['node', '--version'], {
            stdout: 'pipe',
            stderr: 'ignore',
        });
        return out.success ? out.stdout.toString().trim() : undefined;
    } catch {
        return undefined;
    }
}

/** Finds the first existing file among `${cwd}/${base}${ext}` for each ext. */
function findExisting(
    cwd: string,
    base: string,
    exts: readonly string[]
): string | undefined {
    return exts.find((ext) => existsSync(join(cwd, `${base}${ext}`)));
}

/** Resolve a scan dir like the runtime: project root first, then src/. */
function resolveDir(cwd: string, dir: string): string | undefined {
    const fromCwd = resolve(cwd, dir);
    if (existsSync(fromCwd)) return fromCwd;
    const fromSrc = resolve(cwd, 'src', dir);
    return existsSync(fromSrc) ? fromSrc : undefined;
}

/** Route handler exports the framework registers (uppercase only). */
const HANDLER_METHODS = [
    'GET',
    'POST',
    'PUT',
    'DELETE',
    'PATCH',
    'HEAD',
    'OPTIONS',
] as const;

/**
 * Export mistakes the runtime warns about: a lowercase method name (`get`) or
 * a non-function uppercase method (`const POST = {}`) is ignored, so the route
 * answers 405.
 */
function handlerExportIssues(mod: Record<string, unknown>): string[] {
    const issues: string[] = [];
    for (const key of Object.keys(mod)) {
        const upper = key.toUpperCase();
        if (!(HANDLER_METHODS as readonly string[]).includes(upper)) continue;
        if (key !== upper) {
            issues.push(
                `export "${key}" is ignored. Handler exports must be uppercase: ${upper}`
            );
        } else if (typeof mod[key] !== 'function') {
            issues.push(
                `export "${key}" is not a function and is ignored. Export a handler: export async function ${key}(ctx) { ... }`
            );
        }
    }
    return issues;
}

interface LoadedModule {
    module?: Record<string, unknown>;
    error?: string;
}

/** Import a module; returns it, or the error message when it does not load. */
async function loadModule(file: string): Promise<LoadedModule> {
    try {
        const mod = (await import(
            pathToFileURL(file).href
        )) as Record<string, unknown>;
        return { module: mod };
    } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
    }
}

/** Shortens absolute project paths in a message to project-relative ones. */
function relativeToProject(message: string, cwd: string): string {
    const short = message.split(resolve(cwd) + sep).join('');
    return sep === '\\' ? short.split('\\').join('/') : short;
}

/** The closing line of the doctor report. */
export function doctorSummary(errors: number, warnings: number): string {
    const n = (count: number, word: string) =>
        `${count} ${word}${count === 1 ? '' : 's'}`;
    if (errors === 0) {
        return warnings === 0
            ? 'All checks passed! Project is ready.'
            : `No errors, ${n(warnings, 'warning')}. See above.`;
    }
    return warnings === 0
        ? `${n(errors, 'error')} found.`
        : `${n(errors, 'error')} and ${n(warnings, 'warning')} found.`;
}

export async function runChecks(cwd: string): Promise<CheckResult[]> {
    const results: CheckResult[] = [];
    const rel = (p: string) => relative(cwd, p).split('\\').join('/');

    results.push(...runtimeChecks(Bun.version, installedNodeVersion()));

    // 1. package.json
    const hasPkg = existsSync(join(cwd, 'package.json'));
    results.push(
        check(
            'package.json',
            hasPkg,
            hasPkg
                ? 'Found'
                : 'Not found. Run this from a BurgerAPI project directory'
        )
    );

    // 2. burger-api listed in package.json AND resolvable from the project
    try {
        const pkg = JSON.parse(
            readFileSync(join(cwd, 'package.json'), 'utf-8')
        );
        const depVersion =
            pkg.dependencies?.['burger-api'] ??
            pkg.devDependencies?.['burger-api'];
        let installed = false;
        let installedVersion: string | undefined;
        if (depVersion) {
            try {
                Bun.resolveSync('burger-api', cwd);
                installed = true;
                installedVersion = JSON.parse(
                    readFileSync(
                        join(cwd, 'node_modules', 'burger-api', 'package.json'),
                        'utf-8'
                    )
                ).version;
            } catch {
                // Resolvable but no readable package.json: keep the range.
            }
        }
        results.push(
            check(
                'burger-api installed',
                !!depVersion && installed,
                !depVersion
                    ? 'Not found in package.json dependencies. Run: bun add burger-api'
                    : installed
                      ? `Found ${installedVersion ?? `(${depVersion})`}`
                      : `Listed in package.json (${depVersion}) but not installed. Run: bun install`
            )
        );
    } catch {
        results.push(
            check('burger-api installed', false, 'Could not read package.json')
        );
    }

    // 3. burger.build.(ts|js) — must load when present
    const buildConfigFile = [
        'burger.build.ts',
        'burger.build.js',
        'burger.config.ts',
        'burger.config.js',
    ].find((name) => existsSync(join(cwd, name)));
    let config: BuildConfig = { ...CONVENTION_DEFAULTS };
    if (buildConfigFile) {
        try {
            config = await resolveBuildConfig(cwd, { throwOnError: true });
            results.push(check(buildConfigFile, true, 'Found'));
        } catch (err) {
            results.push(
                check(
                    buildConfigFile,
                    false,
                    `Could not load: ${err instanceof Error ? err.message : String(err)}`
                )
            );
        }
    } else {
        results.push(
            check(
                'burger.build.ts',
                true,
                'Not found (using convention defaults)',
                'info'
            )
        );
    }

    // 4. src/index.(ts|js|mjs)
    const indexExt = findExisting(join(cwd, 'src'), 'index', CONVENTION_EXTS);
    const entryFile = indexExt ? `src/index${indexExt}` : undefined;
    results.push(
        check(
            entryFile ?? 'src/index.ts',
            !!indexExt,
            indexExt ? 'Found' : 'Not found (also looked for src/index.js, src/index.mjs)'
        )
    );

    // 5. API routes under the configured apiDir. A missing default apiDir is
    // fine (pages-only apps); a missing custom one is not.
    ensureAppDirEnv(entryFile ? join(cwd, entryFile) : undefined);
    const apiRoot = resolveDir(cwd, config.apiDir);
    if (!apiRoot) {
        const isDefault = config.apiDir === CONVENTION_DEFAULTS.apiDir;
        results.push(
            check(
                `apiDir (${config.apiDir})`,
                isDefault,
                isDefault
                    ? 'Not found. No API routes (fine for pages-only apps)'
                    : 'Directory does not exist. Check apiDir in burger.build',
                isDefault ? 'info' : undefined
            )
        );
    } else {
        let routes: Awaited<ReturnType<typeof scanApiRoutes>> = [];
        let scanError: string | undefined;
        try {
            routes = await scanApiRoutes(cwd, config.apiDir, config.apiPrefix);
        } catch (err) {
            scanError = relativeToProject(
                err instanceof Error ? err.message : String(err),
                cwd
            );
        }
        if (scanError) {
            results.push(check('Route files', false, scanError));
        } else if (routes.length === 0) {
            results.push(
                check(
                    'Route files',
                    false,
                    `No route files (route.ts/.js/.mjs) found in ${rel(apiRoot)}/`
                )
            );
        } else {
            // Import every route and convention module to catch syntax
            // errors and broken imports before `dev`/`build` do.
            const broken: string[] = [];
            const handlerWarnings: string[] = [];
            for (const r of routes) {
                const files = [
                    r.importPath,
                    r.schemaPath,
                    r.openapiPath,
                    r.configPath,
                    r.hooksPath,
                ].filter((f): f is string => !!f);
                for (const file of files) {
                    const loaded = await loadModule(file);
                    if (loaded.error) {
                        broken.push(`${rel(file)}: ${loaded.error}`);
                        continue;
                    }
                    // Only route modules export handlers; schema/openapi/
                    // config/hooks exports are checked by their own rules.
                    if (file !== r.importPath || !loaded.module) continue;
                    const issues = handlerExportIssues(loaded.module);
                    if (issues.length > 0) {
                        handlerWarnings.push(
                            issues
                                .map((issue) => `${rel(file)}: ${issue}`)
                                .join('\n')
                        );
                    }
                }
            }
            results.push(
                check(
                    'Route files',
                    broken.length === 0,
                    broken.length === 0
                        ? `${routes.length} route(s) discovered in ${rel(apiRoot)}/`
                        : `Failed to load:\n${broken.map((b) => `      ${b}`).join('\n')}`
                )
            );
            for (const message of handlerWarnings) {
                results.push(
                    check('Route handler exports', true, message, 'warning')
                );
            }
        }
    }

    // 6. tsconfig.json (or jsconfig.json for JavaScript projects)
    const hasTsconfig = existsSync(join(cwd, 'tsconfig.json'));
    const hasJsconfig = existsSync(join(cwd, 'jsconfig.json'));
    results.push(
        check(
            hasJsconfig && !hasTsconfig ? 'jsconfig.json' : 'tsconfig.json',
            hasTsconfig || hasJsconfig,
            hasTsconfig || hasJsconfig
                ? 'Found'
                : 'Not found (tsconfig.json or jsconfig.json)'
        )
    );

    // 7. burger.config.* is unsupported — point to burger.build.ts
    const hasLegacyConfig =
        existsSync(join(cwd, 'burger.config.ts')) ||
        existsSync(join(cwd, 'burger.config.js'));
    if (hasLegacyConfig) {
        results.push(
            check(
                'No legacy config',
                false,
                'burger.config.ts found. Rename to burger.build.ts'
            )
        );
    }

    // 8. dev/start (entry options) vs build (burger.build) agreement
    if (entryFile) {
        const mismatches = compareEntryAndBuildConfig(cwd, entryFile, config);
        results.push(
            mismatches.length === 0
                ? check(`${entryFile} ↔ burger.build`, true, 'Dirs and prefixes agree')
                : check(
                      `${entryFile} ↔ burger.build`,
                      true,
                      mismatches.join('\n'),
                      'warning'
                  )
        );
    }

    // 9. Copied official hooks and plugins
    results.push(...ecosystemChecks(cwd));

    // 10. Optional files (info only)
    for (const stem of ['hooks', 'plugins', 'providers', 'openapi.config']) {
        const ext = findExisting(join(cwd, 'src'), stem, CONVENTION_EXTS);
        results.push(
            ext
                ? check(`src/${stem}${ext}`, true, 'Found')
                : check(`src/${stem}`, true, 'Not found (optional)', 'info')
        );
    }

    return results;
}

/**
 * Official hooks and plugins copied into `ecosystem/`. A copy with a known
 * security problem fails; an older copy is a warning. Copies made before
 * version markers existed are judged by their code. Unknown add-ons
 * (your own) are skipped.
 */
export function ecosystemChecks(cwd: string): CheckResult[] {
    const results: CheckResult[] = [];
    for (const kind of ['hooks', 'plugins']) {
        for (const name of Object.keys(ECOSYSTEM_VERSIONS)) {
            const dir = join(cwd, 'ecosystem', kind, name);
            const ext = findExisting(dir, name, CONVENTION_EXTS);
            if (!ext) continue;

            const label = `ecosystem/${kind}/${name}`;
            const fix = `burger-api add ${name} --force`;
            const version = readAddonVersion(dir);
            const latest = ECOSYSTEM_VERSIONS[name]!;
            const security = SECURITY_FIXES[name];

            if (
                security &&
                (!version ||
                    Bun.semver.order(version, security.fixedIn) < 0) &&
                security.marker.test(readFileSync(join(dir, name + ext), 'utf-8'))
            ) {
                results.push(
                    check(
                        label,
                        false,
                        `Security issue: ${security.problem}. Fix: ${fix}`
                    )
                );
            } else if (!version) {
                results.push(
                    check(
                        label,
                        true,
                        `No version marker (copied before markers existed). Update: ${fix}`,
                        'warning'
                    )
                );
            } else if (Bun.semver.order(version, latest) < 0) {
                results.push(
                    check(
                        label,
                        true,
                        `Version ${version} is older than ${latest}. Update: ${fix}`,
                        'warning'
                    )
                );
            } else {
                results.push(check(label, true, `Up to date (${version})`));
            }
        }
    }
    return results;
}

/** The `version` from an add-on's copied package.json, if any. */
function readAddonVersion(dir: string): string | undefined {
    try {
        const pkg = JSON.parse(
            readFileSync(join(dir, 'package.json'), 'utf-8')
        ) as { version?: unknown };
        return typeof pkg.version === 'string' ? pkg.version : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Structured, machine-readable doctor result — same checks as the console
 * output. A documented contract for tooling/agents.
 */
export interface DoctorResult {
    /** Schema version for this JSON shape — bump on any breaking field change. */
    version: 1;
    ok: boolean;
    errorCount: number;
    checks: CheckResult[];
}

export const doctorCommand = new Command('doctor')
    .description('Validate project structure and detect issues')
    .option(
        '--json',
        'Output a structured JSON result instead of formatted text (for tooling/agents)'
    )
    .action(async (options: { json?: boolean }) => {
        if (!existsSync('package.json')) {
            const problem =
                'Not in a BurgerAPI project directory (no package.json found).';
            if (options.json) {
                console.log(JSON.stringify({ error: problem }));
            } else {
                logError(problem);
                info(PROJECT_HINT);
            }
            process.exit(1);
        }

        const cwd = process.cwd();
        const results = await runChecks(cwd);
        const errorCount = results.filter((r) => !r.pass).length;

        if (options.json) {
            const result: DoctorResult = {
                version: 1,
                ok: errorCount === 0,
                errorCount,
                checks: results,
            };
            console.log(JSON.stringify(result, null, 2));
            process.exit(errorCount > 0 ? 1 : 0);
        }

        newline();
        header('BurgerAPI Doctor');

        for (const result of results) {
            const line =
                result.message === 'Found'
                    ? result.name
                    : `${result.name}: ${result.message}`;
            if (!result.pass) logError(line);
            else if (result.severity === 'warning') warning(line);
            else if (result.severity === 'info') info(line);
            else success(line);
        }

        const warningCount = results.filter(
            (r) => r.severity === 'warning'
        ).length;
        newline();
        if (errorCount === 0) {
            success(doctorSummary(errorCount, warningCount));
        } else {
            warning(doctorSummary(errorCount, warningCount));
            info('Fix the issues above and run "burger-api doctor" again.');
        }
        newline();

        process.exit(errorCount > 0 ? 1 : 0);
    });
