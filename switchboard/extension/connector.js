// Switchboard connector. Injected only into tabs you add, and into frames on sites you allowed.
// It does four things, and nothing else:
//   1. Finds the chat: recognizes common chat widgets on its own, or lets you point at the
//      message list, message box and send control.
//   2. Watches ONLY that chat's message list and reports new replies to Switchboard,
//      with names, timestamps, receipts and typing indicators stripped out.
//   3. Notices when a chat ends or times out, and when the chat window comes back.
//   4. When you press Send in Switchboard, types your message into the box and submits it.
// It never reads anything else on the page and never runs text from the page as code.

(() => {
  const VERSION = 2;
  const prior = window.__switchboard;
  if (prior && prior.version === VERSION && prior.alive?.()) return;
  try { prior?.detach?.(); prior?.setPicker?.(null); } catch {}

  const VENDORS = globalThis.SWITCHBOARD_VENDORS || [];
  const token = Math.random().toString(36).slice(2);
  const SETTLE_MS = 1800;       // wait for streamed replies to pause before forwarding their text
  const MAX_BUSY_MS = 20000;    // wait at most this long while the bot shows it is typing
  const SEEK_MS = 10 * 60000;   // keep looking for a chat that hasn't appeared yet for 10 minutes

  const STEP_HINT = {
    1: 'Point at the message list. The highlighted area is what Switchboard will watch.',
    2: 'Point inside the box where you type a message',
    3: 'Point at the control that sends your message',
  };

  const EDITABLE = 'textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]), [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]';
  const BUTTONS = 'button, [role="button"], input[type="submit"], input[type="button"]';

  // ---------- small utilities ----------

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };

  function safeSend(msg) {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      return Promise.resolve(null); // extension was reloaded; this copy is orphaned
    }
  }

  function resolve(sel) {
    if (!sel) return null;
    try { return document.querySelector(sel); } catch { return null; }
  }

  function cssPath(el) {
    if (!(el instanceof Element)) return null;
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      const id = node.id;
      if (id && /^[A-Za-z][\w-]*$/.test(id) && !/\d{4,}/.test(id) && document.querySelectorAll('#' + CSS.escape(id)).length === 1) {
        parts.unshift('#' + CSS.escape(id));
        break;
      }
      let part = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ');
  }

  // Parent that also steps out of shadow DOM (some chat widgets live inside one).
  const parentOf = (el) => el.parentElement || (el.parentNode instanceof ShadowRoot ? el.parentNode.host : null);

  function containsDeep(outer, inner) {
    for (let n = inner; n; n = parentOf(n)) if (n === outer) return true;
    return false;
  }

  // Every element under root, including inside open shadow roots. Capped, to stay cheap.
  function deepAll(root, sel, cap = 20000) {
    const out = [];
    const stack = [root];
    let seen = 0;
    while (stack.length && seen < cap) {
      const n = stack.pop();
      if (n.nodeType === 1) {
        seen++;
        if (!sel || n.matches(sel)) out.push(n);
        if (n.shadowRoot) stack.push(n.shadowRoot);
      }
      const kids = n.children || [];
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
    return out;
  }

  function classOf(el) {
    const c = el.className;
    return typeof c === 'string' ? c : el.getAttribute?.('class') || '';
  }

  function visible(el, minW = 1, minH = 1) {
    if (!el?.isConnected) return false;
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width >= minW && r.height >= minH;
  }

  function isEditable(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) return /^(text|search|email|url|)$/.test(el.type);
    return el.getAttribute?.('role') === 'textbox';
  }

  const isOff = (el) => el.disabled || el.getAttribute('aria-disabled') === 'true' || el.readOnly || el.getAttribute('contenteditable') === 'false';
  const quickText = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();

  // ---------- reading only the text a person sees ----------
  // Skips hidden text, screen-reader-only labels ("Nova said:"), timestamps, avatars,
  // icons, buttons such as quick replies and thumbs up/down, and name/time labels.

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IMG', 'PICTURE', 'VIDEO', 'AUDIO', 'CANVAS',
    'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'TIME', 'IFRAME', 'FRAME', 'OBJECT', 'HEAD']);
  const BLOCK = /^(block|flex|grid|list-item|table|table-row|table-caption|flow-root|inline-flex|inline-grid)$/;
  const LABEL_CLASS = /author|sender|byline|timestamp|time-?stamp|avatar|(^|[\s_-])(name|display-?name|agent-?name|bot-?name|user-?name|time|date|meta|receipt|read-?receipt)([\s_-]|$)/i;

  function skipElement(el, cs) {
    if (SKIP_TAGS.has(el.tagName) || el.hasAttribute('data-switchboard') || el.hasAttribute('datetime')) return true;
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return true;
    if (cs.position === 'absolute' || cs.position === 'fixed') {
      // "visually hidden" text that only screen readers announce
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2 || cs.clip.startsWith('rect(0') || cs.clipPath === 'inset(50%)') return true;
    }
    const ariaHidden = el.getAttribute('aria-hidden') === 'true';
    const isButton = el.tagName === 'BUTTON' || el.getAttribute('role') === 'button';
    const labelish = LABEL_CLASS.test(classOf(el) + ' ' + (el.getAttribute('data-testid') || ''));
    if (!ariaHidden && !isButton && !labelish) return false;
    const len = quickText(el).length;
    return (ariaHidden && len <= 3) || // avatar initials, icons
      (isButton && len <= 40) ||       // quick replies, thumbs up/down, "Copy"
      (labelish && len <= 40);         // "Nova", "2:31 PM", "Read"
  }

  function readVisibleText(root) {
    const out = [];
    const walk = (node, pre) => {
      if (node.nodeType === 3) {
        out.push(pre ? node.data : node.data.replace(/\s+/g, ' '));
        return;
      }
      if (node.nodeType === 11) { for (const k of node.childNodes) walk(k, pre); return; }
      if (node.nodeType !== 1) return;
      const el = node;
      if (el.tagName === 'BR') { out.push('\n'); return; }
      const cs = getComputedStyle(el);
      if (el !== root && skipElement(el, cs)) return;
      const block = BLOCK.test(cs.display);
      const isPre = /^pre/.test(cs.whiteSpace) || cs.whiteSpace === 'break-spaces';
      if (block) out.push('\n');
      let kids = el.shadowRoot ? el.shadowRoot.childNodes : el.childNodes;
      if (el.tagName === 'SLOT') {
        const assigned = el.assignedNodes({ flatten: true });
        if (assigned.length) kids = assigned;
      }
      for (const k of kids) walk(k, isPre);
      if (block) out.push('\n');
    };
    walk(root, false);
    return out.join('').split('\n').map((l) => l.replace(/[ \t ]+/g, ' ').trim()).filter(Boolean).join('\n');
  }

  const lines = (t) => t.split('\n').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean);

  // What text appeared since last time? Prefer a character-level append diff so
  // a widget that edits/rebuilds its last message doesn't hide the new reply.
  function diffText(prev, cur) {
    if (!prev) return cur;
    if (cur.startsWith(prev)) return cur.slice(prev.length);

    let prefix = 0;
    const maxPrefix = Math.min(prev.length, cur.length);
    while (prefix < maxPrefix && prev[prefix] === cur[prefix]) prefix++;
    if (prefix >= Math.min(prev.length, 32) && prefix / prev.length >= 0.55) {
      // Resume at a line start, so a reply that replaced a typing indicator isn't cut mid-word.
      const nl = cur.lastIndexOf('\n', prefix);
      return cur.slice(nl >= 0 && prefix - nl < 80 ? nl + 1 : prefix);
    }

    const tail = prev.slice(-200);
    if (tail) {
      const i = cur.lastIndexOf(tail);
      if (i >= 0) return cur.slice(i + tail.length);
    }
    const seen = new Set(lines(prev));
    const curLines = lines(cur);
    const out = [];
    for (let i = curLines.length - 1; i >= 0; i--) {
      if (seen.has(curLines[i])) break;
      out.unshift(curLines[i]);
    }
    return out.join('\n');
  }

  // ---------- telling replies apart from labels, timestamps and status lines ----------

  const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
  const DAY = '(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\\.?';
  const CLOCK = '\\d{1,2}[:.]\\d{2}(:\\d{2})?\\s?([ap]\\.?\\s?m\\.?)?';
  const AGO = '(\\d+|a|an|one|a few)\\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|weeks?)(\\s+ago)?';
  const TIME_NOISE = [
    new RegExp(`^${CLOCK}$`, 'i'),
    new RegExp(`^((today|yesterday|${DAY}),?\\s*)?(at\\s*)?${CLOCK}$`, 'i'),
    new RegExp(`^(${DAY},?\\s*)?${MONTH}\\s+\\d{1,2}(st|nd|rd|th)?(,?\\s*\\d{4})?(,?\\s*(at\\s*)?${CLOCK})?$`, 'i'),
    new RegExp(`^\\d{1,2}\\s+${MONTH}(\\s+\\d{4})?(,?\\s*${CLOCK})?$`, 'i'),
    new RegExp(`^\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}(,?\\s*${CLOCK})?$`, 'i'),
    new RegExp(`^\\d{4}-\\d{2}-\\d{2}([T ]${CLOCK})?$`, 'i'),
    new RegExp(`^${AGO}$`, 'i'),
    new RegExp(`^(sent|delivered|read|seen|received|edited)\\s*(at\\s*)?(${CLOCK}|${AGO}|just now)$`, 'i'),
    /^(today|yesterday|just now|now|a moment ago|moments ago)$/i,
  ];
  const NOISE = [
    ...TIME_NOISE,
    /^(sent|sending|delivered|read|seen|failed|edited|retry|you|me|bot|chatbot|ai|ai assistant|virtual assistant|assistant|automated|automated message|agent|live agent|support|support team|system|new|new messages?|unread messages?|message|online|offline|away)$/i,
    /^(powered by|we('re| are) powered by|chat by|built with)\s.{1,40}$/i,
    /^(was this (answer |response |reply |message )?helpful\??|helpful\??|rate this (answer|response|reply)\??)$/i,
    /^.{1,40}\s(said|says|wrote|replied|sent)\s*:?$/i,
    /^(message|reply|response) (from|by)\s.{1,40}$/i,
    /^(\.{2,}|…|•••|···|\* \* \*)$/,
  ];
  const TYPING_RES = [
    /^.{0,40}\b(is|are)\s+(typing|thinking|writing|composing|generating|looking (that|this|it) up)\b[^.?!]{0,20}(\.{2,}|…)?$/i, // "Nova is typing…"
    /^(typing|thinking|loading|generating( a)?( response| reply| answer)?)\s*(\.{2,}|…)?$/i,                                  // "Thinking…"
    /^.{0,30}\btyping\s*(\.{2,}|…)$/i,                                                                                         // "Agent typing..."
  ];
  const TYPING = { test: (l) => TYPING_RES.some((r) => r.test(l)) };

  const ENDED = [
    /\b(chat|conversation|session)\b.{0,25}\b(has |is |was )?(been )?(ended|closed|expired|timed out|terminated)\b/i,
    /\b(left|ended|closed) (the|this) (chat|conversation)\b/i,
    /\bdue to inactivity\b/i,
    /\b(you('ve| have)? been|you are|you're) disconnected\b/i,
    /^(start|begin) (a )?new (chat|conversation)$/i,
    /^(chat|conversation) (ended|closed|over)$/i,
  ];
  const isEndLine = (l) => l.length <= 90 && ENDED.some((r) => r.test(l));

  const SEPARATORS = /\s+[·•|—–-]\s+/;

  function isLabelPart(part) {
    part = part.trim();
    if (!part) return true;
    if (conn?.labels.has(part)) return true;
    return NOISE.some((r) => r.test(part)) || TYPING.test(part);
  }

  // Short lines that keep coming back on their own ("Nova", "Support bot") are labels.
  function learnLabels(full) {
    if (!conn) return;
    const counts = new Map();
    for (const l of lines(full)) {
      if (l.length > 32 || /[.?!,;:]$/.test(l) || l.split(' ').length > 4 || conn.sentLines.has(l)) continue;
      counts.set(l, (counts.get(l) || 0) + 1);
    }
    for (const [l, n] of counts) if (n >= 2) conn.labels.add(l);
  }

  const isTimePart = (p) => TIME_NOISE.some((r) => r.test(p.trim()));
  // A short name such as "Nova" or "Bri (Bot)". Excludes "We open at" and "Open 9:00 AM",
  // so a reply like "We open at 9:00" is kept.
  const ENDS_LIKE_SENTENCE = /\b(at|by|until|till|from|to|before|after|around|is|are|was|be|on|in|of|for|and|or|the|a|an|we|i|you|it)$/i;
  const nameLike = (p) => {
    p = p.trim();
    return p.length <= 32 && p.split(' ').length <= 4 && !/[.?!,;:]$/.test(p) && !/\d/.test(p) && !ENDS_LIKE_SENTENCE.test(p);
  };
  const NAME_THEN_CLOCK = new RegExp(`^(.{1,32}?)\\s+(${CLOCK})$`, 'i');

  function cleanLines(text) {
    const out = [];
    for (let l of lines(text)) {
      l = l.replace(/^[\s·•|—–-]+|[\s·•|—–-]+$/g, ''); // "· Delivered" left over once the time is removed
      if (!l) continue;
      const parts = l.split(SEPARATORS);
      if (parts.every(isLabelPart)) continue;
      // "Nova · 2:31 PM", "Bri (Bot) | Just now", "Nova 2:31 PM": a name next to a time is a label line
      if (parts.length > 1 && parts.some(isTimePart) && parts.every((p) => isLabelPart(p) || nameLike(p))) continue;
      const nc = l.match(NAME_THEN_CLOCK);
      if (nc && nameLike(nc[1])) continue;
      // "Nova: Hello" or "Nova said: Hello" where Nova is a known label
      const m = l.match(/^(.{1,32}?)(\s(said|says|wrote))?\s*:\s+(.+)$/i);
      if (m && (conn?.labels.has(m[1]) || /^(you|me|bot|chatbot|agent|assistant)$/i.test(m[1]))) l = m[4];
      out.push(l);
    }
    return out;
  }

  function findSeq(hay, needle) {
    if (!needle.length) return -1;
    outer: for (let i = 0; i <= hay.length - needle.length; i++) {
      for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
      return i;
    }
    return -1;
  }

  // ---------- finding the chat automatically ----------

  const INPUT_SEL = 'textarea, input[type="text"], input:not([type]), [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"]';
  const CHAT_HINT = /messag|chat|reply|respond|type (a|your|here)|type here|ask|write|question|talk|compose|conversation|how can (we|i) help/i;
  const NOT_CHAT_HINT = /search|filter|e-?mail|password|coupon|promo|zip|postal|phone|address|first.?name|last.?name|full.?name|user.?name|subscribe|newsletter|quantity|qty/i;
  const LIST_HINT = /messag|convers|transcript|thread|history|timeline|chat-?(log|body|history|content|area|window|list|feed|scroll)|(^|[\s_-])(log|feed)([\s_-]|$)/i;
  const SEND_HINT = /send|submit|enviar|envoyer|senden|invia|verstuur|skicka|\bpost\b|\breply\b/i;
  const NOT_SEND = /attach|emoji|upload|file|voice|mic|record|close|minimi|menu|option|more|expand|end (chat|conversation)|rate|feedback|gif|camera|photo|image|search/i;

  function hostMatches(host, s) { return host === s || host.endsWith('.' + s); }
  function vendorForHost(host) {
    host = String(host || '').toLowerCase();
    return VENDORS.find((v) => (v.frames || []).some((s) => hostMatches(host, s))) || null;
  }
  function vendorForElement(el) {
    return VENDORS.find((v) => (v.roots || []).some((r) => { try { return !!el.closest(r); } catch { return false; } })) || null;
  }
  // Is this whole frame a known vendor's chat window?
  function frameVendor() {
    const byHost = vendorForHost(location.hostname);
    if (byHost) return byHost;
    try { if (window.frameElement) return vendorForElement(window.frameElement); } catch {}
    return null;
  }
  // Known vendor widgets drawn straight into this page (not in a frame).
  function vendorRoots() {
    const out = [];
    for (const v of VENDORS) {
      for (const r of v.roots || []) {
        let el = null;
        try { el = document.querySelector(r); } catch {}
        if (el && el.tagName !== 'IFRAME' && visible(el, 40, 40)) { out.push({ vendor: v, root: el }); break; }
      }
    }
    return out;
  }
  // Any vendor marker on this page, for naming only.
  function vendorOnPage() {
    const fv = frameVendor();
    if (fv) return fv.name;
    for (const v of VENDORS) {
      if ((v.roots || []).some((r) => { try { return document.querySelector(r); } catch { return null; } })) return v.name;
      if ((v.scripts || []).some((s) => Array.from(document.scripts).some((sc) => sc.src.includes(s)))) return v.name;
    }
    return null;
  }

  function attrText(el) {
    let t = ['placeholder', 'aria-label', 'aria-placeholder', 'data-placeholder', 'title', 'name', 'id', 'data-testid']
      .map((a) => el.getAttribute(a) || '').join(' ') + ' ' + classOf(el);
    const by = el.getAttribute('aria-labelledby');
    if (by) for (const id of by.split(/\s+/)) t += ' ' + (document.getElementById(id)?.textContent || '');
    return t;
  }

  function scoreInput(el) {
    if (!visible(el, 40, 14)) return -1;
    if (el.closest('[role="search"]')) return -1;
    if (el instanceof HTMLInputElement && !/^(text|)$/.test(el.type)) return -1;
    if (el.parentElement?.isContentEditable) return -1; // part of a bigger editable area
    const t = attrText(el);
    let s = 0;
    if (el instanceof HTMLTextAreaElement || el.isContentEditable || el.getAttribute('role') === 'textbox') s += 2;
    if (CHAT_HINT.test(t)) s += 3;
    if (NOT_CHAT_HINT.test(t)) s -= 6;
    if (el.readOnly) s -= 5;
    return s;
  }

  function scoreContainer(el, input) {
    if (el === input || containsDeep(el, input) || containsDeep(input, el)) return -1;
    if (!visible(el, 60, 40)) return -1;
    const role = el.getAttribute('role');
    const live = el.getAttribute('aria-live');
    let s = 0;
    if (role === 'log') s += 6;
    if (live && live !== 'off') s += 4;
    if (role === 'feed') s += 3;
    if (role === 'list' || el.tagName === 'UL' || el.tagName === 'OL') s += 1;
    if (LIST_HINT.test(el.id + ' ' + classOf(el) + ' ' + (el.getAttribute('data-testid') || '') + ' ' + (el.getAttribute('aria-label') || ''))) s += 3;
    const oy = getComputedStyle(el).overflowY;
    if (oy === 'auto' || oy === 'scroll') s += 3;
    if (el.scrollHeight > el.clientHeight + 4) s += 1;
    if (quickText(el)) s += 1;
    const texty = Array.from(el.children).filter((c) => quickText(c).length >= 2).length;
    if (texty >= 2) s += 2;          // groups several messages
    else if (!el.children.length) s -= 2; // a single bubble, not the list
    if (el.querySelectorAll('input, textarea, select').length > 2) s -= 4; // a form, not a message list
    return s;
  }

  // Walk up from the message box; the message list is almost always in a sibling branch.
  function findContainer(input, scopeRoot) {
    let child = input;
    let best = null;
    let budget = 3000; // elements examined in total, so big pages stay fast
    for (let level = 0; level < 9 && budget > 0; level++) {
      const a = parentOf(child);
      if (!a || (scopeRoot && !containsDeep(scopeRoot, a) && a !== scopeRoot)) break;
      const branches = Array.from(a.shadowRoot ? a.shadowRoot.children : a.children).filter((c) => c !== child);
      for (const branch of branches) {
        const stack = [[branch, 0]];
        let n = 0;
        while (stack.length && n < 400 && budget > 0) {
          const [el, depth] = stack.pop();
          n++;
          budget--;
          const s = scoreContainer(el, input) - level * 0.5;
          if (s >= 4 && (!best || s > best.score)) best = { el, score: s };
          if (depth < 5) {
            const kids = el.shadowRoot ? el.shadowRoot.children : el.children;
            for (const k of kids) stack.push([k, depth + 1]);
          }
        }
      }
      if (best) return best;
      if (a === scopeRoot) break;
      child = a;
    }
    return null;
  }

  function findSend(input, container) {
    let a = input;
    for (let level = 0; level < 5; level++) {
      a = parentOf(a);
      if (!a) break;
      let best = null;
      for (const b of deepAll(a, BUTTONS, 3000)) {
        if (container && containsDeep(container, b)) continue;
        if (!visible(b, 8, 8)) continue;
        const t = attrText(b) + ' ' + quickText(b) + ' ' + (b.value || '');
        let s = 0;
        if (SEND_HINT.test(t)) s += 3;
        if (b.type === 'submit' && b.form && b.form === input.closest('form')) s += 2;
        if (NOT_SEND.test(t)) s -= 5;
        if (s >= 2 && (!best || s > best.s)) best = { b, s };
      }
      if (best) return best.b;
      if (container && containsDeep(a, container)) break; // reached the whole widget
    }
    return null;
  }

  function detectIn(root) {
    let best = null;
    for (const input of deepAll(root, INPUT_SEL, 20000)) {
      const si = scoreInput(input);
      if (si < 2) continue;
      const c = findContainer(input, root.nodeType === 1 ? root : null);
      if (!c) continue;
      const send = findSend(input, c.el);
      const score = si + c.score + (send ? 1 : 0);
      if (!best || score > best.score) best = { score, container: c.el, input, send };
    }
    return best;
  }

  function detect() {
    const fv = frameVendor();
    const scopes = fv
      ? [{ root: document, vendor: fv, bonus: 4 }]
      : [...vendorRoots().map((x) => ({ root: x.root, vendor: x.vendor, bonus: 3 })), { root: document, vendor: null, bonus: 0 }];
    let best = null;
    for (const sc of scopes) {
      const found = detectIn(sc.root);
      if (!found) continue;
      const score = found.score + sc.bonus;
      if (score >= (sc.vendor ? 6 : 9) && (!best || score > best.score)) best = { ...found, score, vendor: sc.vendor };
    }
    return best;
  }

  // ---------- connection ----------

  let conn = null;

  function attach(botId, mode, cfg, els, vendorName) {
    detach();
    conn = {
      botId, mode, cfg, vendorName: vendorName || vendorOnPage(),
      container: els.container, input: els.input, send: els.send || null,
      prev: '', labels: new Set(), sentLines: new Set(), echoes: [],
      timer: null, observer: null, lost: 0, busySince: 0, relocateTimer: null,
      attachedAt: Date.now(), warm: true, ended: false,
    };
    conn.prev = readVisibleText(conn.container);
    learnLabels(conn.prev);
    observe();
    return true;
  }

  function observe() {
    conn.observer?.disconnect();
    conn.observer = new MutationObserver(() => schedule(SETTLE_MS));
    conn.observer.observe(conn.container, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-busy', 'class', 'hidden', 'style'] });
  }

  function schedule(ms) {
    if (!conn) return;
    clearTimeout(conn.timer);
    conn.timer = setTimeout(flush, ms);
  }

  function detach(botId) {
    if (botId && conn && conn.botId !== botId) return;
    stopSeeking(botId);
    if (!conn) return;
    conn.observer?.disconnect();
    clearTimeout(conn.timer);
    clearTimeout(conn.relocateTimer);
    conn = null;
  }

  // Is the bot visibly still typing or streaming? Then a pause isn't the end of its reply.
  function looksBusy(cur) {
    if (conn.container.closest('[aria-busy="true"]') || conn.container.querySelector('[aria-busy="true"]')) return true;
    if (lines(cur).slice(-2).some((l) => TYPING.test(l))) return true;
    const dots = conn.container.querySelector('[class*="typing" i], [data-testid*="typing" i]');
    return !!(dots && visible(dots));
  }

  function relocate() {
    // The site replaced the chat (common in single-page apps, and when a chat restarts). Find it again.
    if (!conn) return;
    let els = null;
    if (conn.cfg) {
      const container = resolve(conn.cfg.container);
      if (container) els = { container, input: resolve(conn.cfg.input) || conn.input, send: resolve(conn.cfg.send) };
    }
    if (!els && conn.mode === 'auto') { // a chat you set up yourself is never swapped for a guess
      const d = detect();
      if (d) els = d;
    }
    if (els) {
      const wasLost = conn.lost >= 15;
      Object.assign(conn, { container: els.container, input: els.input, send: els.send || conn.send, lost: 0 });
      observe();
      if (wasLost) safeSend({ type: 'connector:status', botId: conn.botId, status: 'connected', detail: '' });
      flush();
      return;
    }
    conn.lost++;
    if (conn.lost === 15) {
      safeSend({
        type: 'connector:status', botId: conn.botId, status: 'waiting',
        detail: "The chat window closed on the page. Open it again and Switchboard reconnects.",
      });
    }
    // Look every 2 seconds at first, then every 5 seconds for up to 15 minutes.
    if (conn.lost < 15 + 180) conn.relocateTimer = setTimeout(relocate, conn.lost < 15 ? 2000 : 5000);
  }

  function flush() {
    if (!conn) return;
    if (!conn.container.isConnected) return relocate();
    const cur = readVisibleText(conn.container);
    if (looksBusy(cur)) {
      conn.busySince ||= Date.now();
      if (Date.now() - conn.busySince < MAX_BUSY_MS) return schedule(SETTLE_MS);
    }
    conn.busySince = 0;
    // A greeting or history still drawing in when Switchboard connected is not a new reply.
    if (conn.warm) {
      conn.warm = false;
      if (Date.now() - conn.attachedAt < 8000 && !conn.echoes.length) {
        conn.prev = cur;
        learnLabels(cur);
        return;
      }
    }
    // After a chat ended, a shorter conversation means a new chat started (often with the
    // same greeting as before, which a plain text comparison would miss).
    const restarted = conn.ended && cur.length < conn.prev.length;
    const added = restarted ? cur : diffText(conn.prev, cur);
    conn.prev = cur;
    learnLabels(cur);
    let ls = cleanLines(added);

    // Drop the echo of messages you just sent, so they don't show up as bot replies.
    const now = Date.now();
    conn.echoes = conn.echoes.filter((e) => now - e.at < 120000);
    for (const e of [...conn.echoes]) {
      const i = findSeq(ls, e.lines);
      if (i >= 0) {
        ls.splice(i, e.lines.length);
        conn.echoes.splice(conn.echoes.indexOf(e), 1);
      }
    }

    // "Chat ended", "Session timed out due to inactivity" and the like are events, not replies.
    const ended = ls.filter(isEndLine);
    ls = ls.filter((l) => !isEndLine(l));
    if (ended.length) conn.ended = true;
    else if (ls.length) conn.ended = false;

    const text = ls.join('\n').trim();
    if (text) safeSend({ type: 'connector:message', botId: conn.botId, text });
    if (ended.length) safeSend({ type: 'connector:ended', botId: conn.botId, text: ended.join(' ') });
  }

  function attachFromConfig(botId, cfg) {
    if (!cfg || cfg.frameOrigin !== location.origin) return false;
    const container = resolve(cfg.container);
    const input = resolve(cfg.input);
    if (!container || !input) return false;
    return attach(botId, 'saved', cfg, { container, input, send: resolve(cfg.send) });
  }

  function attachDetected(botId) {
    const d = detect();
    if (!d) return null;
    attach(botId, 'auto', null, d, d.vendor?.name);
    return { vendorName: conn.vendorName, frameOrigin: location.origin };
  }

  function detectSummary() {
    const d = detect();
    return d ? { score: d.score, vendorName: d.vendor?.name || vendorOnPage(), frameOrigin: location.origin } : null;
  }

  const attachedTo = () => (conn && conn.container.isConnected ? conn.botId : null);

  // ---------- waiting for a chat that isn't on the page yet ----------
  // Chat widgets often load late, or only appear once you open them.

  let seeking = null;

  function seek(botId, opts) {
    stopSeeking();
    if (conn) return false;
    const knownFrames = new WeakSet(deepAll(document, 'iframe, frame', 5000));
    let last = 0, timer = null;
    const check = () => {
      timer = null;
      last = Date.now();
      if (!seeking || conn) return;
      if (Date.now() > seeking.until) return stopSeeking();
      const found = (opts.cfg && opts.cfg.frameOrigin === location.origin && resolve(opts.cfg.container) && resolve(opts.cfg.input)) ||
        (opts.auto && detect());
      if (found) {
        stopSeeking();
        safeSend({ type: 'connector:found', botId });
        return;
      }
      // A new frame appeared (some widgets draw the chat in one): let Switchboard look inside.
      const fresh = deepAll(document, 'iframe, frame', 5000).filter((f) => !knownFrames.has(f));
      if (fresh.length) {
        fresh.forEach((f) => knownFrames.add(f));
        safeSend({ type: 'connector:newFrame', botId });
      }
    };
    const observer = new MutationObserver(() => {
      if (timer) return;
      timer = setTimeout(check, Math.max(0, 1500 - (Date.now() - last)));
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    seeking = { botId, observer, until: Date.now() + SEEK_MS, cancel: () => clearTimeout(timer) };
    return true;
  }

  function stopSeeking(botId) {
    if (!seeking || (botId && seeking.botId !== botId)) return;
    seeking.observer.disconnect();
    seeking.cancel();
    seeking = null;
  }

  // ---------- sending ----------

  function setValue(el, text) {
    el.focus();
    if (el.isContentEditable || (!('value' in el) && el.getAttribute('role') === 'textbox')) {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      if (!document.execCommand('insertText', false, text)) {
        el.textContent = text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      }
      return;
    }
    // Use the native setter so frameworks like React notice the change.
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, text); else el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function pressEnter(el) {
    for (const type of ['keydown', 'keypress', 'keyup']) {
      el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
  }

  const isDisabled = (b) => b.disabled || b.getAttribute('aria-disabled') === 'true';

  async function send(botId, text, fillOnly) {
    if (!conn || conn.botId !== botId) return { ok: false, error: 'Not connected in this tab. Use Set up again.' };
    let input = conn.input?.isConnected ? conn.input : resolve(conn.cfg?.input);
    if (!input && conn.mode === 'auto') input = detect()?.input || null;
    if (!input) return { ok: false, error: "Can't find the message box on the page. If the chat ended, start a new chat on the site first." };
    conn.input = input;
    for (let i = 0; i < 30 && isOff(input); i++) await sleep(100); // the box is often off while the bot types
    if (isOff(input)) return { ok: false, error: 'The message box on the site is switched off. The chat may have ended: start a new chat on the site, then send again.' };

    if (conn.warm) {
      // Your first message: everything already in the chat (such as its greeting) is history.
      conn.warm = false;
      conn.prev = readVisibleText(conn.container);
      learnLabels(conn.prev);
    }
    setValue(input, text);
    const ls = lines(text);
    conn.echoes.push({ lines: ls, at: Date.now() });
    ls.forEach((l) => conn.sentLines.add(l));
    if (fillOnly) return { ok: true, filled: true };

    let btn = conn.send?.isConnected ? conn.send : resolve(conn.cfg?.send);
    if (!btn && !conn.cfg) { // found automatically (a setup without a send control means "use Enter")
      await sleep(60); // some widgets only show their send button once there is text
      btn = findSend(input, conn.container);
    }
    if (btn) {
      conn.send = btn;
      for (let i = 0; i < 8 && isDisabled(btn); i++) await sleep(100); // let the page enable its button
      if (!isDisabled(btn)) { btn.click(); return { ok: true }; }
    }
    pressEnter(input);
    return { ok: true };
  }

  // ---------- setup picker ----------
  // While picking, a transparent layer covers the page. It catches your clicks (so the
  // page doesn't react to them, and so even a disabled Send button can be picked) and
  // works out which page element is under the cursor. Over a chat frame that Switchboard
  // can reach, the layer steps aside so the frame's own layer takes the clicks.

  let picker = null;       // { botId, step, owner } broadcast from Switchboard
  const picked = {};       // step -> element (kept in memory, works even for unusual page structures)
  let shield = null, box = null, label = null, passing = false;
  const reachable = new WeakSet(); // windows of child frames whose connector answered

  const isOurs = (n) => n instanceof Element && n.hasAttribute('data-switchboard');
  const isFrameEl = (n) => n instanceof HTMLIFrameElement || n instanceof HTMLFrameElement;

  function frameOriginOf(f) {
    const src = f.getAttribute('src');
    if (!src || /^(about:|javascript:)/i.test(src) || f.hasAttribute('srcdoc')) return location.origin;
    try { return new URL(src, location.href).origin; } catch { return null; }
  }

  // Child frames tell their parent that Switchboard is running in them.
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || typeof d !== 'object' || d.__switchboardPicker == null || !alive()) return;
    if (d.__switchboardPicker === 'hello' && e.source) reachable.add(e.source);
    if (d.__switchboardPicker === 'ping' && picker && e.source === window.parent) {
      try { window.parent.postMessage({ __switchboardPicker: 'hello' }, '*'); } catch {}
    }
  });

  function announce() {
    if (window !== window.top) {
      try { window.parent.postMessage({ __switchboardPicker: 'hello' }, '*'); } catch {}
    }
    for (const f of deepAll(document, 'iframe, frame', 2000)) {
      try { f.contentWindow?.postMessage({ __switchboardPicker: 'ping' }, '*'); } catch {}
    }
  }

  function elementAt(x, y) {
    let el = document.elementsFromPoint(x, y).find((n) => !isOurs(n)) || null;
    // Look inside shadow DOM (used by some chat widgets).
    for (let i = 0; i < 10 && el && el.shadowRoot; i++) {
      const inner = el.shadowRoot.elementsFromPoint(x, y).find((n) => !isOurs(n));
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  // Turn "what you clicked" into "what you meant".
  function normalizeTarget(step, el) {
    if (!(el instanceof Element)) return null;
    if (step === 1) {
      const ancestors = [];
      let n = el;
      for (let i = 0; i < 12 && n && n !== document.body && n !== document.documentElement; i++, n = parentOf(n)) {
        ancestors.push(n);
      }

      // Prefer the actual scrolling message list when the widget has one.
      for (const candidate of ancestors) {
        const oy = getComputedStyle(candidate).overflowY;
        if (oy === 'auto' || oy === 'scroll') return candidate;
      }

      // Many chat widgets grow with the page instead of scrolling internally.
      // In those widgets, choose the ancestor that groups the most text-bearing
      // child elements rather than watching one message bubble.
      let group = null;
      let groupSize = 1;
      for (const candidate of ancestors) {
        if (candidate.matches(EDITABLE) || candidate.querySelector(EDITABLE)) continue;
        const size = Array.from(candidate.children).filter((child) => quickText(child).length >= 4).length;
        if (size > groupSize) {
          group = candidate;
          groupSize = size;
        }
      }
      if (group) return group;

      const beforeComposer = ancestors.find((candidate) =>
        !candidate.matches(EDITABLE) && !candidate.querySelector(EDITABLE) && candidate.parentElement?.querySelector(EDITABLE));
      if (beforeComposer) return beforeComposer;

      const semantic = el.closest('[role="log"], [role="feed"], [aria-live], main, section, article');
      if (semantic) return semantic;
      return el.parentElement || el;
    }
    if (step === 2) {
      return el.closest(EDITABLE) || el.querySelector?.(EDITABLE) || el;
    }
    return el.closest('button, [role="button"], input[type="submit"], input[type="button"], [onclick], [tabindex]:not([tabindex="-1"])') || el;
  }

  function mk(styles) {
    const d = document.createElement('div');
    d.setAttribute('data-switchboard', '');
    Object.assign(d.style, styles);
    return d;
  }

  function ensureOverlay() {
    if (shield) return;
    shield = mk({ position: 'fixed', inset: '0', zIndex: 2147483645, cursor: 'crosshair', background: 'transparent' });
    box = mk({
      position: 'fixed', zIndex: 2147483646, pointerEvents: 'none', border: '2px solid #7F77DD',
      background: 'rgba(127,119,221,0.14)', borderRadius: '6px', display: 'none',
    });
    label = mk({
      position: 'fixed', zIndex: 2147483647, pointerEvents: 'none', background: '#3C3489', color: '#fff',
      font: '500 12px/1.3 system-ui, sans-serif', padding: '6px 9px', borderRadius: '6px', maxWidth: '280px', display: 'none',
    });
    for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu']) {
      shield.addEventListener(t, (e) => { e.preventDefault(); e.stopPropagation(); });
    }
    shield.addEventListener('mousemove', onMove);
    shield.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousemove', onPageMove, true);
    document.documentElement.append(shield, box, label);
    announce();
  }

  function removeOverlay() {
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousemove', onPageMove, true);
    shield?.remove(); box?.remove(); label?.remove();
    shield = box = label = null;
    passing = false;
  }

  function showBox(el) {
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { display: 'block', left: r.left - 2 + 'px', top: r.top - 2 + 'px', width: r.width + 4 + 'px', height: r.height + 4 + 'px' });
  }

  function showLabel(text, x, y) {
    label.textContent = text;
    label.style.display = 'block';
    label.style.left = Math.max(4, Math.min(x + 14, window.innerWidth - 300)) + 'px';
    label.style.top = Math.max(4, Math.min(y + 14, window.innerHeight - 40)) + 'px';
  }

  function flashHint(text) {
    if (!label) return;
    label.textContent = text;
    label.style.background = '#993C1D';
    setTimeout(() => { if (label) label.style.background = '#3C3489'; }, 2400);
  }

  function blockedFrameText(f) {
    let host = '';
    try { host = new URL(frameOriginOf(f)).host; } catch {}
    return `Switchboard can't see inside this frame${host ? ' (' + host + ')' : ''} yet. Click to ask for access in the Switchboard panel.`;
  }

  function onMove(e) {
    if (!picker || !box) return;
    const raw = elementAt(e.clientX, e.clientY);
    if (isFrameEl(raw)) {
      if (reachable.has(raw.contentWindow)) {
        // Let the frame's own layer take over while the pointer is inside it.
        passing = true;
        shield.style.pointerEvents = 'none';
        box.style.display = 'none';
        label.style.display = 'none';
        return;
      }
      showBox(raw);
      showLabel(blockedFrameText(raw), e.clientX, e.clientY);
      return;
    }
    const el = normalizeTarget(picker.step, raw);
    if (!el) return;
    showBox(el);
    showLabel(`Switchboard · step ${picker.step} of 3: ${STEP_HINT[picker.step]}`, e.clientX, e.clientY);
  }

  // The pointer came back out of a chat frame onto this page: take the clicks again.
  function onPageMove(e) {
    if (!passing || !shield || isFrameEl(e.target)) return;
    passing = false;
    shield.style.pointerEvents = 'auto';
    onMove(e);
  }

  async function onClick(e) {
    e.preventDefault(); e.stopPropagation();
    if (!picker) return;
    const step = picker.step;
    const raw = elementAt(e.clientX, e.clientY);
    if (isFrameEl(raw)) {
      const origin = frameOriginOf(raw);
      if (origin && /^https?:/.test(origin)) safeSend({ type: 'connector:frameBlocked', origin });
      return flashHint(blockedFrameText(raw).replace('Click to ask for access in', 'Allow it in'));
    }
    const el = normalizeTarget(step, raw);
    if (!el) return;
    if (step === 2 && !isEditable(el)) return flashHint("That isn't a text box. Click right inside the box where you type.");
    picked[step] = el; // set before asking, so finishing can use it right away
    const res = await safeSend({ type: 'connector:pick', botId: picker.botId, step, token });
    if (!res?.ok || !res.accepted) delete picked[step];
  }

  function onKey(e) {
    if (!picker || e.key !== 'Escape') return;
    e.preventDefault(); e.stopPropagation();
    safeSend({ type: picker.step === 3 ? 'picker:skip' : 'picker:cancel' });
  }

  function setPicker(p) {
    picker = p && (!p.owner || p.owner === token) ? p : null;
    if (picker) {
      ensureOverlay();
      if (label && label.style.display === 'block' && !passing) label.textContent = `Switchboard · step ${picker.step} of 3: ${STEP_HINT[picker.step]}`;
    } else {
      removeOverlay();
    }
  }

  function finishPicking(botId, ownerToken) {
    if (ownerToken !== token) return null;
    const container = picked[1], input = picked[2], sendBtn = picked[3] || null;
    setPicker(null);
    if (!container || !input) return null;
    const cfg = {
      frameOrigin: location.origin,
      container: cssPath(container),
      input: cssPath(input),
      send: sendBtn ? cssPath(sendBtn) : null,
      inShadow: [container, input, sendBtn].some((e) => e && e.getRootNode() !== document),
    };
    attach(botId, 'picked', cfg, { container, input, send: sendBtn }, frameVendor()?.name);
    for (const k of Object.keys(picked)) delete picked[k];
    return { ...cfg, vendorName: conn.vendorName };
  }

  // ---------- frames Switchboard may not see into yet ----------

  function listChildFrames() {
    const out = [];
    for (const f of deepAll(document, 'iframe, frame', 5000)) {
      if (!visible(f, 120, 120)) continue;
      const origin = frameOriginOf(f);
      if (!origin || origin === location.origin || !/^https?:/.test(origin)) continue;
      const r = f.getBoundingClientRect();
      const hint = /chat|messag|support|help|assist|widget|bot|messenger|convers|agent/i
        .test([f.id, f.name, f.title, classOf(f), f.getAttribute('aria-label') || ''].join(' '));
      out.push({ origin, area: Math.round(r.width * r.height), hint });
    }
    return out;
  }

  window.__switchboard = {
    version: VERSION, alive, setPicker, finishPicking, attachFromConfig, attachDetected,
    detect: detectSummary, attachedTo, seek, send, detach, listChildFrames, vendorOnPage,
  };
})();
