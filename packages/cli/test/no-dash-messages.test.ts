/**
 * CLI output and generated project files use plain sentences, without
 * em dashes. Code comments in the CLI source are not checked.
 */
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import {
    generateBurgerConfig,
    generateHooksFile,
    generatePluginsFile,
    generateProvidersFile,
} from '../src/utils/templates';
import { baseCreateOptions } from './test-utils';

const DASH = '—';
const SRC = join(import.meta.dir, '..', 'src');

function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return sourceFiles(path);
        return /\.ts$/.test(entry.name) ? [path] : [];
    });
}

describe('no em dashes in CLI output', () => {
    it('keeps them out of messages in the CLI source', () => {
        const found: string[] = [];
        for (const file of sourceFiles(SRC)) {
            const lines = readFileSync(file, 'utf8').split('\n');
            lines.forEach((line, i) => {
                const code = line.trim();
                const isComment =
                    code.startsWith('//') ||
                    code.startsWith('*') ||
                    code.startsWith('/*');
                if (!isComment && line.includes(DASH)) {
                    found.push(`${file.slice(SRC.length + 1)}:${i + 1}`);
                }
            });
        }
        expect(found).toEqual([]);
    });

    it('keeps them out of generated project files', () => {
        const files = [
            generateBurgerConfig(baseCreateOptions({ name: 'x' })),
            generateHooksFile('ts'),
            generateHooksFile('js'),
            generatePluginsFile('ts'),
            generatePluginsFile('js'),
            generateProvidersFile('ts'),
            generateProvidersFile('js'),
        ];
        for (const content of files) {
            expect(content).not.toContain(DASH);
        }
    });
});
