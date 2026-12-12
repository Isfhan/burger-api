/**
 * Copies the burger-api agent skill into `dist/docs/` at build time, so the
 * published package carries docs for its own version. AGENTS.md in new
 * projects points coding agents here.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

const PKG_DIR = join(import.meta.dir, '..');
const SKILL_DIR = join(PKG_DIR, '..', '..', 'ecosystem', 'skills', 'burger-api');

export function copyDocs(outDir: string = join(PKG_DIR, 'dist', 'docs')): void {
    const { version } = JSON.parse(
        readFileSync(join(PKG_DIR, 'package.json'), 'utf8')
    ) as { version: string };
    const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
    // Drop the skill frontmatter: this copy is plain docs.
    const body = skill.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trimStart();

    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    writeFileSync(
        join(outDir, 'README.md'),
        `> Docs for burger-api ${version}, the version installed here. ` +
            'They match this version exactly; prefer them over older examples.\n\n' +
            body
    );
    cpSync(join(SKILL_DIR, 'references'), join(outDir, 'references'), {
        recursive: true,
    });
}

if (import.meta.main) copyDocs();
