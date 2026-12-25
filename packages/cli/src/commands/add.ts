/** Add command — downloads ecosystem hooks and plugins into the project. */

import { Command } from 'commander';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import * as clack from '@clack/prompts';
import { detectEcosystemType, downloadComponent } from '../utils/github';
import { announceLocalMode, setLocalMode } from '../utils/local-mode';
import { validateEcosystemName } from '../utils/names';
import {
    spinner,
    success,
    error as logError,
    info,
    newline,
    header,
    code,
    warning,
    bullet,
} from '../utils/logger';

/** Converts a hyphenated package name to camelCase (fallback only — see {@link resolveExportName}). */
export function hyphenToCamelCase(name: string): string {
    return name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/**
 * Resolve the real exported factory name for a downloaded hook/plugin by
 * reading its main file and taking the first `export function <name>(`.
 * Packages export their primary factory first, so the first match is the
 * default import. Falls back to a hyphenToCamelCase guess when the file
 * can't be read or has no `export function`.
 */
export function resolveExportName(mainFilePath: string, packageName: string): string {
    try {
        const source = readFileSync(mainFilePath, 'utf-8');
        const match = source.match(/export function ([A-Za-z_$][\w$]*)\s*\(/);
        if (match?.[1]) return match[1];
    } catch {
        // File missing or unreadable — fall through to the guess below.
    }
    return hyphenToCamelCase(packageName);
}

/**
 * Copy-pasteable registration hints for official packages: recommended
 * lifecycle stage and minimal options. Unlisted packages fall back to
 * `<export>()` (hooks under `beforeRoute`).
 */
export const USAGE_HINTS: Record<
    string,
    { stage?: 'onRequest' | 'beforeRoute'; call: string }
> = {
    // CORS must answer OPTIONS preflights before routing.
    cors: { stage: 'onRequest', call: 'cors()' },
    // Rejects state-changing cross-site requests before any route work.
    csrf: { stage: 'onRequest', call: 'csrf()' },
    // Rejects floods before any route work.
    'rate-limiter': { stage: 'onRequest', call: 'rateLimit()' },
    // Must run before body validation reads the whole body.
    'body-size-limiter': { stage: 'onRequest', call: 'bodySizeLimiter()' },
    cache: { stage: 'beforeRoute', call: 'cacheControl()' },
    // Response mappers here also cover 404, 405, validation and onError responses.
    compression: { stage: 'onRequest', call: 'compress()' },
    logger: { stage: 'onRequest', call: 'logger()' },
    'security-headers': { stage: 'onRequest', call: 'securityHeaders()' },
    'health-check': { stage: 'onRequest', call: 'healthCheck()' },
    'ip-filter': { stage: 'onRequest', call: 'ipFilter()' },
    'server-timing': { stage: 'onRequest', call: 'serverTiming()' },
    timeout: { stage: 'beforeRoute', call: 'requestTimeout()' },
    'webhook-signature': {
        stage: 'beforeRoute',
        call: "webhookSignature({ provider: 'github', secret: process.env.WEBHOOK_SECRET })",
    },
    idempotency: { call: 'idempotency()' },
    'api-key': {
        call: "apiKey({ keys: (process.env.API_KEYS ?? '').split(',') })",
    },
    'basic-auth': {
        call:
            'basicAuth({\n' +
            '    // Replace with a real user lookup.\n' +
            '    validate: async (username, password) =>\n' +
            "        username === 'admin' && password === process.env.ADMIN_PASSWORD\n" +
            '            ? { id: username, username }\n' +
            '            : null,\n' +
            '})',
    },
    env: { call: 'env()' },
    'jwt-auth': { call: 'jwtAuth({ secret: process.env.JWT_SECRET })' },
    oidc: {
        call: "oidc({ issuer: 'https://accounts.example.com', audience: 'my-client-id' })",
    },
    session: { call: 'session({ secret: process.env.SESSION_SECRET })' },
};

/** `burger-api add` — download ecosystem hooks/plugins from GitHub. */
export const addCommand = new Command('add')
    .description('Add a hook or plugin from the ecosystem')
    .argument('<names...>', 'Names of ecosystem packages to add')
    .option('--force', 'Overwrite existing installs without prompting')
    .option(
        '--local',
        'Use the local burger-api checkout (bun link) instead of npm/GitHub'
    )
    .action(async (packageNames: string[], options: AddCommandOptions) => {
        clack.intro('Add ecosystem packages to your project');
        setLocalMode(options.local);
        announceLocalMode();

        if (!existsSync('package.json')) {
            clack.outro('Not in a BurgerAPI project');
            logError(
                'Please run this command from a BurgerAPI project directory.'
            );
            info('Create a new project with: burger-api create <name>');
            process.exit(1);
        }

        // Hooks install under ecosystem/hooks/, plugins under ecosystem/plugins/
        const ecosystemDir = join(process.cwd(), 'ecosystem');
        const hooksDir = join(ecosystemDir, 'hooks');
        const pluginsDir = join(ecosystemDir, 'plugins');

        const results = {
            success: [] as string[],
            failed: [] as string[],
            skipped: [] as string[],
        };
        // Package name -> resolved export name (see `resolveExportName`).
        const exportNames = new Map<string, string>();

        for (const name of packageNames) {
            // Reject traversal/special names before touching the network or fs.
            const nameError = validateEcosystemName(name);
            if (nameError) {
                logError(nameError);
                results.failed.push(name);
                continue;
            }
            try {
                // Exists on GitHub as hook or plugin?
                let spin = spinner(`Checking ${name}...`);

                let ecosystemType: 'hook' | 'plugin' | null;
                try {
                    ecosystemType = await detectEcosystemType(name);
                } catch (err) {
                    spin.stop('Could not connect to GitHub', true);
                    logError(
                        err instanceof Error
                            ? err.message
                            : 'Please check your internet connection and try again.'
                    );
                    results.failed.push(name);
                    continue;
                }

                if (!ecosystemType) {
                    spin.stop(`Package "${name}" not found`, true);
                    results.failed.push(name);
                    continue;
                }

                const targetDir =
                    ecosystemType === 'plugin'
                        ? join(pluginsDir, name)
                        : join(hooksDir, name);

                spin.update(`Downloading ${name} (${ecosystemType})...`);
                if (existsSync(targetDir) && !options.force) {
                    spin.stop();
                    if (!process.stdin.isTTY) {
                        // No terminal to answer the prompt — never hang.
                        warning(
                            `${name} already exists, skipped. Pass --force to overwrite without a prompt.`
                        );
                        results.skipped.push(name);
                        continue;
                    }
                    const shouldOverwrite = await clack.confirm({
                        message: `${name} already exists. Overwrite?`,
                        initialValue: false,
                    });

                    if (clack.isCancel(shouldOverwrite) || !shouldOverwrite) {
                        info(`Skipped ${name}`);
                        results.skipped.push(name);
                        continue;
                    }
                    spin = spinner(`Downloading ${name}...`);
                }

                try {
                    const filesDownloaded = await downloadComponent(
                        name,
                        targetDir,
                        ecosystemType
                    );
                    spin.stop(`Added ${name} (${filesDownloaded} files)`);
                    results.success.push(name);
                    exportNames.set(
                        name,
                        resolveExportName(join(targetDir, `${name}.ts`), name)
                    );
                } catch (err) {
                    spin.stop('Download failed', true);
                    if (
                        err instanceof Error &&
                        err.message.includes('Could not download')
                    ) {
                        logError(
                            'Please check your internet connection and try again.'
                        );
                    } else {
                        logError(
                            err instanceof Error ? err.message : 'Unknown error'
                        );
                    }
                    results.failed.push(name);
                }
            } catch (err) {
                logError(
                    `Failed to add ${name}: ${
                        err instanceof Error ? err.message : 'Unknown error'
                    }`
                );
                results.failed.push(name);
            }
        }

        newline();
        if (results.success.length > 0) {
            success(`Successfully added ${results.success.length} package(s):`);
            results.success.forEach((name) => bullet(name));
            newline();

            header('How to Use');
            const plugins = results.success.filter((n) =>
                existsSync(join(pluginsDir, n))
            );
            const hooks = results.success.filter(
                (n) => !plugins.includes(n)
            );
            const call = (name: string) =>
                USAGE_HINTS[name]?.call ?? `${exportNames.get(name) ?? name}()`;
            // Import the name the call uses, so hint and import always match.
            const importName = (name: string) =>
                USAGE_HINTS[name]?.call.match(/^[A-Za-z_$][\w$]*/)?.[0] ??
                exportNames.get(name) ??
                name;
            // Import paths are relative to src/, where these lines go.
            const isJs = existsSync('jsconfig.json');
            if (plugins.length > 0) {
                code(`// src/plugins.${isJs ? 'js' : 'ts'}`);
                if (!isJs) {
                    code("import type { PluginRegistrar } from 'burger-api';");
                }
                for (const name of plugins) {
                    code(
                        `import { ${importName(name)} } from '../ecosystem/plugins/${name}/${name}';`
                    );
                }
                code('');
                if (isJs) {
                    code("/** @param {import('burger-api').PluginRegistrar} burger */");
                    code('export default (burger) => {');
                } else {
                    code('export default (burger: PluginRegistrar) => {');
                }
                // usePlugin takes exactly one plugin per call.
                for (const name of plugins) {
                    const lines = `burger.usePlugin(${call(name)});`.split('\n');
                    for (const line of lines) code(`    ${line}`);
                }
                code('};');
                newline();
            }
            if (hooks.length > 0) {
                const byStage = { onRequest: [] as string[], beforeRoute: [] as string[] };
                for (const name of hooks) {
                    byStage[USAGE_HINTS[name]?.stage ?? 'beforeRoute'].push(name);
                }
                code(`// src/hooks.${isJs ? 'js' : 'ts'}`);
                for (const name of hooks) {
                    code(
                        `import { ${importName(name)} } from '../ecosystem/hooks/${name}/${name}';`
                    );
                }
                for (const stage of ['onRequest', 'beforeRoute'] as const) {
                    if (byStage[stage].length === 0) continue;
                    code('');
                    code(`export const ${stage} = [`);
                    for (const name of byStage[stage]) code(`    ${call(name)},`);
                    code('];');
                }
                code('');
                code('// (merge with any existing exports of the same name)');
                newline();
            }
            info('See each package README for options:');
            results.success.forEach((name) => {
                const isPlugin = existsSync(join(pluginsDir, name));
                bullet(
                    `ecosystem/${isPlugin ? 'plugins' : 'hooks'}/${name}/README.md`
                );
            });
            newline();
        }

        if (results.failed.length > 0) {
            warning(`Failed to add ${results.failed.length} package(s):`);
            results.failed.forEach((name) => bullet(name));
            newline();
            info('Run "burger-api list" to see available hooks and plugins.');
            newline();
        }

        if (results.skipped.length > 0) {
            info(`Skipped ${results.skipped.length} package(s):`);
            results.skipped.forEach((name) => bullet(name));
            newline();
        }

        if (results.failed.length > 0) {
            clack.outro(
                results.success.length > 0
                    ? `Added ${results.success.length} package(s), ${results.failed.length} failed`
                    : 'No packages were added'
            );
            process.exit(1);
        } else if (results.success.length > 0) {
            clack.outro('Packages added successfully!');
        } else {
            clack.outro('No packages were added');
        }
    });

interface AddCommandOptions {
    /** true with --force */
    force?: boolean;
    /** true with --local */
    local?: boolean;
}
