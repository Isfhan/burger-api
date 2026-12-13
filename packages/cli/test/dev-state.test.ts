/**
 * `.burger/dev.json` and `.burger/dev.log`: what `burger-api dev` writes for
 * tools such as the MCP server to read.
 */
import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import {
    DevLog,
    clearDevState,
    readDevLog,
    readDevState,
    writeDevState,
} from '../src/utils/dev-state';
import { makeTempDir, removeDir } from './test-utils';

const dirs: string[] = [];
afterAll(() => dirs.forEach(removeDir));
function tempProject(): string {
    const dir = makeTempDir('burger-dev-state-');
    dirs.push(dir);
    return dir;
}

describe('dev state', () => {
    it('writes, reads and clears .burger/dev.json', () => {
        const dir = tempProject();
        writeDevState(dir, { port: 4123, entry: 'src/index.ts', status: 'running' });
        const state = readDevState(dir);
        expect(state?.port).toBe(4123);
        expect(state?.status).toBe('running');
        expect(state?.pid).toBe(process.pid);
        expect(state?.url).toBe('http://127.0.0.1:4123');
        clearDevState(dir);
        expect(readDevState(dir)).toBeUndefined();
    });

    it('ignores its own folder in git', () => {
        const dir = tempProject();
        writeDevState(dir, { port: 4000, entry: 'src/index.ts', status: 'running' });
        expect(readFileSync(join(dir, '.burger', '.gitignore'), 'utf8')).toBe('*\n');
    });

    it('treats a state file from a dead process as not running', () => {
        const dir = tempProject();
        writeDevState(dir, { port: 4000, entry: 'src/index.ts', status: 'running' }, 2 ** 22 + 7);
        expect(readDevState(dir)).toBeUndefined();
    });
});

describe('dev log', () => {
    it('keeps only the last lines, without terminal colors', () => {
        const dir = tempProject();
        const log = new DevLog(dir, 3);
        log.push('\u001b[31mone\u001b[0m\ntwo\n');
        log.push('three\nfour\n');
        log.flush();
        expect(readDevLog(dir)).toEqual(['two', 'three', 'four']);
        expect(readDevLog(dir, 2)).toEqual(['three', 'four']);
    });

    it('joins a line split across chunks', () => {
        const dir = tempProject();
        const log = new DevLog(dir, 10);
        log.push('hel');
        log.push('lo\n');
        log.flush();
        expect(readDevLog(dir)).toEqual(['hello']);
    });

    it('reads nothing when there is no log yet', () => {
        const dir = tempProject();
        expect(readDevLog(dir)).toEqual([]);
        expect(existsSync(join(dir, '.burger'))).toBe(false);
    });
});
