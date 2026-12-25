/** The burger-api agent skill must load in every agent and stay complete. */
import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const ECOSYSTEM = join(import.meta.dir, '..', '..', '..', 'ecosystem');
const SKILL = join(ECOSYSTEM, 'skills', 'burger-api');
const skill = readFileSync(join(SKILL, 'SKILL.md'), 'utf8');

describe('burger-api skill', () => {
    it('has valid YAML at the top', () => {
        const yaml = skill.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
        const meta = Bun.YAML.parse(yaml) as { name: string; description: string };
        expect(meta.name).toBe('burger-api');
        // 1024 is the limit of the Agent Skills standard.
        expect(meta.description.length).toBeGreaterThan(50);
        expect(meta.description.length).toBeLessThanOrEqual(1024);
    });

    it('links every reference file, and only real ones', () => {
        const linked = new Set(skill.match(/references\/[\w-]+\.md/g));
        for (const file of linked) expect(existsSync(join(SKILL, file))).toBe(true);
        for (const file of readdirSync(join(SKILL, 'references'))) {
            expect([...linked]).toContain(`references/${file}`);
        }
    });

    it('lists every hook and plugin', () => {
        const doc = readFileSync(join(SKILL, 'references', 'hooks.md'), 'utf8');
        const missing = ['hooks', 'plugins'].flatMap((kind) =>
            readdirSync(join(ECOSYSTEM, kind), { withFileTypes: true })
                .filter((e) => e.isDirectory() && !doc.includes(`| ${e.name} |`))
                .map((e) => e.name)
        );
        expect(missing).toEqual([]);
    });
});
