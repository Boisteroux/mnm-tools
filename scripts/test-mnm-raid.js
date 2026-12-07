// End-to-end check of the Raid Planner's Phase 1 acceptance criteria
// (docs/mnm-raid-spec.md §9): build a 2-group plan with 5 steps, zones, arrows and notes
// through the real UI; save, reload, export, import; play it back on desktop and on a
// phone-sized viewer. Needs the site served locally and Playwright installed:
//   npx serve mnmdb -l 5601        (another terminal)
//   node scripts/test-mnm-raid.js  [http://localhost:5601]  [screenshot dir]
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');

const BASE = process.argv[2] || 'http://localhost:5601';
const SHOTS = process.argv[3] || null;
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) failed++; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };

// Playback smoothness: record rAF intervals while the plan plays.
async function playAndMeasure(page) {
  await page.evaluate(() => { window.__f = []; let last = performance.now(); const t = (n) => { window.__f.push(n - last); last = n; if (window.__f.length < 100000) window.__raf = requestAnimationFrame(t); }; window.__raf = requestAnimationFrame(t); });
  await page.click('.rp-pp');
  await page.waitForFunction(() => document.querySelector('.rp-pp').textContent === '▶', null, { timeout: 60000 });
  return page.evaluate(() => {
    cancelAnimationFrame(window.__raf);
    const f = window.__f.slice(5).sort((a, b) => a - b);
    return { frames: f.length, median: f[Math.floor(f.length / 2)], p95: f[Math.floor(f.length * 0.95)] };
  });
}

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await desk.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  // Third-party loads (Turnstile, the API) can fail offline; only errors from this site count.
  page.on('console', (m) => { if (m.type() === 'error' && (m.location().url || '').startsWith(BASE)) errors.push(m.text()); });

  const waitSaved = () => page.waitForFunction(() => document.getElementById('rp-saved').textContent === 'Saved in this browser');
  console.log('Landing: the example');
  await page.goto(BASE + '/#/raid');
  await page.waitForSelector('#rp-edit');
  ok(await page.locator('#rp-encname').textContent() === 'Nyxx' && await page.locator('#rp-exnote').isVisible(), 'first visit opens the default fight (Nyxx) as the example, in the editor');
  ok(await page.locator('.rp-stab').count() === 9, 'example has 9 steps');
  ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'the raid planner defaults to dark');
  ok(await page.evaluate(() => !localStorage.getItem('mnmraid.index') || JSON.parse(localStorage.getItem('mnmraid.index')).length === 0), 'opening the example saves nothing');
  await page.fill('[data-b="plan.title"]', 'My Nyxx'); await page.locator('[data-b="plan.title"]').blur(); await waitSaved();
  const forked = await page.evaluate(() => location.hash);
  ok(/^#\/raid\/local-.*\/edit$/.test(forked) && await page.locator('#rp-exnote').count() === 0, 'first change saves the example as your own plan (' + forked + ')');
  const ex = await page.evaluate(() => fetch('mnm-raid/examples/nyxx.mnmraid.json').then((r) => r.json()));
  ok(ex.title !== 'My Nyxx', 'the shipped example is unchanged');

  console.log('New plan: fight cards, group stepper, caps');
  await page.click('.rp-top a[href="#/raid/new"]');
  await page.waitForSelector('.rp-encc');
  await page.click('.rp-encc:has-text("Bone Construct")');
  ok(await page.locator('#rp-ngroups').textContent() === '1' && await page.locator('[data-n="1"]').isDisabled(), 'Bone Construct is capped at 1 group');
  await page.click('.rp-encc:has-text("Gaduuz")');
  for (let i = 0; i < 6; i++) if (!(await page.locator('[data-n="1"]').isDisabled())) await page.click('[data-n="1"]');
  ok(await page.locator('#rp-ngroups').textContent() === '5', 'other fights stop at 5 groups');
  for (let i = 0; i < 3; i++) await page.click('[data-n="-1"]');
  ok(await page.locator('#rp-ngroups').textContent() === '2', 'stepper back to 2');
  await page.fill('#rp-ntitle', 'E2E Gaduuz plan');
  await page.click('#rp-create');
  await page.waitForSelector('#rp-edit');
  const id = (await page.evaluate(() => location.hash)).split('/')[2];
  ok(/^local-/.test(id), 'editor opened for ' + id);

  const svg = page.locator('#rp-stage svg');
  const box = await svg.boundingBox();
  // arena units → screen pixels
  const at = (x, y) => page.evaluate(([x, y]) => { const s = document.querySelector('#rp-stage svg'); const p = new DOMPoint(x, y).matrixTransform(s.getScreenCTM()); return [p.x, p.y]; }, [x, y]);
  const clickAt = async (x, y) => { const [px, py] = await at(x, y); await page.mouse.click(px, py); };
  const dragAt = async (x1, y1, x2, y2) => { const [a, b] = await at(x1, y1), [c, d] = await at(x2, y2); await page.mouse.move(a, b); await page.mouse.down(); await page.mouse.move((a + c) / 2, (b + d) / 2, { steps: 4 }); await page.mouse.move(c, d, { steps: 4 }); await page.mouse.up(); };
  const plan = () => page.evaluate((id) => JSON.parse(localStorage.getItem('mnmraid.plan.' + id)), id);

  const p0 = await plan();
  ok(p0.arena.kind === 'image' && p0.arena.src === 'maps/glass_flats.avif' && p0.arena.crop[2] === 1485, 'Gaduuz opens on the cropped Glass Flats map');
  // palette: drag the first chip onto the arena, then place everyone else
  const chip = page.locator('.rp-chip3[data-tray]').first(), cb = await chip.boundingBox(), [tx, ty] = await at(500, 500);
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2); await page.mouse.down();
  await page.mouse.move(tx - 40, ty, { steps: 5 }); await page.mouse.move(tx, ty, { steps: 5 }); await page.mouse.up();
  await waitSaved();
  ok(Object.keys((await plan()).steps[0].state).some((k) => /^p\d/.test(k)), 'a chip dragged from the palette lands on the arena');
  await page.click('[data-act="place-all"]');
  await page.keyboard.press('Escape'); // nothing selected → the right panel shows the step's settings
  await page.fill('[data-b="st.notes"]', 'Everyone **stacks** at the south door.');
  await page.locator('[data-b="st.notes"]').blur();
  // 4 more steps, each with its own zone/arrow/note and movement
  const shapes = ['circle', 'cone', 'line', 'rect'];
  for (let i = 0; i < 4; i++) {
    await page.click('.rp-stepplus');
    await page.fill('[data-b="st.title"]', 'Phase ' + (i + 2));
    await page.fill('[data-b="st.notes"]', 'Step ' + (i + 2) + ' notes: move **left** and dodge.');
    await page.locator('[data-b="st.notes"]').blur();
    await page.click('[data-tool="' + shapes[i] + '"]');
    await clickAt(300 + i * 100, 300);
    await page.click('[data-tool="arrow"]');
    await dragAt(200, 600 + i * 30, 450, 450 + i * 30);
    await waitSaved();
    const p = await plan();
    const pid = p.roster.groups[0].slots[0].id, s = p.steps[i + 1].state[pid];
    await page.click('[data-tool="select"]');
    await dragAt(s.x, s.y, s.x - 80, s.y - 120 - i * 40);
  }
  await page.click('[data-tool="text"]'); await clickAt(500, 120);
  await page.click('[data-ltab="marks"]'); await page.click('[data-tray="mk:skull"]'); await clickAt(700, 700);
  await page.click('[data-rtab="ov"]');
  await page.fill('[data-b="ov"]', '## Setup\n- G1 tanks\n\n## Dodge\nRun to the wall.');
  await page.locator('[data-b="ov"]').blur();
  await waitSaved();
  let p = await plan();
  const zones = p.objects.filter((o) => o.kind === 'zone').length, arrows = p.objects.filter((o) => o.kind === 'arrow').length;
  ok(p.roster.groups.length === 2 && p.roster.groups.every((g) => g.slots.length === 6), '2 groups × 6 slots');
  ok(p.steps.length === 5, '5 steps (' + p.steps.length + ')');
  ok(zones === 4 && new Set(p.objects.filter((o) => o.kind === 'zone').map((o) => o.shape)).size === 4, '4 zones, one of each shape');
  ok(arrows === 4, '4 arrows');
  ok(p.steps.every((s) => s.notes), 'every step has notes');
  ok(p.overview.includes('## Dodge'), 'overview saved');
  const pid = p.roster.groups[0].slots[0].id;
  ok(p.steps[1].state[pid].y !== p.steps[4].state[pid].y, 'token positions differ between steps');
  // pick a class for a slot from its palette chip: role follows the class (Wizard → ranged DPS)
  await page.click('[data-ltab="roster"]'); await page.click('.rp-chip3[data-tray="' + pid + '"]');
  if (await page.locator('[data-set="class"][data-v="wizard"]').isHidden()) await page.click('.rp-more summary'); // not a tank class: under "Other classes"
  await page.click('[data-set="class"][data-v="wizard"]'); await waitSaved();
  const s0 = (await plan()).roster.groups[0].slots[0];
  ok(s0.class === 'wizard' && s0.role === 'ranged', 'Wizard slot becomes ranged DPS');
  ok(await page.locator('.rp-o[data-id="' + pid + '"] .rp-code').textContent() === 'WIZ', 'its token reads WIZ');
  p = await plan();

  // undo/redo
  const before = JSON.stringify(p.steps);
  await page.click('[data-ltab="enc"]'); await page.click('[data-tray="new:add"]'); await clickAt(800, 200); await waitSaved();
  ok((await plan()).objects.some((o) => o.kind === 'add'), 'add placed');
  await page.keyboard.press('Control+z'); await waitSaved();
  ok(JSON.stringify((await plan()).steps) === before, 'undo restores');
  await page.keyboard.press('Control+Shift+z'); await waitSaved();
  ok((await plan()).objects.some((o) => o.kind === 'add'), 'redo re-applies');
  await shot(page, 'desktop-editor');

  // an ability, and a step triggered by it (the viewer shows it as a banner)
  await page.click('[data-ltab="enc"]'); await page.click('.rp-encedit summary'); await page.click('[data-act="ab-add"]'); await waitSaved();
  await page.keyboard.press('Escape'); await page.click('#rp-steps [data-step="1"]');
  await page.selectOption('[data-b="st.ttype"]', 'ability'); await waitSaved();
  console.log('Reload');
  await page.reload(); await page.waitForSelector('#rp-edit');
  p = await plan();
  ok(p.steps.length === 5 && p.objects.filter((o) => o.kind === 'zone').length === 4, 'plan survives a reload');
  ok(await page.locator('.rp-stab').count() === 5, 'step tabs show 5 steps');
  ok(await page.locator('.rp-code').count() > 0 || p.roster.groups.every((g) => g.slots.every((s) => !s.class)), 'tokens with a class show its 3-letter code');
  await page.click('[data-act="assign"]');
  ok(await page.locator('.rp-asgr').count() === 12, 'assignments list all 12 slots');
  await page.click('[data-act="assign"]');

  console.log('Export → import');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.rp-top [data-act="export"]')]);
  const file = path.join(os.tmpdir(), 'mnmraid-e2e.mnmraid.json'); await dl.saveAs(file);
  const exported = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok(exported.v === 1 && exported.steps.length === 5, 'export is a v1 plan with 5 steps (' + dl.suggestedFilename() + ')');
  await page.goto(BASE + '/#/raid/plans'); await page.waitForSelector('#rp-import', { state: 'attached' });
  await page.setInputFiles('#rp-import', file);
  await page.waitForSelector('#rp-viewer');
  const id2 = (await page.evaluate(() => location.hash)).split('/')[2];
  const imp = await page.evaluate((id) => JSON.parse(localStorage.getItem('mnmraid.plan.' + id)), id2);
  ok(id2 !== id && JSON.stringify(imp.steps) === JSON.stringify(exported.steps) && JSON.stringify(imp.roster) === JSON.stringify(exported.roster), 'import reproduces steps + roster as a new plan');

  console.log('Desktop viewer playback');
  const m = await playAndMeasure(page);
  ok(m.frames > 200 && m.median < 20, 'smooth: ' + m.frames + ' frames, median ' + m.median.toFixed(1) + 'ms, p95 ' + m.p95.toFixed(1) + 'ms');
  ok(await page.locator('.rp-stepc.on').innerText().then((t) => t.startsWith('5')), 'playback ends on step 5');
  await page.click('.rp-strip [data-step="1"]');
  ok(await page.locator('#rp-banner').isVisible(), 'ability step shows the banner');
  await shot(page, 'desktop-viewer');

  console.log('Phone viewer');
  const phone = await browser.newContext({ ...devices['iPhone 13'], storageState: await desk.storageState() });
  const ph = await phone.newPage();
  ph.on('pageerror', (e) => errors.push('phone: ' + e.message));
  await ph.goto(BASE + '/#/raid/' + id + '/edit');
  await ph.waitForSelector('#rp-viewer');
  ok(await ph.locator('text=Editing needs a desktop').count() === 1, 'edit route falls back to the viewer on a phone');
  const pm = await playAndMeasure(ph);
  ok(pm.frames > 200 && pm.median < 20, 'phone smooth: ' + pm.frames + ' frames, median ' + pm.median.toFixed(1) + 'ms, p95 ' + pm.p95.toFixed(1) + 'ms');
  await ph.tap('[data-hl^="group:"]');
  ok(await ph.locator('.rp-o[opacity="0.16"]').count() >= 6, 'highlight dims the other group');
  await ph.evaluate(() => window.scrollTo(0, 0));
  await ph.tap('[data-step="3"]');
  await shot(ph, 'phone-viewer');
  ok(await ph.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal overflow on phone');

  console.log('Caps in the editor, fight switcher, landing');
  await page.goto(BASE + '/#/raid/' + id + '/edit'); await page.waitForSelector('#rp-edit');
  await page.click('[data-act="fights"]'); await page.click('[data-newfight="bone-construct"]');
  await page.waitForFunction((id) => location.hash.endsWith('/edit') && !location.hash.includes(id), id); await page.waitForSelector('#rp-edit');
  await page.waitForFunction(() => (document.querySelector('#rp-encname') || {}).textContent === 'Bone Construct', null, { timeout: 5000 }).catch(() => {});
  ok(await page.locator('#rp-encname').textContent() === 'Bone Construct' && await page.locator('[data-act="group-add"]').isDisabled(), 'fight switcher starts a Bone Construct plan; + Add group is disabled at its cap');
  ok(await page.locator('.rp-chipadd').count() === 0, 'a full group (6) offers no + slot');
  // A fight with a template (Nyxx) starts from it, not from a blank plan.
  await page.click('[data-act="fights"]'); await page.click('[data-newfight="nyxx"]');
  await page.waitForFunction(() => document.querySelector('#rp-encname') && document.querySelector('#rp-encname').textContent === 'Nyxx'); await page.waitForSelector('.rp-stab');
  ok(await page.locator('.rp-stab').count() === 9 && !(await page.evaluate(() => location.hash)).includes('nyxx-template'), 'Nyxx starts from its template (9 steps) under a new id');
  await page.click('[data-act="fights"]'); await page.click('[data-newfight="bone-construct"]');
  await page.waitForFunction(() => document.querySelector('#rp-encname') && document.querySelector('#rp-encname').textContent === 'Bone Construct'); await page.waitForSelector('#rp-edit');
  const bc = (await page.evaluate(() => location.hash)).split('/')[2];
  await page.goto(BASE + '/#/raid'); await page.waitForSelector('#rp-edit');
  ok(await page.locator('#rp-encname').textContent() === 'Bone Construct' && await page.locator('#rp-exnote').count() === 0, 'returning to #/raid reopens your last plan (' + bc + ')');

  console.log('Example plan (viewer)');
  await page.goto(BASE + '/#/raid/example'); await page.waitForSelector('#rp-viewer');
  ok(await page.locator('.rp-stepc').count() === 9, 'example viewer shows 9 steps');
  await page.click('.rp-strip [data-step="2"]');
  ok((await page.locator('#rp-cap-b').innerText()).includes('snare or root him'), 'step 3 caption comes from the linked overview section');
  await shot(page, 'example-viewer');

  console.log('Theme');
  await page.goto(BASE + '/#/'); await page.waitForTimeout(200);
  ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'light', 'the rest of the site stays light');
  await page.goto(BASE + '/#/raid/example'); await page.waitForSelector('#rp-viewer');
  ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'navigating into the planner switches to dark');
  await page.click('#theme-toggle');
  await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(200);
  await page.evaluate(() => { location.hash = '#/raid/example'; }); await page.waitForSelector('#rp-viewer');
  ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'light' && await page.evaluate(() => localStorage.getItem('theme')) === null, 'choosing light in the planner sticks there and leaves the site setting alone');

  ok(!errors.length, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  console.log(failed ? '\n' + failed + ' check(s) FAILED' : '\nAll checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
