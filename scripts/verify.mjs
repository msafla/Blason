#!/usr/bin/env node
// Whole test battery of BLASON, in eleven stages. Stops at the first failure,
// exits with an error code and writes test-results/verify.json.
//   npm run verify                 everything (Docker and gitleaks needed)
//   npm run verify -- --only=4,9   chosen stages, while working: not a proof
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const only = process.argv
  .find((arg) => arg.startsWith('--only='))
  ?.slice(7)
  .split(',')
  .map(Number);

const TRIVY =
  'aquasec/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb';
const GITLEAKS =
  'ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} : code ${result.status}`);
}
const bin = (name) => join('node_modules', '.bin', name);
const vitest = (...paths) => run(bin('vitest'), ['run', ...paths]);
const output = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', ...options });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Secrets: the working files, then the history. */
function gitleaks() {
  const local = spawnSync('gitleaks', ['version'], { stdio: 'ignore' }).status === 0;
  const scan = (args) =>
    local
      ? run('gitleaks', [...args, '--no-banner', '--redact'])
      : run('docker', [
          'run',
          '--rm',
          '-v',
          `${process.cwd()}:/repo:ro`,
          '-w',
          '/repo',
          GITLEAKS,
          ...args,
          '--no-banner',
          '--redact',
        ]);
  for (const path of [
    'src',
    'tests',
    'scripts',
    'docs',
    'deploy',
    'examples',
    'public',
    '.github',
  ]) {
    if (existsSync(path)) scan(['dir', path]);
  }
  if (existsSync('.git')) scan(['git', '.']);
}

