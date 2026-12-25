/**
 * The main rate limiter hook and session plugin files must stay portable:
 * their static import graph must not pull in bun or bun:sqlite. The optional
 * stores are separate files that users import only on Bun.
 */
import { describe, it, expect } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';

const REPO = resolve(import.meta.dir, '..', '..', '..', '..');

const STATIC_IMPORT_RE =
    /^\s*(?:import|export)(?:(?!\().)*?\bfrom\s+['"]([^'"]+)['"]/gm;

function staticSpecifiers(entry: string): string[] {
    const visited = new Set<string>();
    const specifiers: string[] = [];

    function visit(filePath: string): void {
        const abs = resolve(filePath);
        if (visited.has(abs)) return;
        visited.add(abs);
        const source = readFileSync(abs, 'utf-8');
        for (const match of source.matchAll(STATIC_IMPORT_RE)) {
            const spec = match[1];
            if (!spec) continue;
            specifiers.push(spec);
            if (spec.startsWith('.')) {
                visit(join(dirname(abs), spec));
            }
        }
    }

    visit(entry);
    return specifiers;
}

describe('ecosystem main files stay portable', () => {
    it('rate-limiter main file never imports bun, bun:sqlite or a store file', () => {
        const entry = join(
            REPO,
            'ecosystem',
            'hooks',
            'rate-limiter',
            'rate-limiter.ts'
        );
        const specifiers = staticSpecifiers(entry);
        expect(
            specifiers.filter(
                (spec) =>
                    spec === 'bun' ||
                    spec.startsWith('bun:') ||
                    spec.startsWith('node:') ||
                    spec.includes('redis-store') ||
                    spec.includes('sqlite-store')
            )
        ).toEqual([]);
        expect(
            existsSync(
                join(
                    REPO,
                    'ecosystem',
                    'hooks',
                    'rate-limiter',
                    'redis-store.ts'
                )
            )
        ).toBe(true);
        expect(
            existsSync(
                join(
                    REPO,
                    'ecosystem',
                    'hooks',
                    'rate-limiter',
                    'sqlite-store.ts'
                )
            )
        ).toBe(true);
    });

    it('session main file never imports bun, bun:sqlite or a store file', () => {
        const entry = join(
            REPO,
            'ecosystem',
            'plugins',
            'session',
            'session.ts'
        );
        const specifiers = staticSpecifiers(entry);
        expect(
            specifiers.filter(
                (spec) =>
                    spec === 'bun' ||
                    spec.startsWith('bun:') ||
                    spec.startsWith('node:') ||
                    spec.includes('redis-store') ||
                    spec.includes('sqlite-store')
            )
        ).toEqual([]);
        expect(
            existsSync(
                join(
                    REPO,
                    'ecosystem',
                    'plugins',
                    'session',
                    'redis-store.ts'
                )
            )
        ).toBe(true);
        expect(
            existsSync(
                join(
                    REPO,
                    'ecosystem',
                    'plugins',
                    'session',
                    'sqlite-store.ts'
                )
            )
        ).toBe(true);
    });
});
