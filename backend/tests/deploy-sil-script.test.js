// Runs scripts/deploy-sil.sh against a throwaway git repo with fake gcloud,
// firebase, npm, npx and curl. No cloud command, build or deploy runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'deploy-sil.sh');

const FAKE = fs.readFileSync(path.join(__dirname, 'fixtures', 'fake-deploy-tool.sh'), 'utf8');

const created = [];

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sil-deploy-'));
  created.push(root);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  const repo = path.join(root, 'repo');
  git(root, 'clone', '-q', path.join(root, 'origin.git'), 'repo');
  git(repo, 'checkout', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(repo, 'scripts', 'deploy-sil.sh'));
  for (const dir of ['backend', 'frontend']) { fs.mkdirSync(path.join(repo, dir)); fs.writeFileSync(path.join(repo, dir, 'package.json'), '{}'); }
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'add', '-A');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'init');
  git(repo, 'push', '-q', 'origin', 'main');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  for (const tool of ['gcloud', 'firebase', 'npm', 'npx', 'curl', 'node']) fs.writeFileSync(path.join(bin, tool), FAKE, { mode: 0o755 });
  const image = `gcr.io/encompax-prod/encompax-sil-api:${git(repo, 'rev-parse', '--short', 'HEAD')}`;
  return { root, repo, bin, image, git: (...args) => git(repo, ...args) };
}