async function image() {
  const tag = 'blason:verify';
  const id = randomUUID().slice(0, 8);
  const name = `blason-verify-${id}`;
  const volume = `${name}-data`;
  run('docker', ['build', '-q', '-t', tag, '.']);
  run('docker', [
    'run',
    '--rm',
    '-v',
    '/var/run/docker.sock:/var/run/docker.sock',
    '-v',
    'blason-trivy-cache:/root/.cache/trivy',
    TRIVY,
    'image',
    '--quiet',
    '--scanners',
    'vuln,secret',
    '--severity',
    'HIGH,CRITICAL',
    '--ignore-unfixed',
    '--exit-code',
    '1',
    tag,
  ]);
  const user = output('docker', ['inspect', '-f', '{{.Config.User}}', tag]).trim();
  if (user !== '65532:65532') throw new Error(`the image runs as ${user}`);

  for (const env of ['BLASON_AUTH_MODE=open', 'BLASON_AUTH_MODE=code']) {
    const url = env.endsWith('open') ? 'https://blason.example.com' : 'http://blason.example.com';
    const exposed = spawnSync(
      'docker',
      ['run', '--rm', '-e', `BLASON_PUBLIC_URL=${url}`, '-e', env, tag],
      { stdio: 'ignore', timeout: 30_000 },
    );
    if (exposed.status === 0 || exposed.error) throw new Error(`the image accepted ${url}, ${env}`);
  }

  const inside = (code) =>
    output('docker', ['exec', name, '/nodejs/bin/node', '--input-type=module', '-e', code]);
  try {
    // Same limits as compose.yaml; no published port, so a running BLASON is left alone.
    run('docker', [
      'run',
      '-d',
      '--name',
      name,
      '--read-only',
      '--tmpfs',
      '/tmp:size=64m,mode=1777',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges:true',
      '--pids-limit',
      '128',
      '--memory',
      '512m',
      '-v',
      `${volume}:/data`,
      tag,
    ]);
    let health = '';
    for (let turn = 0; turn < 60 && health !== 'healthy'; turn += 1) {
      await sleep(1000);
      health = output('docker', ['inspect', '-f', '{{.State.Health.Status}}', name]).trim();
    }
    if (health !== 'healthy') {
      run('docker', ['logs', name]);
      throw new Error(`the container is ${health}`);
    }
    // /health, then the first code, a self-check, and a page of the interface.
    const report = JSON.parse(
      inside(`
        const base = 'http://127.0.0.1:4327';
        const headers = { origin: base, 'x-blason-request': '1', 'content-type': 'application/json' };
        const health = await (await fetch(base + '/health')).json();
        const setup = await fetch(base + '/api/v1/auth/code/setup', {
          method: 'POST', headers, body: JSON.stringify({ code: 'code-de-verification' }) });
        const cookie = setup.headers.get('set-cookie').split(';')[0];
        const checks = await (await fetch(base + '/api/v1/diagnostics/run', {
          method: 'POST', headers: { ...headers, cookie }, body: '{}' })).json();
        const page = await (await fetch(base + '/credentials')).text();
        console.log(JSON.stringify({ health, checks, page: page.includes('id="root"') }));
      `),
    );
    if (report.health.status !== 'ok') throw new Error(`/health: ${JSON.stringify(report.health)}`);
    const failed = (report.checks.checks ?? []).filter((check) => check.status === 'failed');
    if (report.checks.checks?.length !== 8 || failed.length > 0) {
      throw new Error(`self-check: ${JSON.stringify(report.checks)}`);
    }
    if (!report.page) throw new Error('the interface is missing from the image');

    const call = (id, method, params) =>
      `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
    const answer = spawnSync(
      'sh',
      [
        '-c',
        `{ printf '%s' "$REQUESTS"; sleep 8; } | timeout 30 docker exec -i ${name} /nodejs/bin/node dist/mcp/server.js`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          REQUESTS:
            call(1, 'initialize', {
              protocolVersion: '2025-11-25',
              capabilities: {},
              clientInfo: { name: 'verify', version: '0' },
            }) +
            `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n` +
            call(2, 'tools/call', {
              name: 'execute',
              arguments: { code: 'return (await blason.list_credentials({})).total;' },
            }),
        },
      },
    );
    if (!/\\"status\\":\s*\\"ok\\"/.test(answer.stdout)) {
      throw new Error(`MCP: ${answer.stdout.slice(-600)} ${answer.stderr.slice(-300)}`);
    }
  } finally {
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    spawnSync('docker', ['volume', 'rm', '-f', volume], { stdio: 'ignore' });
  }
}

const STAGES = [
  [
    'Statique',
    () => {
      run('npm', ['run', '-s', 'typecheck']);
      run(bin('biome'), ['check', '--error-on-warnings', '.']);
      vitest('tests/static');
      gitleaks();
    },
  ],
  ['Unitaire', () => vitest('tests/unit')],
  ['Base', () => vitest('tests/db')],
  ['API', () => vitest('tests/api')],
  ['Connexion', () => vitest('tests/auth')],
  ['Scénarios', () => vitest('tests/scenarios')],
  ['Pannes', () => vitest('tests/outages')],
  ['Sauvegarde', () => vitest('tests/backup')],
  ['MCP', () => vitest('tests/mcp')],
  [
    'Interface',
    () => {
      run('npm', ['run', '-s', 'build:web']);
      run(bin('playwright'), ['test']);
    },
  ],
  ['Image', image],
];

const { version } = JSON.parse(output('node', ['-p', 'JSON.stringify(require("./package.json"))']));
const git = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
const summary = {
  version,
  commit: git.status === 0 ? git.stdout.trim() : null,
  started_at: new Date().toISOString(),
  complete: !only,
  status: 'passed',
  stages: [],
};
for (const [index, [name, stage]] of STAGES.entries()) {
  const no = index + 1;
  if (only && !only.includes(no)) continue;
  process.stdout.write(`\n=== ${no}/${STAGES.length} ${name}\n`);
  const start = Date.now();
  const line = { no, name, status: 'passed' };
  try {
    await stage();
  } catch (error) {
    line.status = 'failed';
    line.error = error.message;
    summary.status = 'failed';
  }
  line.seconds = Math.round((Date.now() - start) / 100) / 10;
  summary.stages.push(line);
  if (line.status === 'failed') break;
}

process.stdout.write('\n');
for (const line of summary.stages) {
  process.stdout.write(
    `${line.status === 'passed' ? 'OK    ' : 'ECHEC '} ${String(line.no).padStart(2)} ${line.name} (${line.seconds} s)${line.error ? ` : ${line.error}` : ''}\n`,
  );
}
mkdirSync('test-results', { recursive: true });
writeFileSync(join('test-results', 'verify.json'), `${JSON.stringify(summary, null, 2)}\n`);
process.exit(summary.status === 'passed' ? 0 : 1);
