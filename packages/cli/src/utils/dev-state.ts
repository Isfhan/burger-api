/**
 * What `burger-api dev` shares with local tools (the MCP server): the
 * running server's port in `.burger/dev.json` and its recent output in
 * `.burger/dev.log`. The folder ignores itself in git.
 */
import {
    existsSync,
    mkdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'fs';
import { join } from 'path';

export const DEV_STATE_DIR = '.burger';
const STATE_FILE = 'dev.json';
const LOG_FILE = 'dev.log';
const LOG_FLUSH_MS = 200;
// Terminal color codes, removed so the log is plain text.
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export interface DevState {
    /** Shape version: bump on any breaking field change. */
    version: 1;
    /** The `burger-api dev` process. */
    pid: number;
    port: number;
    url: string;
    entry: string;
    status: 'running' | 'crashed';
    startedAt: string;
    /** Set when the app exited on its own. */
    lastExit?: { code: number | null; at: string; reason: 'crash' | 'startup' };
}

function stateDir(cwd: string): string {
    const dir = join(cwd, DEV_STATE_DIR);
    if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, '.gitignore'), '*\n');
    }
    return dir;
}

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        // EPERM: the process exists but belongs to someone else.
        return (error as { code?: string }).code === 'EPERM';
    }
}

export function writeDevState(
    cwd: string,
    state: Pick<DevState, 'port' | 'entry' | 'status' | 'lastExit'>,
    pid: number = process.pid
): void {
    const full: DevState = {
        version: 1,
        pid,
        url: `http://127.0.0.1:${state.port}`,
        startedAt: new Date().toISOString(),
        ...state,
    };
    writeFileSync(join(stateDir(cwd), STATE_FILE), JSON.stringify(full, null, 2));
}

/** The running dev server's state, or undefined when none is running. */
export function readDevState(cwd: string): DevState | undefined {
    const file = join(cwd, DEV_STATE_DIR, STATE_FILE);
    if (!existsSync(file)) return undefined;
    try {
        const state = JSON.parse(readFileSync(file, 'utf8')) as DevState;
        return state.version === 1 && isAlive(state.pid) ? state : undefined;
    } catch {
        return undefined;
    }
}

export function clearDevState(cwd: string): void {
    rmSync(join(cwd, DEV_STATE_DIR, STATE_FILE), { force: true });
}

/** The last `limit` lines of the dev server output (all kept lines by default). */
export function readDevLog(cwd: string, limit?: number): string[] {
    const file = join(cwd, DEV_STATE_DIR, LOG_FILE);
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    return limit === undefined ? lines : lines.slice(-limit);
}

/**
 * Keeps the last `maxLines` lines of output and writes them to
 * `.burger/dev.log`, at most every 200 ms, so the file never grows.
 */
export class DevLog {
    private lines: string[] = [];
    private partial = '';
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly cwd: string,
        private readonly maxLines = 500
    ) {}

    push(chunk: string): void {
        const parts = (this.partial + chunk.replace(ANSI, '')).split(/\r?\n/);
        this.partial = parts.pop() ?? '';
        for (const line of parts) this.lines.push(line);
        if (this.lines.length > this.maxLines) {
            this.lines.splice(0, this.lines.length - this.maxLines);
        }
        if (!this.timer) {
            this.timer = setTimeout(() => this.flush(), LOG_FLUSH_MS);
        }
    }

    flush(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        writeFileSync(
            join(stateDir(this.cwd), LOG_FILE),
            this.lines.join('\n') + (this.lines.length ? '\n' : '')
        );
    }
}
