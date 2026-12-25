/**
 * The package ships docs for its own version in `dist/docs/`, so coding
 * agents read docs that match the installed burger-api.
 */
import { describe, it, expect, afterAll } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { copyDocs } from '../../scripts/copy-docs';
import pkg from '../../package.json';

const out = mkdtempSync(join(tmpdir(), 'burger-docs-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('bundled docs', () => {
    it('writes a README stamped with the package version', () => {
        copyDocs(out);
        const readme = readFileSync(join(out, 'README.md'), 'utf8');
        expect(readme).toContain(`burger-api ${pkg.version}`);
        expect(readme.startsWith('---')).toBe(false);
    });

    it('copies every reference page the README links to', () => {
        const readme = readFileSync(join(out, 'README.md'), 'utf8');
        const links = [...readme.matchAll(/`references\/([a-z-]+\.md)`/g)];
        expect(links.length).toBeGreaterThan(0);
        for (const [, file] of links) {
            expect(existsSync(join(out, 'references', file!))).toBe(true);
        }
        for (const file of [
            'routing',
            'validation',
            'hooks',
            'openapi',
            'streaming',
            'testing',
            'cli',
        ]) {
            expect(existsSync(join(out, 'references', `${file}.md`))).toBe(true);
        }
    });

    it('runs as part of the package build', () => {
        expect(pkg.scripts.build).toContain('scripts/copy-docs.ts');
        expect(pkg.files).toContain('dist');
    });
});
