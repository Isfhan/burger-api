/**
 * File path → route path conversion for API routes and pages.
 */
import { describe, it, expect } from 'bun:test';
import * as path from 'node:path';
import {
    filePathToApiRoutePath,
    filePathToPageRoutePath,
} from '../../src/utils/pathConversion';

const p = (...parts: string[]) => parts.join(path.sep);

describe('filePathToApiRoutePath', () => {
    it('drops group folders and converts dynamic and wildcard folders', () => {
        expect(filePathToApiRoutePath(p('(admin)', 'users', '[id]', 'route.ts'), '')).toBe('/users/:id');
        expect(filePathToApiRoutePath(p('files', '[...]', 'route.js'), '')).toBe('/files/*');
    });

    it('adds the prefix and removes the trailing slash', () => {
        expect(filePathToApiRoutePath(p('users', 'route.ts'), '/api/')).toBe('/api/users');
        expect(filePathToApiRoutePath('route.ts', '')).toBe('/');
        expect(filePathToApiRoutePath('route.ts', 'api')).toBe('/api');
    });
});

describe('filePathToPageRoutePath', () => {
    it('drops group folders, index files and extensions', () => {
        expect(filePathToPageRoutePath(p('(site)', 'about.tsx'), '')).toBe('/about');
        expect(filePathToPageRoutePath(p('docs', 'index.html'), '')).toBe('/docs');
        expect(filePathToPageRoutePath('index.html', '')).toBe('/');
    });

    it('converts dynamic file names and adds the prefix', () => {
        expect(filePathToPageRoutePath(p('blog', '[slug].tsx'), 'app')).toBe('/app/blog/:slug');
    });
});
