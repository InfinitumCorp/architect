import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { chromium, type Browser, type Page } from 'playwright';
import { beforeAll, afterAll, it, expect } from 'vitest';
import { Architect } from '../src/architect.js';
import { createArchitectServer } from '../src/server.js';
import { ScriptedBrain } from './helpers.js';

let server: Server, browser: Browser, dir: string, base: string, architect: Architect;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'conductor-refresh-'));
  const brain = new ScriptedBrain({ summary: 'unused', permissions: [], startUrl: null, steps: [], successCriteria: [] }, []);
  architect = new Architect({ brain, instruments: [], dataDir: dir });
  server = createArchitectServer({ architect });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch({ headless: true });
}, 30000);
afterAll(async () => { await browser?.close(); await architect?.dispose(); server?.close(); await rm(dir, { recursive: true, force: true }); });

/** The podium on a stand-in API, with the 5 s poll off and one chosen reply held back until released. */
async function podium(extra: Record<string, unknown> = {}) {
  const page: Page = await browser.newPage();
  await page.addInitScript('window.setInterval = () => 0');
  const schedule = { name: 'daily-compare', score: 'compare', everyMinutes: 60, inputs: {}, autonomy: 'accompaniment', enabled: true, ...extra };
  let holding = '';
  let caught: (release: () => void) => void;
  await page.route('**/v1/**', async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() === 'POST') schedule.enabled = request.postDataJSON().enabled;
    // Taken now, so a held reply still carries what was true when it was asked for.
    const body = JSON.stringify(pathname === '/v1/schedules' ? [schedule] : pathname === '/v1/scores' ? [{ name: 'compare', description: '', inputs: [], score: { steps: [], permissions: [] } }] : []);
    if (request.method() === 'GET' && pathname === holding) {
      holding = '';
      await new Promise<void>(release => caught(release));
    }
    await route.fulfill({ contentType: 'application/json', body });
  });
  const hold = (pathname: string) => { holding = pathname; return new Promise<() => void>(r => { caught = r; }); };
  await page.goto(base + '/podium');
  await page.getByText('Server connected').waitFor();
  return { page, hold };
}

it('shows a change saved while an earlier refresh was still loading', async () => {
  const { page, hold } = await podium();
  await page.getByRole('link', { name: 'Schedules', exact: true }).click();
  await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  const held = hold('/v1/schedules');
  await page.evaluate("window.dispatchEvent(new Event('online'))");
  const release = await held;
  const saved = page.waitForResponse(r => r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await saved;
  release();
  await page.locator('.status.paused').waitFor({ timeout: 3000 });
  await page.close();
});

it('does not draw the schedules page over the one moved to while it was loading', async () => {
  const { page, hold } = await podium();
  const held = hold('/v1/scores');
  await page.getByRole('link', { name: 'Schedules', exact: true }).click();
  const release = await held;
  await page.getByRole('link', { name: /Performances/ }).click();
  await page.locator('#compose').waitFor();
  release();
  await page.waitForTimeout(500);
  expect(await page.locator('#compose').count()).toBe(1);
  await page.close();
});

it('keeps the office hours and permission limit of a schedule edited here', async () => {
  const kept = { window: { days: [1, 2], from: '09:00', to: '17:00' }, permissions: ['browser'] };
  const { page } = await podium(kept);
  await page.getByRole('link', { name: 'Schedules', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.locator('#modal [name=frequency]').fill('90');
  const saved = page.waitForRequest(r => r.method() === 'POST');
  await page.getByRole('button', { name: 'Save schedule', exact: true }).click();
  expect((await saved).postDataJSON()).toMatchObject({ everyMinutes: 90, ...kept });
  await page.close();
});
