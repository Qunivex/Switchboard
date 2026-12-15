// Switchboard background service worker.
// It is the single source of truth: connected bots, the shared message timeline,
// the element picker's progress, unread counts and saved per-site setups all live in
// chrome.storage.local under the "state" key, and only this file writes them.
// The side panel only reads "state" and sends commands here.

importScripts('vendors.js');

const COLORS = ['#7F77DD', '#1D9E75', '#D85A30', '#D4537E', '#378ADD', '#BA7517'];
const MAX_MESSAGES = 500;
const CONNECTOR_FILES = ['vendors.js', 'connector.js'];

// AI drafting is off until you turn it on. Reply alerts are on.
const DEFAULT_SETTINGS = { apiKey: '', model: 'claude-haiku-5-5', fillOnly: false, aiDrafting: false, alerts: true };

chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ---------- state helpers (serialized so concurrent updates never clobber each other) ----------

function withDefaults(s) {
  s = s || {};
  return {
    bots: s.bots || {},
    messages: s.messages || [],
    picker: s.picker || null,
    siteConfigs: s.siteConfigs || {},
    unread: s.unread || {},
  };
}

async function read() {
  const { state } = await chrome.storage.local.get('state');
  return withDefaults(state);
}

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

let queue = Promise.resolve();
function update(fn) {
  const run = queue.then(async () => {
    const s = await read();
    const result = await fn(s);
    await chrome.storage.local.set({ state: s });
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

// One connection attempt per tab at a time, so two frames never both end up attached.
const tabLocks = new Map();
function lockTab(tabId, fn) {
  const run = (tabLocks.get(tabId) || Promise.resolve()).then(fn, fn);
  tabLocks.set(tabId, run.catch(() => {}));
  return run;
}

const newId = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function pushMessage(s, m) {
  s.messages.push({ id: newId('m'), ts: Date.now(), ...m });
  if (s.messages.length > MAX_MESSAGES) s.messages.splice(0, s.messages.length - MAX_MESSAGES);
}

function defaultName(tab) {
  try {
    const u = new URL(tab.url);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') {
      return (tab.title || 'Local bot').split(/[|\-–—]/)[0].trim().slice(0, 24) || 'Local bot';
    }
    const parts = u.hostname.replace(/^www\./, '').split('.');
    const core = parts.length > 1 ? parts[parts.length - 2] : parts[0];
    return core.charAt(0).toUpperCase() + core.slice(1);
  } catch {
    return 'Bot';
  }
}

async function setBotStatus(botId, status, detail = '') {
  await update((s) => {
    const b = s.bots[botId];
    if (b) { b.status = status; b.detail = detail; }
  });
}

// ---------- running the connector in a tab's frames ----------

async function inject(tabId, frameIds) {
  // The chat may live in a frame. Frames on sites you haven't allowed are skipped.
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  await chrome.scripting.executeScript({ target, files: CONNECTOR_FILES });
}

async function runInFrames(tabId, func, args, frameIds) {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  try {
    return await chrome.scripting.executeScript({ target, func, args });
  } catch (e) {
    return [];
  }
}

const detachEverywhere = (tabId, botId) => runInFrames(tabId, (id) => window.__switchboard?.detach?.(id), [botId]);

// ---------- finding and attaching to the chat ----------
// Order: the setup you saved for this site, then the automatic finder (known chat vendors
// first, then any page that looks like a chat). Returns { via, vendor } or null.

function ensureAttached(tabId, botId) {
  return lockTab(tabId, async () => {
    const s = await read();
    const b = s.bots[botId];
    if (!b || b.tabId !== tabId || ['closed', 'paused'].includes(b.status)) return null;
    if (s.picker?.botId === botId) return null; // you're pointing at the chat yourself

    if ((b.status === 'connected' || b.status === 'ended') && b.frameId != null) {
      const r = await runInFrames(tabId, (id) => window.__switchboard?.attachedTo?.() === id, [botId], [b.frameId]);
      if (r[0]?.result === true) return { via: b.via, vendor: b.vendor, already: true };
    }
    await detachEverywhere(tabId, botId);

    let hit = null, via = null, vendor = null;
    const cfg = s.siteConfigs[b.origin];
    if (cfg) {
      const res = await runInFrames(tabId, (id, cfg) => !!window.__switchboard?.attachFromConfig(id, cfg), [botId, cfg]);
      const ok = res.filter((r) => r.result === true);
      if (ok.length) {
        hit = ok[0].frameId;
        via = 'saved';
        if (ok.length > 1) await runInFrames(tabId, (id) => window.__switchboard?.detach?.(id), [botId], ok.slice(1).map((r) => r.frameId));
        const v = await runInFrames(tabId, () => window.__switchboard?.vendorOnPage?.() || null, [], [hit]);
        vendor = v[0]?.result || null;
      }
    }
    if (hit == null && !b.manual) {
      const found = (await runInFrames(tabId, () => window.__switchboard?.detect?.() || null, []))
        .filter((r) => r.result)
        .sort((x, y) => y.result.score - x.result.score);
      for (const f of found) {
        const res = await runInFrames(tabId, (id) => window.__switchboard?.attachDetected?.(id) || null, [botId], [f.frameId]);
        if (res[0]?.result) {
          hit = f.frameId;
          via = 'auto';
          vendor = res[0].result.vendorName || null;
          break;
        }
      }
    }
    if (hit == null) return null;

    await update((st) => {
      const x = st.bots[botId];
      if (!x) return;
      Object.assign(x, { frameId: hit, status: 'connected', detail: '', via, vendor: vendor || x.vendor || null, frameOrigin: null });
    });
    return { via, vendor };
  });
}

// A visible frame from a site Switchboard may not read yet, which probably holds the chat.
async function findBlockedFrame(tabId) {
  const res = await runInFrames(tabId, () => window.__switchboard?.listChildFrames?.() || [], []);
  const seen = new Set();
  const candidates = [];
  for (const f of res.flatMap((r) => r.result || [])) {
    if (seen.has(f.origin)) continue;
    seen.add(f.origin);
    let granted = false;
    try { granted = await chrome.permissions.contains({ origins: [f.origin + '/*'] }); } catch {}
    if (granted) continue;
    let vendor = null;
    try { vendor = switchboardVendorForHost(new URL(f.origin).hostname); } catch {}
    if (!vendor && !f.hint && f.area < 200 * 300) continue; // small frames: ads, buttons, trackers
    candidates.push({ origin: f.origin, vendor: vendor?.name || null, score: (vendor ? 100 : 0) + (f.hint ? 10 : 0) + Math.min(f.area / 100000, 5) });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] || null;
}

async function startSeeking(tabId, botId) {
  const s = await read();
  const b = s.bots[botId];
  if (!b) return;
  const opts = { cfg: s.siteConfigs[b.origin] || null, auto: !b.manual };
  await runInFrames(tabId, (id, opts) => window.__switchboard?.seek?.(id, opts), [botId, opts]);
}

// Nothing found yet: explain what to do, and keep watching the page for the chat.
async function noChatYet(tabId, botId, waitingDetail = '') {
  const blocked = await findBlockedFrame(tabId);
  await update((s) => {
    const b = s.bots[botId];
    if (!b) return;
    if (blocked) Object.assign(b, { status: 'needs-frame', detail: '', frameOrigin: blocked.origin, vendor: blocked.vendor || b.vendor || null });
    else Object.assign(b, { status: 'waiting', detail: waitingDetail, frameOrigin: null });
  });
  await startSeeking(tabId, botId);
  return blocked;
}

// ---------- connecting a tab ----------

async function connectTab(tabId, name, repick) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || !/^https?:/.test(tab.url)) throw new Error('Only regular web pages (http/https) can be connected.');
  const origin = new URL(tab.url).origin;

  let stalePicker = null;
  const bot = await update((s) => {
    let b = Object.values(s.bots).find((x) => x.tabId === tabId && x.status !== 'closed');
    if (!b) {
      const used = Object.values(s.bots).map((x) => x.color);
      const color = COLORS.find((c) => !used.includes(c)) || COLORS[Object.keys(s.bots).length % COLORS.length];
      b = { id: newId('b'), name: name || defaultName(tab), color, tabId, origin, frameId: null, manual: false };
      s.bots[b.id] = b;
    } else {
      if (name) b.name = name;
      if (b.origin !== origin) b.manual = false;
      b.origin = origin;
    }
    Object.assign(b, { status: 'connecting', detail: '', frameOrigin: null });
    if (s.picker) { // only one setup at a time
      stalePicker = s.picker;
      const other = s.bots[s.picker.botId];
      if (other && other.id !== b.id) { other.status = 'needs-setup'; other.detail = 'Setup was cancelled.'; }
      s.picker = null;
    }
    return { ...b };
  });
  if (stalePicker) await runInFrames(stalePicker.tabId, () => window.__switchboard?.setPicker(null), []);

  try {
    await inject(tabId);
  } catch (e) {
    await setBotStatus(bot.id, 'needs-setup', 'Could not run on this page: ' + e.message);
    throw new Error('Switchboard could not run on this page. Did you allow access to the site?');
  }

  if (repick) {
    await detachEverywhere(tabId, bot.id);
    await startPicker(tabId, bot.id);
    return { botId: bot.id, mode: 'picking' };
  }

  const r = await ensureAttached(tabId, bot.id);
  if (r) return { botId: bot.id, mode: r.via === 'saved' ? 'attached' : 'auto', vendor: r.vendor };

  const blocked = await noChatYet(tabId, bot.id);
  return blocked
    ? { botId: bot.id, mode: 'needs-frame', frameOrigin: blocked.origin, vendor: blocked.vendor }
    : { botId: bot.id, mode: 'waiting' };
}

