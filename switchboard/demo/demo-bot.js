// Scripted support bots for two FICTIONAL phone companies, used to try Switchboard
// without touching any real company's website. No AI, no network: just simple rules.

const priceIn = (t) => {
  const p = [...t.matchAll(/\$\s?(\d{2,3})(?:\.\d{1,2})?/g)].map((m) => Number(m[1]));
  return p.length ? Math.min(...p) : null;
};
const has = (t, re) => re.test(t.toLowerCase());

const PERSONAS = {
  brightline: {
    name: 'Bri',
    greeting: "Hi! I'm Bri, Brightline's virtual assistant. How can I help today?",
    state: { offered: null },
    reply(t, s) {
      const low = priceIn(t);
      if (low && low < 85) {
        if (low >= 62) {
          s.offered = low;
          return `Thanks for letting me know. I can add a $${85 - low} monthly loyalty credit, which brings your Unlimited Plus plan to $${low}/month for the next 12 months. Want me to apply it?`;
        }
        s.offered = 62;
        return "I can't go quite that low, but I can bring Unlimited Plus down to $62/month for 12 months with a loyalty credit. That's our best retention offer.";
      }
      if (s.offered && has(t, /\b(yes|apply|do it|sounds good|ok|okay)\b/)) {
        return `Done! I've noted the $${s.offered}/month loyalty offer on your account. (Demo only: nothing was actually changed.)`;
      }
      if (has(t, /cancel|leav|switch|other carrier|competitor|another company/)) {
        return "I'm sorry to hear you're thinking of leaving. If you've been offered a better deal, tell me the monthly price and I'll see what I can do.";
      }
      if (has(t, /bill|plan|price|paying|cost|how much|unlimited/)) {
        return "You're on Unlimited Plus at $85/month for one line, with unlimited talk, text and data. Is there something about your plan you'd like to change?";
      }
      if (has(t, /^(hi|hello|hey)\b/)) return 'Hello! What can I help you with today?';
      return 'I can help with your plan, your bill, or special offers. What would you like to do?';
    },
  },

  northstar: {
    name: 'Nova',
    greeting: "Welcome to Northstar Mobile! I'm Nova. Are you thinking about switching?",
    state: { quoted: false },
    reply(t, s) {
      const low = priceIn(t);
      if (low && low < 60) {
        s.quoted = true;
        if (low >= 50) return `We can match $${low}/month for your first 12 months if you switch this week. You'd still get unlimited talk, text and data.`;
        return '$50/month is our lowest switching price for 12 months, and we would still cover up to $200 of switching costs.';
      }
      if (s.quoted && has(t, /\b(yes|sign me up|let'?s do it|sounds good|ok|okay)\b/)) {
        return "Great! You can finish signing up on our website. I'll hold this quote for 7 days. (Demo only.)";
      }
      if (has(t, /port|keep my number|transfer|my number/)) {
        return "Yes, you can keep your number. You'll need your account number and a transfer PIN from your current carrier. Please enter those on our secure signup form, never in chat.";
      }
      if (has(t, /match|beat|lower|better|discount|deal/)) {
        return "Tell me the monthly price you've been offered and I'll see if we can beat it.";
      }
      if (has(t, /unlimited|plan|price|switch|cost|how much|offer/)) {
        s.quoted = true;
        return "Our Unlimited Everyday plan is $60/month for 12 months when you switch, and we'll cover up to $200 of switching costs. Want to hear about keeping your number?";
      }
      if (has(t, /^(hi|hello|hey)\b/)) return 'Hi there! Are you thinking about switching to Northstar?';
      return 'I can tell you about plans, prices, and switching. What would you like to know?';
    },
  },
};

const persona = PERSONAS[document.body.dataset.bot];
const list = document.getElementById('messages');
const input = document.getElementById('input');
const sendBtn = document.getElementById('send');

const scrollDown = () => { list.scrollTop = list.scrollHeight; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function addUser(text) {
  const d = document.createElement('div');
  d.className = 'msg user';
  d.textContent = text;
  list.append(d);
  scrollDown();
}

// Bot replies show a typing indicator, then "stream" in a few characters at a time,
// like real AI chat widgets do.
async function addBot(text) {
  const typing = document.createElement('div');
  typing.className = 'typing';
  typing.textContent = `${persona.name} is typing…`;
  list.append(typing);
  scrollDown();
  await sleep(700 + Math.random() * 500);
  typing.remove();

  const d = document.createElement('div');
  d.className = 'msg bot';
  d.dataset.name = persona.name;
  list.append(d);
  for (let i = 0; i < text.length; i += 4) {
    d.textContent = text.slice(0, i + 4);
    scrollDown();
    await sleep(18);
  }
}

let busy = Promise.resolve();
function submit() {
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  sendBtn.disabled = true;
  addUser(text);
  busy = busy.then(() => addBot(persona.reply(text, persona.state)));
}

input.addEventListener('input', () => { sendBtn.disabled = !input.value.trim(); });
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
});
document.getElementById('form').addEventListener('submit', (e) => { e.preventDefault(); submit(); });

addBot(persona.greeting);
