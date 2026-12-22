#!/usr/bin/env node
// Screenshots of the documentation, from demo data: npm run build:web && npm run capture
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:4327';
const OUT = join('docs', 'screenshots');
mkdirSync(OUT, { recursive: true });

const server = spawn(join('node_modules', '.bin', 'tsx'), ['tests/e2e/server.ts'], {
  stdio: 'inherit',
});
// The language of date fields comes from the browser, not from the page.
const browser = await chromium.launch({
  args: ['--lang=fr-FR'],
  env: { ...process.env, LANG: 'fr_FR.UTF-8', LANGUAGE: 'fr' },
});
try {
  for (let turn = 0; ; turn += 1) {
    if (
      await fetch(`${BASE}/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (turn > 60) throw new Error('the demo server does not start');
    await new Promise((done) => setTimeout(done, 500));
  }
  const page = await browser.newPage({
    locale: 'fr-FR',
    viewport: { width: 1280, height: 860 },
    deviceScaleFactor: 1.5,
  });
  const shot = (name) => page.screenshot({ path: join(OUT, `${name}.png`) });
  const open = async (path) => {
    await page.goto(`${BASE}${path}`);
    await page.waitForLoadState('networkidle');
  };
  await open('/');
  await page.getByLabel('Code', { exact: true }).fill('code-de-demonstration');
  await page.getByLabel('Code, une seconde fois').fill('code-de-demonstration');
  await page.getByRole('button', { name: 'Ouvrir BLASON' }).click();
  await page.getByRole('heading', { name: /à traiter/ }).waitFor();
  await page.waitForLoadState('networkidle');
  await shot('veille');
  await open('/credentials');
  await shot('cles');
  await page.getByRole('link', { name: 'Déploiement du site' }).click();
  await page.getByRole('heading', { name: 'Historique' }).waitFor();
  await page.waitForLoadState('networkidle');
  await shot('fiche');
  await open('/settings/approbations');
  await shot('approbations');
} finally {
  await browser.close();
  server.kill('SIGTERM');
}
