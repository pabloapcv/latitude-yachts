#!/usr/bin/env node
/**
 * Plan-your-day + fleet capacity filter checks (no site build step).
 *
 * Usage (from repo root, with a static server on :8080):
 *   python3 -m http.server 8080
 *   node tests/plan-filters.mjs
 *
 * Optional: PLAYWRIGHT_BASE=http://127.0.0.1:8080 SCREENSHOT_DIR=... node tests/plan-filters.mjs
 */
import { createRequire } from 'module';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  try {
    ({ chromium } = require('/tmp/node_modules/playwright'));
  } catch {
    console.error('Install playwright first: npm install playwright && npx playwright install chromium');
    process.exit(1);
  }
}

const BASE = process.env.PLAYWRIGHT_BASE || 'http://127.0.0.1:8080';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = process.env.SCREENSHOT_DIR || join(ROOT, 'tests', 'screenshots');
mkdirSync(SHOT_DIR, { recursive: true });

const GROUPS = [
  { value: '2-6', min: 2, label: '2–6 guests' },
  { value: '7-12', min: 7, label: '7–12 guests' },
  { value: '13-25', min: 13, label: '13–25 guests' },
  { value: '25plus', min: 25, label: '25+ guests' },
];
const LENGTHS = ['21-40', '41-70', '71plus'];

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function fleetState(page) {
  return page.evaluate(() => ({
    count: FILTERED.length,
    minCap: FILTERED.length ? Math.min(...FILTERED.map((y) => y.capacity ?? -1)) : null,
    undersized: FILTERED.filter((y) => filters.guestsMin != null && (y.capacity == null || y.capacity < filters.guestsMin)).length,
    guestsMin: filters.guestsMin,
    group: filters.group,
    length: filters.length,
    occasion: filters.occasion,
    hash: location.hash,
    badge: document.getElementById('heroPanelBadge')?.textContent || '',
    activeText: document.getElementById('fleetActiveFilters')?.innerText || '',
  }));
}

async function gotoHome(page) {
  await page.goto(`${BASE}/index.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => typeof ALL !== 'undefined' && ALL.length > 0);
  await page.waitForTimeout(200);
}

async function selectPlan(page, { group, length, occasion } = {}) {
  // Clear defaults by toggling active chips off, then apply requested
  for (const sel of ['#groupChips .plan-chip.active', '#sizeChips .plan-chip.active', '#occasionChips .plan-chip.active']) {
    const active = page.locator(sel);
    if (await active.count()) await active.first().click();
  }
  if (group) await page.locator(`#groupChips [data-value="${group}"]`).click();
  if (length) await page.locator(`#sizeChips [data-value="${length}"]`).click();
  if (occasion) await page.locator(`#occasionChips [data-value="${occasion}"]`).click();
  await page.waitForTimeout(100);
}

const results = [];
let failed = 0;

async function run(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    results.push({ name, ok: false, error: err.message });
    console.error(`FAIL  ${name}\n  ${err.message}`);
  }
}

const browser = await chromium.launch();
const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const mobile = await browser.newPage({ viewport: { width: 390, height: 844, isMobile: true } });

await run('every group chip filters by capacity lower bound', async () => {
  await gotoHome(desktop);
  for (const g of GROUPS) {
    await selectPlan(desktop, { group: g.value });
    await desktop.locator('#heroPanelCta').click();
    await desktop.waitForTimeout(300);
    const s = await fleetState(desktop);
    assert(s.guestsMin === g.min, `${g.value}: guestsMin=${s.guestsMin}`);
    assert(s.undersized === 0, `${g.value}: ${s.undersized} undersized boats`);
    assert(s.minCap == null || s.minCap >= g.min, `${g.value}: minCap ${s.minCap} < ${g.min}`);
    assert(s.count > 0, `${g.value}: unexpected empty results`);
    results.push({ name: `count group=${g.value}`, ok: true, count: s.count, minCap: s.minCap });
    console.log(`  group ${g.value}: ${s.count} boats, min capacity ${s.minCap}`);
    await desktop.goto(`${BASE}/index.html`, { waitUntil: 'networkidle' });
    await desktop.waitForFunction(() => typeof ALL !== 'undefined' && ALL.length > 0);
  }
});

