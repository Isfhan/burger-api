/**
 * Compiled apps (`bun compile`) load our TypeScript source through the `aot`
 * export, so the compiler sees our types. Everyone else loads `dist`.
 */
import { describe, expect, it } from 'bun:test';
import { existsSync } from 'fs';
import { join } from 'path';
import pkg from '../../package.json';

describe('aot exports', () => {
    it('publishes the source', () => {
        expect(pkg.files).toContain('src');
    });

    for (const [name, entry] of Object.entries(pkg.exports)) {
        it(`"${name}" points at the source of the same module`, () => {
            // The first matching condition wins, so `aot` must come first.
            expect(Object.keys(entry)[0]).toBe('aot');
            expect(entry.aot).toBe(
                entry.import.replace('./dist/', './').replace(/\.js$/, '.ts')
            );
            expect(existsSync(join(import.meta.dir, '../..', entry.aot))).toBe(true);
        });
    }
});
