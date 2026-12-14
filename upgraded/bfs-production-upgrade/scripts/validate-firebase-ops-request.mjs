import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const FIREBASE_OPS_ACTIONS = Object.freeze([
  'migrate-notes-dry-run',
  'backup-export',
  'backup-and-migrate-notes',
  'legacy-leads-dry-run',
  'backup-and-import-legacy-leads',
]);

const APPLY_ACTIONS = new Set(['backup-and-migrate-notes', 'backup-and-import-legacy-leads']);
const ALLOWED_KEYS = new Set(['action', 'confirm']);

export function validateFirebaseOpsRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new TypeError('Firebase operation request must be a JSON object.');
  }

  for (const key of Object.keys(request)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error(`Unsupported Firebase operation request field: ${key}`);
    }
  }

  if (!FIREBASE_OPS_ACTIONS.includes(request.action)) {
    throw new Error('Firebase operation action is not in the approved allowlist.');
  }

  const confirm = request.confirm ?? '';
  if (typeof confirm !== 'string') {
    throw new TypeError('Firebase operation confirmation must be a string.');
  }

  if (APPLY_ACTIONS.has(request.action) && confirm !== 'APPLY') {
    throw new Error('This Firebase operation requires the exact APPLY confirmation.');
  }
  if (!APPLY_ACTIONS.has(request.action) && confirm !== '') {
    throw new Error('Confirmation is not accepted for this read-only operation.');
  }

  return Object.freeze({ action: request.action, confirm });
}

async function main(args) {
  let request;
  if (args[0] === '--file' && args[1]) {
    const content = await readFile(args[1], 'utf8');
    request = JSON.parse(content);
  } else if (args[0] === '--action') {
    request = {
      action: args[1] || '',
      confirm: args[2] === '--confirm' ? (args[3] || '') : '',
    };
  } else {
    throw new Error('Usage: validate-firebase-ops-request.mjs --file request.json | --action ACTION [--confirm VALUE]');
  }

  const validated = validateFirebaseOpsRequest(request);
  process.stdout.write(`action=${validated.action}\nconfirm=${validated.confirm}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    process.stderr.write(`Firebase operation request rejected: ${error.message}\n`);
    process.exitCode = 1;
  });
}