async function disconnect(botId) {
  const s = await read();
  const b = s.bots[botId];
  if (b && b.status !== 'closed') await detachEverywhere(b.tabId, botId);
  const picker = s.picker?.botId === botId ? s.picker : null;
  await update((s) => {
    delete s.bots[botId];
    delete s.unread[botId];
    if (s.picker?.botId === botId) s.picker = null;
  });
  if (picker) await runInFrames(picker.tabId, () => window.__switchboard?.setPicker(null), []);
  await refreshBadge();
}

// ---------- element picker (3 steps: conversation area, message box, send button) ----------

async function broadcastPicker(tabId) {
  const s = await read();
  await runInFrames(tabId, (p) => window.__switchboard?.setPicker(p), [s.picker]);
}

async function startPicker(tabId, botId) {
  await update((s) => {
    s.picker = { botId, tabId, step: 1, owner: null, frameId: null, blockedFrame: null };
    const b = s.bots[botId];
    if (b) { b.status = 'picking'; b.detail = ''; }
  });
  await broadcastPicker(tabId);
}

async function onPick(msg, sender) {
  const p = (await read()).picker;
  if (!p || p.botId !== msg.botId || p.step !== msg.step || p.tabId !== sender.tab?.id) return { accepted: false };
  if (p.owner && p.owner !== msg.token) return { accepted: false };
  const next = await update((s) => {
    s.picker.owner = msg.token;
    s.picker.frameId = sender.frameId;
    s.picker.step = msg.step + 1;
    s.picker.blockedFrame = null;
    return { ...s.picker };
  });
  if (next.step > 3) {
    finishPicker(false); // don't block the click handler on it
  } else {
    await broadcastPicker(next.tabId);
  }
  return { accepted: true };
}

