/**
 * Runs the full repo test suite with buffered output and prints a compact summary.
 * Usage: bun run scripts/test-summary.ts (from repository root)
 */
import { join } from 'path';

const repoRoot = join(import.meta.dir, '..');

type Suite =
    | {
          label: string;
          cmd: string[];
          kind: 'tests';
      }
    | {
          label: string;
          cmd: string[];
          kind: 'typecheck';
      };

const suites: Suite[] = [
    {
        label: 'route-sync',
        cmd: ['bun', 'test', 'test/route-sync.test.ts'],
        kind: 'tests',
    },
    {
        label: 'router',
        cmd: ['bun', 'test', 'test/router.test.ts'],
        kind: 'tests',
    },
    {
        label: 'framework',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:examples'],
        kind: 'tests',
    },
    {
        label: 'ecosystem',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:ecosystem'],
        kind: 'tests',
    },
    {
        label: 'cli',
        cmd: ['bun', 'run', '--filter', '@burger-api/cli', 'test'],
        kind: 'tests',
    },
    {
        label: 'cli-e2e',
        cmd: ['bun', 'run', '--filter', '@burger-api/cli', 'test:e2e'],
        kind: 'tests',
    },
    {
        label: 'lifecycle',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:lifecycle'],
        kind: 'tests',
    },
    {
        label: 'context',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:context'],
        kind: 'tests',
    },
    {
        label: 'router-unit',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:router'],
        kind: 'tests',
    },
    {
        label: 'smoke',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:smoke'],
        kind: 'tests',
    },
    {
        label: 'chain',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:chain'],
        kind: 'tests',
    },
    {
        label: 'plugin',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:plugin'],
        kind: 'tests',
    },
    {
        label: 'core',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:core'],
        kind: 'tests',
    },
    {
        label: 'errors',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:errors'],
        kind: 'tests',
    },
    {
        label: 'validation',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:validation'],
        kind: 'tests',
    },
    {
        label: 'compiler',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:compiler'],
        kind: 'tests',
    },
    {
        label: 'adapter',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:adapter'],
        kind: 'tests',
    },
    {
        label: 'node-server',
        cmd: ['bun', 'run', '--filter', '@burger-api/node-server', 'test'],
        kind: 'tests',
    },
    {
        label: 'mcp',
        cmd: ['bun', 'run', '--filter', '@burger-api/mcp', 'test'],
        kind: 'tests',
    },
    {
        label: 'provider',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:provider'],
        kind: 'tests',
    },
    {
        label: 'ws',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:ws'],
        kind: 'tests',
    },
    {
        label: 'sse',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:sse'],
        kind: 'tests',
    },
    {
        label: 'testing',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:testing'],
        kind: 'tests',
    },
    {
        label: 'client',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'test:client'],
        kind: 'tests',
    },
    {
        label: 'ecosystem types',
        cmd: ['bun', 'run', 'typecheck:ecosystem'],
        kind: 'typecheck',
    },
    {
        label: 'typecheck',
        cmd: ['bun', 'run', '--filter', 'burger-api', 'typecheck'],
        kind: 'typecheck',
    },
    {
        label: 'mcp typecheck',
        cmd: ['bun', 'run', '--filter', '@burger-api/mcp', 'typecheck'],
        kind: 'typecheck',
    },
];

// The full CLI end-to-end suite takes minutes, so `test:all` only includes
// it when explicitly requested (E2E_FULL=1).
if (process.env.E2E_FULL === '1') {
    suites.push({
        label: 'cli-e2e-full',
        cmd: ['bun', 'run', '--filter', '@burger-api/cli', 'test:e2e:full'],
        kind: 'tests',
    });
}

