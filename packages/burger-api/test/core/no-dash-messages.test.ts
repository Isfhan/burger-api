/**
 * Errors and warnings from burger-api are plain sentences, without em
 * dashes. Code comments are not checked.
 */
import { describe, it, expect } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const DASH = '—';
const SRC = join(import.meta.dir, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return sourceFiles(path);
        return /\.ts$/.test(entry.name) ? [path] : [];
    });
}

/** The code part of a line: drops inline block comments and `// ...` tails. */
function codeOf(line: string): string {
    const code = line.trim();
    if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) {
        return '';
    }
    return code.replace(/\/\*.*?\*\//g, '').replace(/\s\/\/\s.*$/, '');
}

describe('no em dashes in burger-api messages', () => {
    it('keeps them out of every non-comment source line', () => {
        const found: string[] = [];
        for (const file of sourceFiles(SRC)) {
            readFileSync(file, 'utf8')
                .split('\n')
                .forEach((line, i) => {
                    if (codeOf(line).includes(DASH)) {
                        found.push(`${file.slice(SRC.length + 1)}:${i + 1}`);
                    }
                });
        }
        expect(found).toEqual([]);
    });
});