async function finishPicker(skipSend) {
  const p = (await read()).picker;
  if (!p) return {};
  if (skipSend && p.step < 3) throw new Error('Pick the conversation area and the message box first.');
  await update((s) => { s.picker = null; });

  const results = await runInFrames(
    p.tabId,
    (botId, token) => window.__switchboard?.finishPicking(botId, token) || null,
    [p.botId, p.owner],
    [p.frameId]
  );
  await runInFrames(p.tabId, () => window.__switchboard?.setPicker(null), []);

  const res = results[0]?.result;
  if (!res) {
    await setBotStatus(p.botId, 'needs-setup', 'Setup did not finish. Try Set up again.');
    return {};
  }
  const { vendorName, ...cfg } = res;
  await update((s) => {
    const b = s.bots[p.botId];
    if (!b) return;
    s.siteConfigs[b.origin] = cfg;
    Object.assign(b, {
      frameId: p.frameId, status: 'connected', via: 'picked', manual: true, vendor: vendorName || b.vendor || null, frameOrigin: null,
      detail: cfg.inShadow ? 'Connected. This site uses a special page structure, so you may need to set it up again after reloading.' : '',
    });
  });
  return {};
}

async function cancelPicker() {
  const p = (await read()).picker;
  if (!p) return {};
  await update((s) => { s.picker = null; });
  await runInFrames(p.tabId, () => window.__switchboard?.setPicker(null), []);
  // Fall back to whatever worked before (a saved setup, or finding the chat automatically).
  const r = await ensureAttached(p.tabId, p.botId);
  if (!r) await setBotStatus(p.botId, 'needs-setup', 'Setup was cancelled.');
  return {};
}