await run('every group x boat-size combination respects capacity AND length', async () => {
  const matrix = [];
  for (const g of GROUPS) {
    for (const len of LENGTHS) {
      await gotoHome(desktop);
      await selectPlan(desktop, { group: g.value, length: len });
      await desktop.locator('#heroPanelCta').click();
      await desktop.waitForTimeout(250);
      const s = await fleetState(desktop);
      let lengthOk;
      if (len === '71plus') {
        lengthOk = await desktop.evaluate(() => FILTERED.every((y) => y.size >= 71));
      } else {
        lengthOk = await desktop.evaluate(([min, max]) => FILTERED.every((y) => y.size >= min && y.size <= max), len.split('-').map(Number));
      }
      assert(s.undersized === 0, `${g.value} x ${len}: undersized boats present`);
      assert(lengthOk, `${g.value} x ${len}: length filter broken`);
      matrix.push({ group: g.value, length: len, count: s.count, minCap: s.minCap });
      console.log(`  ${g.value} x ${len}: ${s.count} (minCap ${s.minCap})`);
    }
  }
  writeFileSync(join(SHOT_DIR, 'filter-matrix.json'), JSON.stringify(matrix, null, 2));
});

await run('chips toggle off and clear that filter', async () => {
  await gotoHome(desktop);
  await selectPlan(desktop, { group: '13-25', length: '41-70' });
  // toggle group off
  await desktop.locator('#groupChips [data-value="13-25"]').click();
  const href = await desktop.locator('#heroPanelCta').getAttribute('href');
  assert(!href.includes('group='), `expected group cleared in href, got ${href}`);
  assert(href.includes('length=41-70'), `length should remain, got ${href}`);
  await desktop.locator('#heroPanelCta').click();
  await desktop.waitForTimeout(250);
  const s = await fleetState(desktop);
  assert(s.guestsMin == null, 'guestsMin should be cleared');
  assert(s.length === '41-70', 'length should remain');
});

await run('price pill updates live and empty state clears filters', async () => {
  await gotoHome(desktop);
  await selectPlan(desktop, { group: '2-6', length: '41-70' });
  const mid = await desktop.locator('#heroPanelBadge').innerText();
  assert(/\$[\d,]+\s+[–-]\s+\$[\d,]+/.test(mid), `badge should show range, got ${mid}`);
  // Impossible combo: 25+ guests on 21-40 ft boats (max capacity in that band is 13)
  await selectPlan(desktop, { group: '25plus', length: '21-40' });
  const empty = await desktop.locator('#heroPanelBadge').innerText();
  assert(/no matches/i.test(empty), `expected empty badge, got ${empty}`);
  await desktop.locator('#heroPanelBadge').click();
  await desktop.waitForTimeout(150);
  const after = await desktop.evaluate(() => ({ group: planState.group, length: planState.length }));
  assert(after.group == null && after.length == null, 'clearing badge should reset plan filters');
});

await run('occasion does not zero results; prefills booking notes', async () => {
  await gotoHome(desktop);
  await selectPlan(desktop, { group: '7-12', length: '41-70', occasion: 'Birthday' });
  await desktop.locator('#heroPanelCta').click();
  await desktop.waitForTimeout(300);
  const s = await fleetState(desktop);
  assert(s.count > 0, 'occasion should not empty fleet');
  assert(s.occasion === 'Birthday', 'occasion should be on filters');
  assert(s.hash.includes('occasion=Birthday'), `hash missing occasion: ${s.hash}`);
  await desktop.goto(`${BASE}/index.html#booking`);
  await desktop.waitForTimeout(400);
  const notes = await desktop.locator('#bookNotes').inputValue();
  assert(/Birthday/i.test(notes), `booking notes should include Birthday, got "${notes}"`);
});

await run('direct hash params apply on load; back/forward works', async () => {
  await desktop.goto(`${BASE}/index.html#fleet?group=7-12&length=21-40`, { waitUntil: 'networkidle' });
  await desktop.waitForFunction(() => typeof FILTERED !== 'undefined' && document.getElementById('page-fleet')?.classList.contains('active'));
  await desktop.waitForTimeout(300);
  let s = await fleetState(desktop);
  assert(s.guestsMin === 7, `expected guestsMin 7, got ${s.guestsMin}`);
  assert(s.undersized === 0, 'direct link returned undersized boats');
  assert(s.length === '21-40', `length ${s.length}`);
  await desktop.goto(`${BASE}/index.html#fleet?group=25plus`, { waitUntil: 'networkidle' });
  await desktop.waitForTimeout(300);
  s = await fleetState(desktop);
  assert(s.guestsMin === 25 && s.undersized === 0, '25plus direct link failed');
  await desktop.goBack();
  await desktop.waitForTimeout(300);
  s = await fleetState(desktop);
  assert(s.guestsMin === 7 && s.length === '21-40', `back failed: ${JSON.stringify(s)}`);
});

