/**
 * `build:exec` minifies by default, so the useful flag is `--no-minify`.
 * A `--minify` flag that defaults to true can never change anything.
 */
import { describe, expect, it } from 'bun:test';
import {
    buildCommand,
    buildExecutableCommand,
    trimAotProblem,
} from '../src/commands/build';
import { createBunBuildOptions } from '../src/utils/build/bun';
import { findDroppedEntryCode } from '../src/utils/entry-options';

describe('build:exec options', () => {
    it('offers --no-minify instead of a no-op --minify', () => {
        const flags = buildExecutableCommand.options.map((o) => o.flags);
        expect(flags).toContain('--no-minify');
        expect(flags).not.toContain('--minify');
    });

    it('minifies unless --no-minify is passed', () => {
        const option = buildExecutableCommand.options.find(
            (o) => o.attributeName() === 'minify'
        );
        expect(option?.negate).toBe(true);
    });
});

describe('--trim and --aot', () => {
    const compileOptions = (flags: {
        trim?: boolean;
        aot?: boolean;
        bytecode?: boolean;
    }) =>
        createBunBuildOptions({
            entryPath: '/app/entry.ts',
            outDir: '/app/out',
            cwd: '/app',
            outfile: 'out/app',
            compile: true,
            ...flags,
        }) as unknown as {
            bytecode?: boolean;
            compile: Record<string, unknown>;
        };

    it('are offered by build and build:exec', () => {
        for (const command of [buildCommand, buildExecutableCommand]) {
            const flags = command.options.map((o) => o.flags);
            expect(flags).toContain('--trim');
            expect(flags).toContain('--aot');
        }
    });

    it('stay off by default', () => {
        const { bytecode, compile } = compileOptions({});
        expect(bytecode).toBe(true);
        expect(Object.keys(compile)).toEqual(['outfile']);
    });

    it('--trim keeps bytecode', () => {
        const { bytecode, compile } = compileOptions({ trim: true });
        expect(bytecode).toBe(true);
        expect(compile.trim).toBe(true);
        expect(compile.aot).toBeUndefined();
    });

    it('--aot replaces bytecode and still loads .env', () => {
        const { bytecode, compile } = compileOptions({ aot: true });
        expect(bytecode).toBeUndefined();
        expect(compile.aot).toBe(true);
        expect(compile.autoloadDotenv).toBe(true);
    });

    it('are refused on a Bun version that would ignore them', () => {
        expect(trimAotProblem({ aot: true }, '1.4.4')).toContain(
            '--aot needs Bun 1.5.0'
        );
        expect(trimAotProblem({ trim: true }, '1.4.4')).toContain(
            '--trim needs Bun 1.5.0'
        );
        expect(trimAotProblem({}, '1.4.4')).toBeUndefined();
        expect(trimAotProblem({ aot: true }, '1.5.0')).toBeUndefined();
    });
});

describe('dropped entry code', () => {
    it('ignores an awaited serve() call', () => {
        const entry = "const app = new Burger({ apiDir: './api' });\n";
        expect(findDroppedEntryCode(`${entry}await app.serve(4000);`)).toEqual([]);
        expect(
            findDroppedEntryCode(`${entry}await app.serve(4000);\nstartJobs();`)
        ).toEqual(['startJobs();']);
    });
});
