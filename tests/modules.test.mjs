import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// The other tests load the modules as scripts with their imports replaced, which lets faults of the module itself through:
// a name exported or declared twice, say, on which the browser refuses the whole page
const js = fileURLToPath(new URL('../js/', import.meta.url));
test('every module parses as a module', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'modules-'));
  try {
    for (const name of readdirSync(js).filter((f) => f.endsWith('.js') && !f.endsWith('-geodata.js'))) {
      const copy = path.join(dir, name.replace(/js$/, 'mjs'));
      copyFileSync(path.join(js, name), copy);
      const { status, stderr } = spawnSync(process.execPath, ['--check', copy], { encoding: 'utf8' });
      assert.equal(status, 0, `${name}: ${stderr}`);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