await run('fleet sidebar group pills use same capacity rule', async () => {
  await desktop.goto(`${BASE}/index.html#fleet`, { waitUntil: 'networkidle' });
  await desktop.waitForFunction(() => typeof FILTERED !== 'undefined');
  await desktop.locator('#filterGuests [data-group="13-25"]').click();
  await desktop.waitForTimeout(200);
  const s = await fleetState(desktop);
  assert(s.guestsMin === 13 && s.undersized === 0, 'sidebar group filter failed');
  assert(s.activeText.includes('13'), `active filters missing group: ${s.activeText}`);
});

await run('mobile width plan panel and results', async () => {
  await mobile.goto(`${BASE}/index.html`, { waitUntil: 'networkidle' });
  await mobile.waitForFunction(() => typeof ALL !== 'undefined' && ALL.length > 0);
  await selectPlan(mobile, { group: '13-25', length: '41-70' });
  await mobile.locator('#heroPanelCta').click();
  await mobile.waitForTimeout(400);
  const s = await fleetState(mobile);
  assert(s.undersized === 0 && s.guestsMin === 13, 'mobile filter failed');
  await mobile.screenshot({ path: join(SHOT_DIR, 'after-mobile-13-25.png'), fullPage: false });
});

await run('after screenshots (desktop)', async () => {
  await gotoHome(desktop);
  await desktop.locator('.hero-panel').screenshot({ path: join(SHOT_DIR, 'after-plan-panel-desktop.png') });
  await selectPlan(desktop, { group: '25plus', length: '41-70' });
  await desktop.locator('#heroPanelCta').click();
  await desktop.waitForTimeout(400);
  await desktop.locator('#page-fleet .fleet-layout').screenshot({ path: join(SHOT_DIR, 'after-fleet-25plus-desktop.png') });
});

await run('71 ft+ filter includes 222-foot event yacht', async () => {
  await gotoHome(desktop);
  await selectPlan(desktop, { length: '71plus' });
  await desktop.locator('#heroPanelCta').click();
  await desktop.waitForTimeout(300);
  const has222 = await desktop.evaluate(() => FILTERED.some((y) => y.size === 222));
  assert(has222, '222-foot event yacht should appear in 71 ft+ filter');
  const has120 = await desktop.evaluate(() => FILTERED.some((y) => y.size === 120 && y.name.includes('Event')));
  assert(has120, '120-foot event yacht should appear in 71 ft+ filter');
});

await run('25+ guests filter includes high-capacity event yachts', async () => {
  await gotoHome(desktop);
  await selectPlan(desktop, { group: '25plus' });
  await desktop.locator('#heroPanelCta').click();
  await desktop.waitForTimeout(300);
  const has350cap = await desktop.evaluate(() => FILTERED.some((y) => y.capacity >= 350));
  assert(has350cap, '350+ capacity event yacht should appear in 25+ filter');
  const has600cap = await desktop.evaluate(() => FILTERED.some((y) => y.capacity >= 600));
  assert(has600cap, '600 capacity event yacht should appear in 25+ filter');
});

await run('event yachts show Price on request in fleet cards', async () => {
  await desktop.goto(`${BASE}/index.html#fleet?length=71plus`, { waitUntil: 'networkidle' });
  await desktop.waitForFunction(() => typeof FILTERED !== 'undefined');
  await desktop.waitForTimeout(300);
  // Set sort to size-desc to see the largest yachts (event yachts) first
  await desktop.locator('#fleetSort').selectOption('size-desc');
  await desktop.waitForTimeout(300);
  const cardText = await desktop.evaluate(() => {
    const cards = document.querySelectorAll('.yacht-card');
    for (const card of cards) {
      const name = card.querySelector('h3')?.textContent || '';
      if (name.includes('Event Yacht')) {
        return card.querySelector('.yacht-card-price')?.textContent || '';
      }
    }
    return '';
  });
  assert(cardText.includes('Price on request'), `event yacht card should show "Price on request", got: ${cardText}`);
});

await run('event yacht detail page shows Price on request', async () => {
  // Navigate to the 120' Event Yacht detail page
  const eventYachtId = await desktop.evaluate(() => ALL.find(y => y.name === "120' Event Yacht")?.id);
  await desktop.goto(`${BASE}/index.html#vessel/${eventYachtId}`, { waitUntil: 'networkidle' });
  await desktop.waitForTimeout(400);
  const priceText = await desktop.locator('.price-card-price').innerText();
  assert(priceText.includes('Price on request'), `detail page should show "Price on request", got: ${priceText}`);
});

await browser.close();

writeFileSync(join(SHOT_DIR, 'test-results.json'), JSON.stringify({ failed, results }, null, 2));
console.log(`\n${failed ? 'FAILED' : 'OK'}: ${results.filter((r) => r.ok).length} checks, ${failed} failures`);
process.exit(failed ? 1 : 0);
