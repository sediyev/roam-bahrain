// The files the first chapter needs, against the list in index.html: node pearling/tests/files.mjs [--write]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), needed = [];
const follow = (file) => {
  if (needed.includes(file)) return;
  needed.push(file);
  for (const [, from] of readFileSync(join(root, file), 'utf8').matchAll(/^(?:import|export)[^;]*?from '(\.[^']+)'/gms)) follow(normalize(join(dirname(file), from)));
};
for (const file of ['js/main.js', 'js/chapters/souq.js']) follow(file);

const page = join(root, 'index.html'), html = readFileSync(page, 'utf8'), lines = needed.map((f) => `  <link rel="modulepreload" href="./${f}" />`).join('\n');
const wanted = html.replace(/(<!-- preload.*?-->\n).*?(\n  <!-- \/preload -->)/s, (_, a, b) => a + lines + b);
if (wanted === html) console.log(`${needed.length} files, all in the list`);
else if (process.argv.includes('--write')) { writeFileSync(page, wanted); console.log(`list written: ${needed.length} files`); }
else { console.error('the list in index.html is out of date: node pearling/tests/files.mjs --write'); process.exit(1); }
