# Switchboard

One group chat for several websites' chatbots. You open each company's chat in its own tab as usual, add those tabs to Switchboard, and from then on you talk to all of them from one side panel. Every reply lands in one timeline, a small notification tells you when a bot answers, and you can select a reply, draft a message from it, edit it and send it to another bot.

Switchboard runs entirely in your own browser. It is not a bot pretending to be you: you log in yourself, you write or approve every message, and nothing is sent until you click Send.

```
switchboard/
├── extension/   ← the Chrome extension (load this folder)
├── demo/        ← three fictional company chatbots to practise on
├── tests/       ← automated end-to-end test (optional, for developers)
└── README.md
```

## 1. Install (about 2 minutes)

Works in recent versions of Google Chrome, Microsoft Edge and Brave (version 116 or later).

1. Unzip this folder somewhere you'll keep it (Chrome loads it from there).
2. Open `chrome://extensions` (Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `extension` folder.
5. Click the puzzle-piece icon in the toolbar and pin **Switchboard**. Clicking its icon opens the side panel.

## 2. Try it with the demo bots

The demo bots are fictional companies with simple scripted replies: Brightline Wireless (your "current carrier"), Northstar Mobile (a competitor) and Lumen Bank, whose chat runs inside a frame from another site, like most real chat widgets. They need a tiny local web server:

```bash
cd demo
python3 -m http.server 8000        # Windows: py -m http.server 8000
```

Then:

1. Open `http://localhost:8000/brightline.html` in one tab and `http://localhost:8000/northstar.html` in another.
2. Go to the Brightline tab, open Switchboard, type a name if you like, and click **Add this tab**. Switchboard finds the chat by itself and connects.
3. Do the same on the Northstar tab.
4. Chat:
   - To Northstar: *What's your best unlimited plan price?*
   - Click **Forward…** under Northstar's reply. "To" switches to Brightline.
   - Type a goal such as *ask them to beat this*, click **Draft**, edit if you like, and click **Send**.
   - Watch Brightline answer with a loyalty offer.
5. Open `http://localhost:8000/lumen.html` and click **Add this tab** before opening its chat. Switchboard waits. Click **Chat with us** on the page and it connects to the chat inside the frame. Ask *What's your savings rate?*: the reply comes in two parts with a pause, and arrives in Switchboard as one message without the bot's name, times or "Delivered" labels. Say *That's all, bye* to see an ended chat, then **Start a new chat** on the page.

To try the manual setup, click **Set up again** on a bot and follow the prompts in the page: point at the **message list**, then inside the **box where you type**, then at the **send control** (or click **No Send button? Use Enter**).

## 3. Use it with a real chatbot

1. Open the company's site, log in yourself if needed, and open its chat.
2. Click **Add this tab**. Chrome asks whether Switchboard may access that site. If the page's chat comes from a known chat provider (Intercom, Zendesk, Drift, LiveChat, HubSpot, Salesforce and about 30 others), the same prompt also names that provider's chat address, because the chat window runs on the provider's site. Switchboard only ever runs on sites you approve this way.
3. Most chats connect straight away. The card says which chat it recognized, for example *Connected · recognized the Drift chat*.
   - **"Open the chat window on the page"**: the chat isn't open yet. Open it, and Switchboard connects as soon as it appears.
   - **"The chat runs in a frame from …"**: the chat is inside a frame from a site Switchboard doesn't know. Click **Allow** *(site)* on the card.
   - **Point at the chat**: if Switchboard can't find the chat, or picked the wrong part of the page, point at the message list, the message box and the send control yourself. This setup is saved for the site and always wins over the automatic finder. If the site changes its layout, use **Set up again**.

If you'd rather press Send on the company's site yourself, turn on **Settings → Only fill the site's message box**. Switchboard then types the message into the site's box and stops there.

## 4. Reply alerts

When a bot replies while you're looking at something else, you get a small notification such as *Northstar replied*, with the start of the reply, and the Switchboard icon shows how many replies you haven't seen. Clicking the notification opens Switchboard. There is no alert when Switchboard is open in the window you're using, or when you're looking at that bot's own tab. You also get one when a chat ends or times out.

Turn alerts off in **Settings → Notify me when a chatbot replies**. Notifications are shown by your computer, so their preview text can appear on your lock screen, depending on your system settings.

## 5. Drafting messages

Select one or more messages (or click **Forward…** on one), add a goal, and click **Draft**. The draft appears in the message box for you to edit before sending.

- **By default**, drafts use a simple template on your computer: who said what, plus your goal. Nothing leaves your browser.
- **AI drafting is optional and off by default.** To use it, turn on **Settings → Write drafts with Claude**. Chrome asks you to confirm that Switchboard may contact Anthropic. Then add a Claude API key (get one at https://platform.claude.com and give it a spending limit). Drafts are written by Claude Haiku 5.5, or Sonnet 5.5 if you choose it. Only the messages you selected and your goal are sent. Turning the setting off removes that permission again.

## 6. Privacy and security: how it's built

- **Runs only where you allow it.** The extension has no access to any website until you click Add this tab and approve the site in Chrome's prompt. The only exception is `localhost`, for the demo. A chat provider's address is requested only when that provider's chat frame is actually in the tab you're adding. Frames from other sites, such as ads, are never requested automatically.
- **Nothing goes to an outside service unless you turn it on.** The only outside service Switchboard can contact is Anthropic, and only after you switch on AI drafting and confirm Chrome's prompt. The extension's own security policy blocks connections to any other server.
- **Reads only the chat.** On a connected page it watches only the conversation area of the chat, not the rest of the page.
- **Never sends on its own.** Every message goes out only when you click Send. Fill-only mode goes further: you press the site's own Send button.
- **No passwords.** Switchboard never sees or stores your logins. You sign in to each site yourself, in your own browser.
- **Stays on your computer.** The conversation and settings are stored in your browser profile. **Clear conversation** deletes the history.
- **Chatbot text is treated as untrusted.** It is shown as plain text, never run as code. When drafting with Claude, it is passed as quoted material with instructions not to follow anything inside it.
- **Keep secrets out of the chat.** Don't type account PINs, passwords or card numbers into Switchboard. Enter those directly on the company's own secure forms.
- If you use AI drafting, the API key is stored unencrypted in your browser profile, like most extension settings. Use a key with a low spending limit.

Chrome describes the extension's permissions at install as "Read your browsing history" (it needs to see your tabs' addresses and which frames a tab contains, to recognize chat widgets before asking you for access) and "Display notifications" (reply alerts).

## 7. Being a good citizen

Some websites' terms of service restrict automated tools, even ones that act only at your request. Read the terms of any site you use this with. Fill-only mode is the most conservative way to use Switchboard: you press every Send yourself. This is not legal advice.

## Known limitations

- **The provider list is best effort.** Switchboard recognizes chat windows by their structure (a message log, a message box, a send control), so most chats are found even when the provider isn't listed. The list in `extension/vendors.js` only decides which chat frames are requested in the first prompt and which name is shown. A chat in a frame from an unlisted site needs one extra click (**Allow** on the card).
- **The automatic finder can guess wrong** on unusual pages, for example a page with several chat-like areas. Use **Set up again** to point at the right parts; your setup is then used for that site.
- **Chats inside closed shadow DOM** (a page structure some widgets use to hide their insides) can't be read. If neither the finder nor pointing works, use the widget's "pop out" option if it has one, and add the pop-out tab.
- **Long silent pauses can split replies.** Switchboard waits while the bot shows a typing indicator, but a bot that stops for more than about two seconds without one may show up as two messages.
- **Labels are removed by pattern.** Bot names, times, dates, "Sent"/"Delivered"/"Read", screen-reader labels, avatars and buttons are left out. A very unusual label can still slip through, and a bot's one-word reply that looks exactly like a label (for example a lone "Sent") is dropped.
- **Ended chats are recognized by their wording** ("Chat ended", "closed due to inactivity", "session expired"), mostly in English.
- One chatbot per tab.

## How it works (for developers)

| File | Role |
|---|---|
| `extension/manifest.json` | Permissions. Sites are *optional* permissions, requested one at a time. Connections from extension pages are limited to Anthropic by the content security policy. |
| `extension/vendors.js` | Known chat providers: the hosts their chat frames come from, and markers for their widgets on a company's page. Shared by all parts of the extension. |
| `extension/background.js` | The hub. Stores bots, the shared timeline, unread counts and per-site setups in `chrome.storage.local`, routes messages, connects tabs (saved setup, then the automatic finder), watches for chat frames that load late or reload, reconnects tabs after reloads, and shows reply alerts. |
| `extension/connector.js` | Injected only into tabs you add, in every frame you allowed. Finds the chat automatically or runs the 3-click setup (the setup layer steps aside over a chat frame so that frame's own layer takes the clicks), watches the conversation area with a `MutationObserver`, reads only visible text, works out new text by diffing, removes labels, echoes and typing indicators, waits while the bot is typing, spots ended chats, and types and sends messages. |
| `extension/sidepanel.*` | The group chat UI, settings, drafting and export. |
| `demo/` | Fictional scripted bots with typing indicators and streamed replies. `lumen.html` loads its chat (`widget.html`) in a frame from another origin, with names, timestamps, receipts and an ending, to exercise the connector. |
| `tests/e2e.py` | Playwright test that loads the extension and runs the whole flow against the demo bots. |

To run the test: `pip install playwright && python -m playwright install chromium`, then `python tests/e2e.py` from the `switchboard` folder.

