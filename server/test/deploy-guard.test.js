import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// .gitea/workflows/deploy.yml: Gitea is reached through its own container's loopback, never an address written down
// or kept in a variable (Docker hands container IPs out again on restart), and all of it is checked in preflight.
const workflow = readFileSync(new URL('../../.gitea/workflows/deploy.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const steps = workflow.split(/\n {6}- name: /).slice(1);
const code = workflow.replace(/^\s*#.*$/gm, '');

test('the only address in the workflow is Gitea’s own loopback', () => {
  assert.deepEqual([...new Set(workflow.match(/\b\d{1,3}(\.\d{1,3}){3}\b/g))], ['127.0.0.1']);
  assert.doesNotMatch(workflow, /INTERNAL_GIT_URL/);
  assert.match(code, /--network "container:\$\(cat \/tmp\/gitea\.name\)"/);
  assert.match(code, /fetch --no-tags "\$GITEA_URL\/\$REPO_PATH\.git" main/);
});

test('Gitea is found and answers in preflight, the first step, before anything changes', () => {
  assert.match(steps[0], /^Preflight/);
  assert.match(steps[0], /api\/healthz/);
  assert.match(steps[0], /GITEA_CONTAINER/);
  const up = steps.findIndex((s) => s.includes('docker compose up'));
  const pull = steps.findIndex((s) => s.includes('git merge --ff-only'));
  assert.ok(pull > 0 && up > pull);
});

test('fast-forward only: nothing resets, cleans, or removes', () => {
  assert.doesNotMatch(code, /git (reset|clean)|--force|rm -r|compose down|> *\.env/);
});
