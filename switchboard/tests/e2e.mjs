import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// End-to-end test: loads the extension in Chromium and runs the full flow against the demo bots.
// Setup: npm install playwright && npx playwright install chromium
// Run from the switchboard folder: node tests/e2e.mjs
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import { spawn } from 'node:child_process';

const EXT = path.join(ROOT, 'extension');
const DEMO = path.join(ROOT, 'demo');
const OUT = path.join(ROOT, 'tests', 'screenshots');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[e2e]', ...a);

const server = spawn('python3', ['-m', 'http.server', '8765', '--bind', '127.0.0.1'], { cwd: DEMO, stdio: 'ignore' });
await sleep(800);

const ctx = await chromium.launchPersistentContext(path.join(tmpdir(), 'switchboard-test-' + Date.now()), {
  channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  viewport: { width: 1000, height: 760 },
});
let failures = 0;
const check = (cond, msg) => { log(cond ? 'PASS' : 'FAIL', msg); if (!cond) failures++; };

try {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 10000 });
  const extId = sw.url().split('/')[2];
  log('extension id', extId);

  const bright = await ctx.newPage();
  await bright.goto('http://localhost:8765/brightline.html');
  const north = await ctx.newPage();
  await north.goto('http://localhost:8765/northstar.html');
  const panel = await ctx.newPage();
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.goto(`chrome-extension://${extId}/sidepanel.html`);
  const errors = [];
  for (const p of [panel, bright, north]) p.on('pageerror', (e) => errors.push(e.message));

  const tabs = await panel.evaluate(() => chrome.tabs.query({}));
  const bTab = tabs.find((t) => t.url.includes('brightline')).id;
  const nTab = tabs.find((t) => t.url.includes('northstar')).id;
  const cmd = (type, p = {}) => panel.evaluate(([type, p]) => chrome.runtime.sendMessage({ type, ...p }), [type, p]);
  const getState = async () => (await panel.evaluate(() => chrome.storage.local.get('state'))).state;

  async function clickCenter(page, sel) {
    const bb = await page.locator(sel).boundingBox();
    const x = bb.x + bb.width / 2, y = bb.y + bb.height / 2;
    await page.mouse.move(x - 5, y - 5);
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  }

  async function setup(page, tabId, name, shot) {
    await sleep(2500); // let greeting finish
    const r = await cmd('bot:connect', { tabId, name });
    check(r.ok && r.mode === 'picking', `${name}: connect starts setup (${JSON.stringify(r)})`);
    await page.bringToFront();
    await page.waitForSelector('[data-switchboard]', { state: 'attached', timeout: 5000 });
    await clickCenter(page, '#messages .msg.bot');
    await sleep(400);
    check((await getState()).picker?.step === 2, `${name}: step 1 picked conversation area`);
    await clickCenter(page, '#input');
    await sleep(400);
    check((await getState()).picker?.step === 3, `${name}: step 2 picked message box`);
    if (shot) await page.screenshot({ path: `${OUT}/picker-step3.png` });
    await clickCenter(page, '#send'); // disabled button: must still be pickable
    await sleep(900);
    const s = await getState();
    const bot = Object.values(s.bots).find((b) => b.tabId === tabId);
    check(!s.picker && bot?.status === 'connected', `${name}: connected after picking (status=${bot?.status})`);
    check(!!s.siteConfigs['http://localhost:8765'], `${name}: site setup saved`);
    const leftover = await page.locator('[data-switchboard]').count();
    check(leftover === 0, `${name}: picker overlay removed`);
    return bot.id;
  }

  const bId = await setup(bright, bTab, 'Brightline', true);
  // Northstar is on the same origin (localhost), so its saved setup gets reused automatically.
  await sleep(2500);
  const r2 = await cmd('bot:connect', { tabId: nTab, name: 'Northstar' });
  check(r2.ok && r2.mode === 'attached', `Northstar: reused saved site setup (${JSON.stringify(r2)})`);
  const nId = r2.botId;

  await panel.bringToFront();
  // --- send through the panel UI ---
  async function uiSend(botId, text) {
    await panel.selectOption('#to', botId);
    await panel.fill('#composerText', text);
    await panel.click('#sendBtn');
  }
  await uiSend(bId, "Hi, I'm thinking about switching carriers. What am I paying now?");
  await uiSend(nId, "What's your best unlimited plan price if I switch?");
  await sleep(6000);

  let s = await getState();
  const bReply = s.messages.filter((m) => m.botId === bId && m.from === 'bot');
  const nReply = s.messages.filter((m) => m.botId === nId && m.from === 'bot');
  log('messages so far:\n' + s.messages.map((m) => `  [${m.from} ${m.botName}] ${m.text}`).join('\n'));
  check(bReply.some((m) => m.text.includes('thinking of leaving')), 'Brightline reply captured');
  check(nReply.some((m) => m.text.includes('$60/month')), 'Northstar reply captured');
  const echoed = s.messages.some((m) => m.from === 'bot' && /thinking about switching carriers|best unlimited plan price/.test(m.text));
  check(!echoed, 'your own messages are not echoed back as bot replies');
  check(!s.messages.some((m) => /typing/i.test(m.text)), 'typing indicators filtered out');

  // the message really reached the page
  const pageUserMsgs = await bright.locator('.msg.user').allTextContents();
  check(pageUserMsgs.length === 1 && pageUserMsgs[0].includes('switching carriers'), 'message typed and sent on the Brightline page');

  // --- forward Northstar's offer to Brightline with a template draft ---
  const nMsg = nReply.find((m) => m.text.includes('$60'));
  const fwd = panel.locator(`.msg[data-id="${nMsg.id}"] button:has-text("Forward")`);
  await fwd.click();
  check((await panel.inputValue('#to')) === bId, 'Forward… pre-selects the other bot');
  await panel.fill('#goal', 'can you beat this?');
  await panel.click('#draftBtn');
  await sleep(300);
  const draft = await panel.inputValue('#composerText');
  log('draft:', draft);
  check(draft.includes('$60/month') && draft.includes('Northstar'), 'draft quotes the selected Northstar message');
  await panel.screenshot({ path: `${OUT}/panel-draft.png` });
  await panel.click('#sendBtn');
  await sleep(5000);
  s = await getState();
  const last = s.messages.filter((m) => m.botId === bId && m.from === 'bot').pop();
  log('Brightline answered:', last?.text);
  check(/\$62\/month/.test(last?.text || '') && /loyalty/.test(last?.text || ''), 'Brightline responds to the forwarded offer');

  // --- reload the Brightline tab: should reconnect by itself ---
  await bright.reload();
  await sleep(3500);
  s = await getState();
  check(s.bots[bId]?.status === 'connected', `Brightline reconnects after reload (status=${s.bots[bId]?.status})`);
  await panel.bringToFront();
  await uiSend(bId, 'Is that $62 if I add nothing else?');
  await sleep(5000);
  s = await getState();
  const afterReload = s.messages.filter((m) => m.botId === bId && m.from === 'bot').pop();
  check(afterReload && afterReload.id !== last.id && /62/.test(afterReload.text), 'reply captured after reload: ' + afterReload?.text);

  await panel.bringToFront();
  check(await panel.isHidden('#settings'), 'settings panel hidden by default');
  check(await panel.isHidden('#pickerBanner'), 'setup banner hidden when not setting up');
  await sleep(300);
  await panel.screenshot({ path: `${OUT}/panel-convo.png` });
  // --- fill-only mode: fills but does not press send ---
  await panel.evaluate(() => chrome.storage.local.set({ settings: { fillOnly: true } }));
  await sleep(200);
  const beforeCount = await north.locator('.msg.user').count();
  await uiSend(nId, 'Can I keep my number?');
  await sleep(800);
  const afterCount = await north.locator('.msg.user').count();
  const boxVal = await north.inputValue('#input');
  check(afterCount === beforeCount && boxVal === 'Can I keep my number?', 'fill-only mode fills the box without sending');
  await north.click('#send'); // user presses Send on the site
  await sleep(4500);
  s = await getState();
  check(s.messages.some((m) => m.botId === nId && m.from === 'bot' && /keep your number/.test(m.text)), 'reply captured after the user sends on the site');
  await panel.evaluate(() => chrome.storage.local.set({ settings: { fillOnly: false } }));

  // --- closing a tab marks it closed ---
  await north.close();
  await sleep(500);
  s = await getState();
  check(s.bots[nId]?.status === 'closed', 'closing a tab marks that bot as closed');

  await panel.bringToFront();
  await sleep(300);
  await panel.screenshot({ path: `${OUT}/panel-final.png`, fullPage: false });
  check(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
} catch (e) {
  failures++;
  console.error('[e2e] ERROR', e);
} finally {
  await ctx.close();
  server.kill();
  log(failures ? `${failures} FAILURE(S)` : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
}