function run(ctx, { args = [], answer = 'yes', env = {} } = {}) {
  const log = path.join(ctx.root, `calls-${Math.random().toString(36).slice(2)}.log`);
  fs.writeFileSync(log, '');
  const result = spawnSync('bash', ['scripts/deploy-sil.sh', ...args], {
    cwd: ctx.repo,
    input: `${answer}\n`,
    env: { ...process.env, NVM_DIR: path.join(ctx.root, 'no-nvm'), PATH: `${ctx.bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_IMAGE: ctx.image, SIL_DEPLOY_RETRY_DELAY: '0', VITE_API_BASE_URL: '', ...env },
  });
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { code: result.status, out: `${result.stdout}${result.stderr}`, calls };
}

test.after(() => { for (const dir of created) fs.rmSync(dir, { recursive: true, force: true }); });
const ran = (calls, prefix) => calls.some((c) => c.startsWith(prefix));

test('a clean, current main deploys the image only and confirms the live revision', () => {
  const ctx = setup();
  const r = run(ctx);
  assert.equal(r.code, 0, r.out);
  const deploy = r.calls.find((c) => c.startsWith('gcloud') && c.includes('run deploy'));
  assert.ok(deploy.includes(`--image ${ctx.image}`), deploy);
  for (const flag of ['env-vars', '--service-account', '--allow-unauthenticated', '--no-traffic']) assert.ok(!deploy.includes(flag), `deploy must not pass ${flag}`);
  const testsAt = r.calls.findIndex((c) => c.startsWith('npm backend test'));
  const buildAt = r.calls.findIndex((c) => c.startsWith('gcloud repo builds submit backend'));
  assert.ok(testsAt >= 0 && buildAt > testsAt, r.calls.join('\n'));
  assert.ok(!ran(r.calls, 'firebase'), 'the website is not deployed without --site');
  assert.match(r.out, /API live: revision encompax-sil-api-00080-abc/);
});

test('--site also builds and deploys only the SIL hosting target', () => {
  const ctx = setup();
  const r = run(ctx, { args: ['--site'] });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.calls.includes('npm frontend run build'), r.calls.join('\n'));
  assert.ok(r.calls.some((c) => c.startsWith('firebase repo deploy --only hosting:sil --project encompax-prod')), r.calls.join('\n'));
});

test('nothing runs unless on an up-to-date, clean main', () => {
  const ctx = setup();
  ctx.git('checkout', '-q', '-b', 'feature');
  let r = run(ctx);
  assert.equal(r.code, 1); assert.match(r.out, /you're on 'feature'/); assert.deepEqual(r.calls, []);
  ctx.git('checkout', '-q', 'main');
  fs.writeFileSync(path.join(ctx.repo, 'backend', 'extra.txt'), 'x');
  r = run(ctx);
  assert.equal(r.code, 1); assert.match(r.out, /local changes/); assert.deepEqual(r.calls, []);
  fs.rmSync(path.join(ctx.repo, 'backend', 'extra.txt'));
  ctx.git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '--allow-empty', '-m', 'unpushed');
  r = run(ctx);
  assert.equal(r.code, 1); assert.match(r.out, /isn't the latest main/); assert.deepEqual(r.calls, []);
});

test('a website build override is refused before anything runs', () => {
  const ctx = setup();
  let r = run(ctx, { args: ['--site'], env: { VITE_API_BASE_URL: 'https://api.example.test/api' } });
  assert.equal(r.code, 1); assert.match(r.out, /VITE_API_BASE_URL is set/); assert.deepEqual(r.calls, []);
  fs.writeFileSync(path.join(ctx.repo, 'frontend', '.env.production'), 'VITE_API_BASE_URL=https://api.example.test/api\n');
  ctx.git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'add', '-A');
  ctx.git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'env');
  ctx.git('push', '-q', 'origin', 'main');
  r = run(ctx, { args: ['--site'] });
  assert.equal(r.code, 1); assert.match(r.out, /\.env\.production is present/); assert.deepEqual(r.calls, []);
});

test('failing tests or no "yes" stops before any build', () => {
  const ctx = setup();
  let r = run(ctx, { env: { FAKE_FAIL: 'tests' } });
  assert.equal(r.code, 1); assert.match(r.out, /tests failed/); assert.ok(!ran(r.calls, 'gcloud'));
  r = run(ctx, { answer: 'y' });
  assert.equal(r.code, 1); assert.match(r.out, /not confirmed/); assert.ok(!ran(r.calls, 'gcloud'));
});

// A stand-in for nvm: `nvm use 22` works only when 22 is "installed".
function fakeNvm(ctx, has22) {
  const dir = path.join(ctx.root, 'nvm');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'nvm.sh'), `nvm() { [ "$1" = use ] && [ "$2" = 22 ] && ${has22 ? 'export FAKE_NODE_MAJOR=22' : 'return 3'}; }\n`);
  return dir;
}

test('a Node other than 22 stops before the tests when nvm is not there', () => {
  for (const major of ['20', '26']) {
    const ctx = setup();
    const r = run(ctx, { env: { FAKE_NODE_MAJOR: major } });
    assert.equal(r.code, 1, major); assert.match(r.out, /Node 22 is needed/);
    assert.match(r.out, /nvm install 22 && nvm use 22/);
    assert.ok(!ran(r.calls, 'npm') && !ran(r.calls, 'gcloud'), r.calls.join('\n'));
  }
});

test('a newer Node switches this run to 22 through nvm, then deploys', () => {
  const ctx = setup();
  const r = run(ctx, { env: { FAKE_NODE_MAJOR: '26', NVM_DIR: fakeNvm(ctx, true) } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Switched this run to Node 22/);
  assert.ok(ran(r.calls, 'npm backend test'), r.calls.join('\n'));
});

test('nvm without Node 22 installed still stops before the tests', () => {
  const ctx = setup();
  const r = run(ctx, { env: { FAKE_NODE_MAJOR: '26', NVM_DIR: fakeNvm(ctx, false) } });
  assert.equal(r.code, 1); assert.match(r.out, /Node 22 is needed/);
  assert.ok(!ran(r.calls, 'npm') && !ran(r.calls, 'gcloud'), r.calls.join('\n'));
});

test('a failed build or deploy stops the run', () => {
  const ctx = setup();
  let r = run(ctx, { env: { FAKE_FAIL: 'build' } });
  assert.equal(r.code, 1); assert.match(r.out, /build failed/); assert.ok(!r.calls.some((c) => c.includes('run deploy')));
  r = run(ctx, { args: ['--site'], env: { FAKE_FAIL: 'deploy' } });
  assert.equal(r.code, 1); assert.match(r.out, /previous revision is still serving/); assert.ok(!ran(r.calls, 'firebase'));
});

test('the run fails if a different image or revision is live', () => {
  const ctx = setup();
  let r = run(ctx, { args: ['--site'], env: { FAKE_SERVED_IMAGE: 'gcr.io/encompax-prod/encompax-sil-api:old' } });
  assert.equal(r.code, 1); assert.match(r.out, /Cloud Run is set to/); assert.ok(!ran(r.calls, 'firebase'));
  r = run(ctx, { env: { FAKE_LIVE_REVISION: 'encompax-sil-api-00079-96z' } });
  assert.equal(r.code, 1); assert.match(r.out, /reports revision 'encompax-sil-api-00079-96z'/);
});

test('a failed website deploy says the API is already live', () => {
  const ctx = setup();
  const r = run(ctx, { args: ['--site'], env: { FAKE_FAIL: 'firebase' } });
  assert.equal(r.code, 1); assert.match(r.out, /The API is deployed; the website is unchanged/);
});