function parseTestCounts(output: string): { pass: number; fail: number } | null {
    // bun test prints "12 pass"; node --test prints "# pass 12" (spec
    // reporter) or "ℹ pass 12" (Node 24's default reporter).
    const bunPass = [...output.matchAll(/(\d+)\s+pass\b/gi)];
    const passMatches =
        bunPass.length > 0
            ? bunPass
            : [...output.matchAll(/(?:#|ℹ)\s*pass\s+(\d+)/gi)];
    if (passMatches.length === 0) {
        return null;
    }
    const failMatches =
        bunPass.length > 0
            ? [...output.matchAll(/(\d+)\s+fail\b/gi)]
            : [...output.matchAll(/(?:#|ℹ)\s*fail\s+(\d+)/gi)];
    const pass = Number(passMatches[passMatches.length - 1][1]);
    const fail =
        failMatches.length > 0
            ? Number(failMatches[failMatches.length - 1][1])
            : 0;
    return { pass, fail };
}

function formatDuration(ms: number): string {
    if (ms < 1000) {
        return `${Math.round(ms)}ms`;
    }
    return `${(ms / 1000).toFixed(1)}s`;
}

async function runCommand(cmd: string[]): Promise<{
    exitCode: number | null;
    output: string;
    durationMs: number;
}> {
    const start = performance.now();
    const subprocess = Bun.spawn(cmd, {
        cwd: repoRoot,
        stdout: 'pipe',
        stderr: 'pipe',
        env: process.env,
    });

    const [out, err] = await Promise.all([
        new Response(subprocess.stdout).text(),
        new Response(subprocess.stderr).text(),
    ]);
    const exitCode = await subprocess.exited;
    const durationMs = performance.now() - start;
    const output = out + (err ? `\n${err}` : '');
    return { exitCode, output, durationMs };
}

function padLabel(s: string, width: number): string {
    return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

async function main(): Promise<void> {
    const results: {
        label: string;
        kind: 'tests' | 'typecheck';
        pass?: number;
        fail?: number;
        exitCode: number | null;
        output: string;
        durationMs: number;
        parseFailed?: boolean;
    }[] = [];

    for (const suite of suites) {
        const { exitCode, output, durationMs } = await runCommand(suite.cmd);

        if (suite.kind === 'typecheck') {
            results.push({
                label: suite.label,
                kind: 'typecheck',
                exitCode,
                output,
                durationMs,
            });
            continue;
        }

        const parsed = parseTestCounts(output);
        const parseFailed = parsed === null && exitCode === 0;
        results.push({
            label: suite.label,
            kind: 'tests',
            pass: parsed?.pass,
            fail: parsed?.fail,
            exitCode,
            output,
            durationMs,
            parseFailed,
        });
    }

    const labelW = 12;
    const failedSuites = results.filter((r) => {
        if (r.kind === 'typecheck') {
            return r.exitCode !== 0;
        }
        if (r.exitCode !== 0) return true;
        if (typeof r.fail === 'number' && r.fail > 0) return true;
        return r.parseFailed === true;
    });

    let lines: string[] = [];
    lines.push('');
    lines.push('BurgerAPI — full test suite');
    lines.push('─'.repeat(56));

    let totalPass = 0;
    let totalFail = 0;
    let totalMs = 0;

    for (const r of results) {
        totalMs += r.durationMs;
        const dur = formatDuration(r.durationMs);

        if (r.kind === 'typecheck') {
            const ok = r.exitCode === 0;
            lines.push(
                `  ${padLabel(r.label, labelW)}  ${ok ? 'OK' : 'FAIL'}`.padEnd(
                    28
                ) + `  ${dur}`
            );
            continue;
        }

        if (r.parseFailed || (typeof r.pass !== 'number' && r.exitCode === 0)) {
            lines.push(
                `  ${padLabel(r.label, labelW)}  (could not parse summary)  ${dur}`
            );
        } else if (typeof r.pass === 'number') {
            const fail = typeof r.fail === 'number' ? r.fail : 0;
            totalPass += r.pass;
            totalFail += fail;
            lines.push(
                `  ${padLabel(r.label, labelW)}  ${String(r.pass).padStart(4)} pass   ${String(fail).padStart(2)} fail     ${dur}`
            );
        } else {
            lines.push(
                `  ${padLabel(r.label, labelW)}  (no summary)  exit ${r.exitCode}  ${dur}`
            );
        }
    }

    lines.push('─'.repeat(56));

    const status = failedSuites.length === 0 ? 'ALL PASS' : 'SOME FAILED';
    lines.push(
        `  ${padLabel('Total', labelW)}  ${String(totalPass).padStart(4)} pass   ${String(totalFail).padStart(2)} fail     ${formatDuration(totalMs)}   ${status}`
    );
    lines.push('');

    process.stdout.write(lines.join('\n'));

    if (failedSuites.length > 0) {
        process.stdout.write('\n--- Failure details ---\n\n');
        for (const r of failedSuites) {
            process.stdout.write(`>>> ${r.label}\n`);
            process.stdout.write(r.output);
            if (!r.output.endsWith('\n')) process.stdout.write('\n');
            process.stdout.write('\n');
        }
    }

    process.exit(failedSuites.length > 0 ? 1 : 0);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
