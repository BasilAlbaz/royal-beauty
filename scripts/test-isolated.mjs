import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'royal-beauty-isolated-tests-'));
const suites = ['smoke-test.mjs', 'review-test.mjs', 'financial-controls-test.mjs', 'security-test.mjs', 'flow-test.mjs', 'hr-test.mjs', 'procurement-test.mjs', 'resources-test.mjs', 'online-booking-test.mjs'];

function reservePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForHealth(child, baseUrl) {
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) throw new Error(`Test server exited early: ${child.output}`);
    try {
      const response = await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(800) });
      if (response.ok) return;
    } catch { /* Retry during the bounded startup window. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Isolated test server did not become healthy: ${child.output}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  const stopped = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(true); });
  });
  if (!stopped) {
    child.kill('SIGKILL');
    throw new Error('Isolated test server did not stop after SIGTERM.');
  }
}

function runNode(args, env, options = {}) {
  const result = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Command failed (${result.status}): ${args.join(' ')}`);
}

try {
  console.log('=== strict date boundaries ===');
  runNode(['--disable-warning=ExperimentalWarning', 'scripts/date-test.mjs'], process.env);
  console.log('\n=== legacy schema migration ===');
  runNode(['--disable-warning=ExperimentalWarning', 'scripts/migration-test.mjs'], process.env);

  for (const suite of suites) {
    const dataDir = path.join(scratch, suite.replace(/\.mjs$/, ''), 'data');
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const port = await reservePort();
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      RB_HOST: '127.0.0.1',
      RB_DATA_DIR: dataDir,
      PORT: String(port),
      ...(suite === 'security-test.mjs' ? { RB_TRUST_PROXY_HOPS: '1' } : {})
    };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
      cwd: root, env, stdio: ['ignore', 'pipe', 'pipe']
    });
    child.output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { child.output += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { child.output += chunk; });
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      await waitForHealth(child, baseUrl);
      console.log(`\n=== ${suite} (fresh disposable DB, ${baseUrl}) ===`);
      runNode(['--disable-warning=ExperimentalWarning', `scripts/${suite}`], {
        ...env, RB_URL: baseUrl, RB_ISOLATED_TEST: '1',
        ...(suite === 'security-test.mjs' ? { RB_TRUST_PROXY_HOPS: '1' } : {})
      }, { timeout: 240000, maxBuffer: 16 * 1024 * 1024 });
    } finally {
      await stopServer(child);
    }
  }

  console.log('\n=== production-test.mjs (self-contained temporary DBs) ===');
  runNode(['--disable-warning=ExperimentalWarning', 'scripts/production-test.mjs'], process.env, {
    timeout: 240000, maxBuffer: 16 * 1024 * 1024
  });
  console.log('\nALL ISOLATED TEST SUITES PASSED');
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
