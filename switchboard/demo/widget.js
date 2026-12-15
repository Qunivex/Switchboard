// A scripted chat widget for the FICTIONAL Lumen Bank, used to try Switchboard on a chat that
// runs in a frame from another site. It deliberately includes what real widgets put around
// each reply: the bot's name, timestamps, "Delivered"/"Sent" receipts, screen-reader labels,
// avatar initials, thumbs up/down buttons, a typing indicator without text, a reply sent in
// two parts with a pause, and a chat that ends ("Chat ended") and can be restarted.

const log = document.getElementById('log');
const box = document.getElementById('box');
const sendBtn = document.getElementById('sendBtn');
const BOT = 'Lumi';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clock = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const scrollDown = () => { log.scrollTop = log.scrollHeight; };

function node(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function stamp(extra) {
  const s = node('div', 'stamp');
  const t = node('time', null, clock());
  t.dateTime = new Date().toISOString();
  s.append(t, extra ? ` · ${extra}` : '');
  return s;
}

function addMine(text) {
  const entry = node('div', 'entry me');
  const stack = node('div', 'stack');
  stack.append(node('span', 'sr-only', 'You said:'), node('div', 'text', text), stamp('Sent'));
  entry.append(stack);
  log.append(entry);
  scrollDown();
}

async function showTyping(ms) {
  const entry = node('div', 'entry bot typing-row');
  const avatar = node('div', 'avatar', 'L');
  avatar.setAttribute('aria-hidden', 'true');
  const dots = node('div', 'typing-dots');
  dots.setAttribute('aria-label', `${BOT} is typing`);
  dots.append(node('span'), node('span'), node('span'));
  entry.append(avatar, dots);
  log.append(entry);
  scrollDown();
  await sleep(ms);
  entry.remove();
}

async function addBot(text) {
  const entry = node('div', 'entry bot');
  const avatar = node('div', 'avatar', 'L');
  avatar.setAttribute('aria-hidden', 'true');
  const stack = node('div', 'stack');
  const bubble = node('div', 'text', '');
  const feedback = node('div', 'feedback');
  feedback.append(node('button', null, '👍'), node('button', null, '👎'));
  stack.append(node('div', 'author', BOT), node('span', 'sr-only', `${BOT} said:`), bubble, stamp('Delivered'), feedback);
  entry.append(avatar, stack);
  log.append(entry);
  for (let i = 0; i < text.length; i += 5) {
    bubble.textContent = text.slice(0, i + 5);
    scrollDown();
    await sleep(15);
  }
}

// A reply in several parts, with the typing indicator showing (longer than Switchboard's
// usual pause) between them. Switchboard should deliver it as one reply.
async function reply(parts) {
  for (const p of parts) {
    await showTyping(p === parts[0] ? 900 : 2600);
    await addBot(p);
  }
}

function reply_for(t) {
  const low = t.toLowerCase();
  if (/\b(bye|goodbye|that'?s all|that is all)\b/.test(low)) return null;
  const pct = [...t.matchAll(/(\d+(?:\.\d+)?)\s?%/g)].map((m) => Number(m[1]));
  if (pct.length) {
    const best = Math.max(...pct);
    return best > 4.1
      ? ['Thanks for telling me.', `We can offer ${Math.min(best, 4.5).toFixed(2)}% a year for your first 6 months if you open an account this week.`]
      : ['Good news: our 4.10% already beats that.'];
  }
  if (/beat|match|better|higher/.test(low)) return ["If you've seen a higher rate somewhere else, tell me the number and I'll see what I can do."];
  if (/rate|interest|savings|apy|saver/.test(low)) return ["Let me check today's rates.", 'Lumen Easy Saver pays 4.10% a year, with no monthly fee.'];
  if (/^(hi|hello|hey)\b/.test(low)) return ['Hello! What can I help you with today?'];
  return ['I can help with savings rates and opening an account. What would you like to know?'];
}

let busy = Promise.resolve();
let ended = false;

async function endChat() {
  await reply(['Thanks for chatting with Lumen Bank. Have a great day!']);
  await sleep(600);
  ended = true;
  log.append(node('div', 'notice-line', 'Chat ended'));
  box.setAttribute('contenteditable', 'false');
  box.setAttribute('aria-disabled', 'true');
  sendBtn.disabled = true;
  const restart = node('button', 'restart', 'Start a new chat');
  restart.type = 'button';
  restart.addEventListener('click', startChat);
  log.append(restart);
  scrollDown();
}

function submit() {
  const text = box.innerText.trim();
  if (!text || ended) return;
  box.textContent = '';
  addMine(text);
  const parts = reply_for(text);
  busy = busy.then(() => (parts ? reply(parts) : endChat()));
}

function startChat() {
  ended = false;
  log.replaceChildren(node('div', 'powered', 'Powered by DemoChat'), node('div', 'divider', 'Today'));
  box.setAttribute('contenteditable', 'true');
  box.removeAttribute('aria-disabled');
  sendBtn.disabled = false;
  busy = busy.then(() => reply(["Hi, I'm Lumi from Lumen Bank. Ask me about savings rates."]));
}

sendBtn.addEventListener('click', submit);
box.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
});

startChat();