// After you allow a frame's site during setup, let that frame join in.
async function refreshPicker() {
  const p = (await read()).picker;
  if (!p) return {};
  await update((s) => { if (s.picker) s.picker.blockedFrame = null; });
  try { await inject(p.tabId); } catch {}
  await broadcastPicker(p.tabId);
  return {};
}

// ---------- messages ----------

async function onBotMessage(msg, sender) {
  const bot = await update((s) => {
    const b = s.bots[msg.botId];
    if (!b || b.tabId !== sender.tab?.id) return null; // only accept text from the tab we connected
    if (b.frameId != null && sender.frameId !== b.frameId) return null; // ...and from the frame holding the chat
    const text = String(msg.text || '').slice(0, 8000);
    if (!text.trim()) return null;
    pushMessage(s, { botId: b.id, botName: b.name, color: b.color, from: 'bot', text });
    if (b.status === 'ended' || b.status === 'waiting') { b.status = 'connected'; b.detail = ''; }
    return { ...b, text };
  });
  if (bot) await alertUser(bot, bot.text, 'reply');
  return {};
}

async function onChatEnded(msg, sender) {
  const bot = await update((s) => {
    const b = s.bots[msg.botId];
    if (!b || b.tabId !== sender.tab?.id) return null;
    if (b.frameId != null && sender.frameId !== b.frameId) return null;
    const text = String(msg.text || 'The chat ended.').slice(0, 300);
    const last = [...s.messages].reverse().find((m) => m.botId === b.id);
    if (b.status === 'ended' && last?.from === 'system' && last.text === text) return null; // same notice again
    b.status = 'ended';
    b.detail = '';
    pushMessage(s, { botId: b.id, botName: b.name, color: b.color, from: 'system', text });
    return { ...b, text };
  });
  if (bot) await alertUser(bot, bot.text, 'ended');
  return {};
}

async function sendToBot(botId, text) {
  text = String(text || '').trim();
  if (!text) throw new Error('Type a message first.');
  let b = (await read()).bots[botId];
  if (!b) throw new Error('Pick who the message is for.');
  if (b.status === 'waiting') throw new Error(`${b.name} isn't connected yet. Open the chat window on that site first.`);
  if (b.status !== 'connected' && b.status !== 'ended') throw new Error(`${b.name} isn't connected right now.`);
  const settings = await getSettings();

  const attempt = async (b) => {
    const results = await runInFrames(
      b.tabId,
      (botId, text, fillOnly) =>
        window.__switchboard
          ? window.__switchboard.send(botId, text, fillOnly)
          : { ok: false, error: 'Switchboard is not running in that tab. Use Set up again.', lost: true },
      [botId, text, !!settings.fillOnly],
      [b.frameId ?? 0]
    );
    return results[0]?.result || { ok: false, error: `Could not reach ${b.name}'s tab.`, lost: true };
  };

  let r = await attempt(b);
  if (!r.ok && (r.lost || /^Not connected/.test(r.error || ''))) {
    // The page or its chat frame was rebuilt since we connected: find the chat again, then retry once.
    if (await ensureAttached(b.tabId, botId)) {
      b = (await read()).bots[botId];
      r = await attempt(b);
    }
  }
  if (!r.ok) throw new Error(r.error || `Could not reach ${b.name}'s tab.`);

  await update((s) => {
    pushMessage(s, { botId, botName: b.name, color: b.color, from: 'you', text, filledOnly: !!settings.fillOnly });
  });
  return { filledOnly: !!settings.fillOnly };
}

// ---------- reply alerts ----------
// When a bot replies and you aren't looking at Switchboard (or at that bot's own tab),
// the toolbar icon shows an unread count and a small notification says who replied.

