import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workflowUrl = new URL('../../../.github/workflows/admin-scripts.yml', import.meta.url);
const workflow = readFileSync(workflowUrl, 'utf8');

test('reusable Firestore deploy action is not mistaken for a Firebase request-file push', () => {
  // GitHub preserves the original caller event in a reusable workflow. The
  // required action input is therefore the discriminator for workflow_call.
  assert.match(
    workflow,
    /if \[ "\$EVENT_NAME" = "push" \] && \[ -z "\$INPUT_ACTION" \]; then/,
  );
  assert.match(
    workflow,
    /validate-firebase-ops-request\.mjs" --action "\$INPUT_ACTION" --confirm "\$INPUT_CONFIRM"/,
  );
});
