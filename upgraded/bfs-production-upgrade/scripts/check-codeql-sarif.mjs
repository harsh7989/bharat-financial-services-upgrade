import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { summarizeCodeQLSarif } from './codeql-sarif-summary.mjs';

async function findSarifFiles(directory) {
  const files = [];
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.sarif')) files.push(path);
    }
  }
  await walk(directory);
  return files;
}

const directory = process.argv[2];
if (!directory) throw new Error('Pass the CodeQL SARIF output directory.');
const files = await findSarifFiles(directory);
if (files.length === 0) throw new Error(`CodeQL produced no SARIF files in ${directory}.`);

const allFindings = [];
const highOrCritical = [];
for (const path of files) {
  const document = JSON.parse(await readFile(path, 'utf8'));
  const summary = summarizeCodeQLSarif(document);
  allFindings.push(...summary.findings);
  highOrCritical.push(...summary.highOrCritical);
}
console.log(`CodeQL SARIF files: ${files.length}; total findings: ${allFindings.length}; high/critical security findings: ${highOrCritical.length}.`);
for (const finding of allFindings) {
  const severity = finding.severity === null ? finding.level : `security severity ${finding.severity}`;
  const location = finding.uri ? `${finding.uri}${finding.line ? `:${finding.line}` : ''}` : '(location unavailable)';
  console.log(`[${finding.security ? 'security' : 'quality'} / ${severity}] ${finding.ruleId} — ${location} — ${finding.message}`);
}
if (highOrCritical.length > 0) {
  console.error('CodeQL found high/critical security findings. Review the SARIF output and fix them before merge.');
  process.exitCode = 1;
}