async function userIsWatching(bot) {
  let win;
  try { win = await chrome.windows.getLastFocused(); } catch { return false; }
  if (!win?.focused) return false; // you're in another app
  try {
    const panels = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] });
    if (panels.some((c) => c.windowId === win.id)) return true;
  } catch {}
  try {
    const [active] = await chrome.tabs.query({ active: true, windowId: win.id });
    if (active?.id === bot.tabId) return true; // you're looking at that chat itself
  } catch {}
  return false;
}

async function refreshBadge() {
  const s = await read();
  const n = Object.values(s.unread).reduce((a, b) => a + b, 0);
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#534AB7' });
    await chrome.action.setBadgeText({ text: n ? (n > 99 ? '99+' : String(n)) : '' });
  } catch {}
}

async function alertUser(bot, text, kind) {
  const settings = await getSettings();
  if (!settings.alerts) return;
  if (await userIsWatching(bot)) return;
  await update((s) => { s.unread[bot.id] = (s.unread[bot.id] || 0) + 1; });
  await refreshBadge();

  let windowId = -1;
  try { windowId = (await chrome.tabs.get(bot.tabId)).windowId; } catch {}
  const id = `reply:${bot.id}:${windowId}`;
  let preview = String(text).replace(/\s+/g, ' ').trim();
  if (preview.length > 140) preview = preview.slice(0, 137) + '…';
  try {
    const all = await chrome.notifications.getAll();
    for (const old of Object.keys(all)) if (old.startsWith(`reply:${bot.id}:`) && old !== id) chrome.notifications.clear(old);
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: kind === 'ended' ? `${bot.name}'s chat ended` : `${bot.name} replied`,
      message: preview,
      priority: 0,
    });
  } catch {}
}

async function clearUnread() {
  await update((s) => { s.unread = {}; });
  await refreshBadge();
  try {
    const all = await chrome.notifications.getAll();
    for (const id of Object.keys(all)) if (id.startsWith('reply:')) chrome.notifications.clear(id);
  } catch {}
  return {};
}

chrome.notifications?.onClicked.addListener((id) => {
  if (!id.startsWith('reply:')) return;
  const windowId = Number(id.split(':')[2]);
  if (windowId >= 0) {
    // Open Switchboard right away, while the click still counts as yours.
    chrome.sidePanel?.open({ windowId }).catch(() => {});
    chrome.windows.update(windowId, { focused: true }).catch(() => {});
  }
  chrome.notifications.clear(id);
});

// ---------- tab lifecycle: closed tabs, reloads, navigation, late-loading chat frames ----------

chrome.tabs.onRemoved.addListener((tabId) => {
  update((s) => {
    for (const b of Object.values(s.bots)) {
      if (b.tabId === tabId) { b.status = 'closed'; b.detail = 'The tab was closed.'; }
    }
    if (s.picker?.tabId === tabId) s.picker = null;
  });
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status !== 'complete') return;
  const s = await read();
  const b = Object.values(s.bots).find((x) => x.tabId === tabId && x.status !== 'closed');
  if (!b) return;

  let origin = '';
  try { origin = new URL(tab.url).origin; } catch {}
  if (origin !== b.origin) {
    await setBotStatus(b.id, 'paused', 'This tab went to a different site. Come back to reconnect.');
    return;
  }
  try { await inject(tabId); } catch { return; }

  if (s.picker?.tabId === tabId) {
    // Page reloaded in the middle of setup: start the steps over.
    await update((st) => { if (st.picker) { st.picker.step = 1; st.picker.owner = null; st.picker.frameId = null; } });
    await broadcastPicker(tabId);
    return;
  }
  if (b.status === 'paused') await setBotStatus(b.id, 'connecting', '');
  if (!(await ensureAttached(tabId, b.id))) {
    await noChatYet(tabId, b.id, 'Waiting for the chat to appear. If it doesn\'t, open the chat window on the site.');
  }
});

// Chat widgets usually load in a frame after the page itself, and some frames reload on their own.
chrome.webNavigation?.onCompleted.addListener(async ({ tabId, frameId }) => {
  if (frameId === 0) return; // the page itself is handled by tabs.onUpdated
  const s = await read();
  const b = Object.values(s.bots).find((x) => x.tabId === tabId && !['closed', 'paused'].includes(x.status));
  if (!b) return;
  const pickerHere = s.picker?.tabId === tabId;
  if (!pickerHere && (b.status === 'connected' || b.status === 'ended') && b.frameId !== frameId) return; // already attached elsewhere

  let injected = true;
  try { await inject(tabId, [frameId]); } catch { injected = false; } // a site you haven't allowed
  if (pickerHere) { if (injected) await broadcastPicker(tabId); return; }
  if (!injected) {
    if (b.status === 'waiting') await noChatYet(tabId, b.id);
    return;
  }
  if (!(await ensureAttached(tabId, b.id))) {
    if (b.status === 'connected') await setBotStatus(b.id, 'waiting', 'The chat reloaded. Waiting for it to come back.');
    await startSeeking(tabId, b.id);
  }
});

