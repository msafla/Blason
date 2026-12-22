import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const demo = process.argv.includes('--demo');
const env: NodeJS.ProcessEnv = { BLASON_DEV: '1', ...process.env };

if (demo) {
  env.BLASON_DEMO = '1';
  env.BLASON_DATA_DIR = env.BLASON_DATA_DIR ?? resolve('data', 'demo');
  // Seed only when empty; never reset implicitly.
  if (!existsSync(resolve(env.BLASON_DATA_DIR, 'blason.sqlite'))) {
    execFileSync('tsx', ['scripts/seed-demo.ts'], { stdio: 'inherit', env });
  }
}

const esbuild = resolve('node_modules', '.bin', 'esbuild');
const bundle = [
  'src/server/index.ts',
  'src/mcp/server.ts',
  'src/mcp/code-mode/sandbox-worker.ts',
  '--outbase=src',
  '--bundle',
  '--platform=node',
  '--format=esm',
  '--packages=external',
  '--target=node24',
  '--sourcemap',
  '--outdir=dist',
];
execFileSync('node', ['scripts/copy-assets.mjs'], { stdio: 'inherit', env });
execFileSync(esbuild, bundle, { stdio: 'inherit', env });

const children: ChildProcess[] = [
  spawn(esbuild, [...bundle, '--watch'], { stdio: 'inherit', env }),
  spawn('node', ['--watch', 'dist/server/index.js'], { stdio: 'inherit', env }),
  spawn('vite', [], { stdio: 'inherit', env }),
];

let shuttingDown = false;
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) child.kill(signal);
  setTimeout(() => process.exit(0), 500);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
