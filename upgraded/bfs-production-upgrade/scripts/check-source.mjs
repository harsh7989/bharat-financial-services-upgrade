import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const roots = ['src', 'netlify/functions'];
const files = [];

async function walk(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, item.name);
    if (item.isDirectory()) {
      await walk(full);
    } else if (/\\.(jsx?|mjs)$/.test(item.name)) {
      files.push(full);
    }
  }
}

for (const root of roots) await walk(root);

let failed = false;
for (const file of files) {
  const content = await readFile(file, 'utf8');
  if (content.includes('neeraj:{password') || content.includes('csc123')) {
    console.error(`Demo credential literal remains in ${file}`);
    failed = true;
  }

  // Node can parse regular JS and ESM function files directly. JSX is
  // validated by the Vite production build below.
  if (/\\.(mjs|js)$/.test(file)) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (result.status !== 0) {
      console.error(`JavaScript syntax check failed: ${file}`);
      if (result.stdout) process.stderr.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      failed = true;
    }
  }
}

if (failed) process.exit(1);
console.log(`Scanned ${files.length} source files, including JavaScript syntax checks. No demo credential literals found.`);