// After an update or a browser restart, reconnect tabs that are still open.
async function reviveBots() {
  const s = await read();
  if (s.picker) await update((st) => { st.picker = null; });
  for (const b of Object.values(s.bots)) {
    if (b.status === 'closed' || b.status === 'paused') continue;
    let tab = null;
    try { tab = await chrome.tabs.get(b.tabId); } catch {}
    if (!tab) { await setBotStatus(b.id, 'closed', 'The tab was closed.'); continue; }
    let origin = '';
    try { origin = new URL(tab.url).origin; } catch {}
    if (origin !== b.origin) { await setBotStatus(b.id, 'paused', 'This tab went to a different site. Come back to reconnect.'); continue; }
    try { await inject(b.tabId); } catch { continue; }
    if (b.status === 'picking') await setBotStatus(b.id, 'connecting', '');
    if (!(await ensureAttached(b.tabId, b.id))) await noChatYet(b.tabId, b.id);
  }
  await refreshBadge();
}
chrome.runtime.onInstalled.addListener(() => { reviveBots(); });
chrome.runtime.onStartup.addListener(() => { reviveBots(); });

// ---------- message router ----------

async function fromBotFrame(msg, sender) {
  const b = (await read()).bots[msg.botId];
  return b && b.tabId === sender.tab?.id ? b : null;
}

async function handle(msg, sender) {
  switch (msg.type) {
    // from the side panel
    case 'bot:connect': return connectTab(msg.tabId, msg.name, !!msg.repick);
    case 'bot:disconnect': return disconnect(msg.botId);
    case 'bot:rename':
      return update((s) => { if (s.bots[msg.botId]) s.bots[msg.botId].name = String(msg.name).slice(0, 40); });
    case 'bot:send': return sendToBot(msg.botId, msg.text);
    case 'picker:cancel': return cancelPicker();
    case 'picker:skip': return finishPicker(true);
    case 'picker:refresh': return refreshPicker();
    case 'messages:clear': return update((s) => { s.messages = []; });
    case 'sites:forget':
      return update((s) => { s.siteConfigs = {}; for (const b of Object.values(s.bots)) b.manual = false; });
    case 'unread:clear': return clearUnread();
    // from connector.js running in a page
    case 'connector:pick': return onPick(msg, sender);
    case 'connector:message': return onBotMessage(msg, sender);
    case 'connector:ended': return onChatEnded(msg, sender);
    case 'connector:status': {
      const b = await fromBotFrame(msg, sender);
      if (b && (b.frameId == null || b.frameId === sender.frameId) && ['connected', 'waiting'].includes(msg.status)) {
        await setBotStatus(msg.botId, msg.status, msg.detail || '');
      }
      return {};
    }
    case 'connector:found': {
      const b = await fromBotFrame(msg, sender);
      if (b && !(await ensureAttached(b.tabId, b.id))) await startSeeking(b.tabId, b.id);
      return {};
    }
    case 'connector:newFrame': {
      const b = await fromBotFrame(msg, sender);
      if (!b || b.status === 'connected') return {};
      try { await inject(b.tabId); } catch {}
      if (!(await ensureAttached(b.tabId, b.id))) await noChatYet(b.tabId, b.id, b.detail);
      return {};
    }
    case 'connector:frameBlocked': {
      await update((s) => {
        if (s.picker && s.picker.tabId === sender.tab?.id && /^https?:\/\/[^/]+$/.test(msg.origin || '')) s.picker.blockedFrame = msg.origin;
      });
      return {};
    }
    default: return {};
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  handle(msg, sender).then(
    (r) => sendResponse({ ok: true, ...(r || {}) }),
    (e) => sendResponse({ ok: false, error: String(e?.message || e) })
  );
  return true;
});
