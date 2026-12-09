// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const pkgDir = resolve(__dirname, '../..');
const pkg = JSON.parse(readFileSync(resolve(pkgDir, 'package.json'), 'utf8'));

describe('published package files', () => {
  it.each((pkg.files as string[]).filter(f => f !== 'dist'))('%s exists in the package directory', file => {
    // npm silently omits listed files that do not exist, so check them here.
    expect(existsSync(resolve(pkgDir, file))).toBe(true);
  });

  it('ships the same licence text as the repository root', () => {
    const root = readFileSync(resolve(pkgDir, '../../LICENSE'), 'utf8');
    expect(readFileSync(resolve(pkgDir, 'LICENSE'), 'utf8')).toBe(root);
  });
});
