"""End-to-end test: loads the extension in Chromium and runs the full flow against the demo bots.

Setup:   pip install playwright && python -m playwright install chromium
Run:     python tests/e2e.py        (from the switchboard folder)

Covers: finding a chat automatically, the 3-click setup and reusing it, a chat inside a
cross-origin frame that loads late, a frame Switchboard isn't allowed into yet, clean capture
(names, timestamps, receipts, screen-reader labels, typing pauses), reply alerts, a chat that
ends and restarts, fill-only mode, AI drafting being off by default, and reconnecting after reload.
"""

import contextlib
import functools
import os
import socket
import tempfile
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / 'extension'
DEMO = ROOT / 'demo'
OUT = ROOT / 'tests' / 'screenshots'
OUT.mkdir(parents=True, exist_ok=True)
PORT = 8765
BASE = f'http://localhost:{PORT}'
BLOCKED_FRAME = f'http://chat.lumen.test:{PORT}'  # a third site the extension has no permission for

failures = 0


def log(*a):
    print('[e2e]', *a, flush=True)


def check(cond, msg):
    global failures
    log('PASS' if cond else 'FAIL', msg)
    if not cond:
        failures += 1


def wait_until(fn, timeout=10.0, interval=0.25):
    end = time.time() + timeout
    while time.time() < end:
        with contextlib.suppress(Exception):
            if fn():
                return True
        time.sleep(interval)
    return False


# ---------- demo web server (answers on both 127.0.0.1 and ::1, so "localhost" always works) ----------

class DualStackServer(ThreadingHTTPServer):
    address_family = socket.AF_INET6
    daemon_threads = True

    def server_bind(self):
        with contextlib.suppress(Exception):
            self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


server = DualStackServer(('::', PORT), functools.partial(QuietHandler, directory=str(DEMO)))
threading.Thread(target=server.serve_forever, daemon=True).start()

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        tempfile.mkdtemp(prefix='switchboard-test-'),
        channel='chromium',
        headless=True,
        executable_path=os.environ.get('SWITCHBOARD_CHROMIUM') or None,
        args=[
            f'--disable-extensions-except={EXT}',
            f'--load-extension={EXT}',
            '--host-resolver-rules=MAP chat.lumen.test 127.0.0.1',
        ],
        viewport={'width': 1000, 'height': 760},
    )
    errors = []
    outside_requests = []
    ctx.on('weberror', lambda e: errors.append(str(e.error)))
    ctx.on('request', lambda r: outside_requests.append(r.url) if 'anthropic.com' in r.url else None)

    try:
        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker', timeout=10000)
        ext_id = sw.url.split('/')[2]
        log('extension id', ext_id)

        bright = ctx.new_page()
        bright.goto(f'{BASE}/brightline.html')
        north = ctx.new_page()
        north.goto(f'{BASE}/northstar.html')
        panel = ctx.new_page()
        panel.set_viewport_size({'width': 400, 'height': 900})
        panel.goto(f'chrome-extension://{ext_id}/sidepanel.html')

        def cmd(type_, **payload):
            return panel.evaluate('([t, p]) => chrome.runtime.sendMessage({ type: t, ...p })', [type_, payload])

        def state():
            return panel.evaluate("chrome.storage.local.get('state').then((r) => r.state)")

        def tab_id(part):
            return next(t['id'] for t in panel.evaluate('chrome.tabs.query({})') if part in t['url'])

        def bot_msgs(bot_id, frm='bot'):
            return [m for m in state()['messages'] if m['botId'] == bot_id and m['from'] == frm]

        def click_center(page, sel):
            bb = page.locator(sel).first.bounding_box()
            x, y = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
            page.mouse.move(x - 5, y - 5)
            page.mouse.move(x, y)
            page.mouse.click(x, y)

        def ui_send(bot_id, text):
            panel.select_option('#to', bot_id)
            panel.fill('#composerText', text)
            panel.click('#sendBtn')

        # --- privacy defaults: AI drafting off, nothing allowed to reach Anthropic ---
        check(panel.evaluate("chrome.storage.local.get('settings').then((r) => !r.settings?.aiDrafting)"), 'AI drafting is off by default')
        check(not panel.is_checked('#aiDrafting') and panel.is_hidden('#aiFields'), 'AI drafting switch is off and the API key field is hidden')
        check(not panel.evaluate("chrome.permissions.contains({ origins: ['https://api.anthropic.com/*'] })"), 'no permission to contact Anthropic until AI drafting is turned on')
        check(panel.is_checked('#alerts'), 'reply alerts are on by default')

        # --- vendor frames are recognized before any permission is granted ---
        found = panel.evaluate("""vendorFramesIn([
            { url: 'https://js.driftt.com/core/chat?x=1' }, { url: 'https://ads.example.net/slot' },
            { url: 'https://acme.ada.support/embed/' }, { url: 'https://example.com/same-site-frame' }],
            'https://example.com')""")
        check(found == [{'origin': 'https://js.driftt.com', 'vendor': 'Drift'}, {'origin': 'https://acme.ada.support', 'vendor': 'Ada'}],
              f'known chat-vendor frames are picked out, ads are not ({found})')

        b_tab, n_tab = tab_id('brightline'), tab_id('northstar')

        # --- 1. Brightline: found automatically, no clicks ---
        time.sleep(2.5)  # let the greeting finish
        r = cmd('bot:connect', tabId=b_tab, name='Brightline')
        check(r.get('ok') and r.get('mode') == 'auto', f'Brightline: connects automatically ({r})')
        b_id = r['botId']
        s = state()
        check(s['bots'][b_id]['status'] == 'connected' and s['bots'][b_id]['via'] == 'auto', 'Brightline: connected via the automatic finder')
        check(not s['siteConfigs'], 'automatic connection saves no manual setup')

        # --- 2. "Set up again": the 3-click setup still works, and is saved for the site ---
        r = cmd('bot:connect', tabId=b_tab, repick=True)
        check(r.get('ok') and r.get('mode') == 'picking', f'Brightline: Set up again starts the 3-click setup ({r})')
        bright.bring_to_front()
        bright.wait_for_selector('[data-switchboard]', state='attached', timeout=5000)
        click_center(bright, '#messages .msg.bot')
        time.sleep(0.4)
        check((state()['picker'] or {}).get('step') == 2, 'Brightline: step 1 picked conversation area')
        click_center(bright, '#input')
        time.sleep(0.4)
        check((state()['picker'] or {}).get('step') == 3, 'Brightline: step 2 picked message box')
        bright.screenshot(path=str(OUT / 'picker-step3.png'))
        click_center(bright, '#send')  # disabled button: must still be pickable
        time.sleep(0.9)
        s = state()
        bot = s['bots'][b_id]
        check(not s['picker'] and bot['status'] == 'connected' and bot['via'] == 'picked', f"Brightline: connected after picking (status={bot['status']})")
        check(bool(s['siteConfigs'].get(f'http://localhost:{PORT}')), 'Brightline: site setup saved')
        check(bright.locator('[data-switchboard]').count() == 0, 'Brightline: picker overlay removed')

        # --- 3. Northstar: same site, so the saved setup is reused ---
        time.sleep(1)
        r = cmd('bot:connect', tabId=n_tab, name='Northstar')
        check(r.get('ok') and r.get('mode') == 'attached', f'Northstar: reused saved site setup ({r})')
        n_id = r['botId']

        # --- 4. chatting through the panel ---
        panel.bring_to_front()
        ui_send(b_id, "Hi, I'm thinking about switching carriers. What am I paying now?")
        ui_send(n_id, "What's your best unlimited plan price if I switch?")
        time.sleep(6)
        s = state()
        b_reply = [m for m in s['messages'] if m['botId'] == b_id and m['from'] == 'bot']
        n_reply = [m for m in s['messages'] if m['botId'] == n_id and m['from'] == 'bot']
        log('messages so far:\n' + '\n'.join(f"  [{m['from']} {m['botName']}] {m['text']}" for m in s['messages']))
        check(any('thinking of leaving' in m['text'] for m in b_reply), 'Brightline reply captured')
        check(any('$60/month' in m['text'] for m in n_reply), 'Northstar reply captured')
        check(not any(m['from'] == 'bot' and ('thinking about switching carriers' in m['text'] or 'best unlimited plan price' in m['text']) for m in s['messages']),
              'your own messages are not echoed back as bot replies')
        check(not any('typing' in m['text'].lower() for m in s['messages']), 'typing indicators filtered out')
        user_msgs = bright.locator('.msg.user').all_text_contents()
        check(len(user_msgs) == 1 and 'switching carriers' in user_msgs[0], 'message typed and sent on the Brightline page')

        # --- 5. forward with a template draft (AI drafting is off) ---
        n_msg = next(m for m in n_reply if '$60' in m['text'])
        panel.locator(f'.msg[data-id="{n_msg["id"]}"] button:has-text("Forward")').click()
        check(panel.input_value('#to') == b_id, 'Forward… pre-selects the other bot')
        check('AI drafting is off' in panel.text_content('#draftInfo'), 'draft info says AI drafting is off')
        panel.fill('#goal', 'can you beat this?')
        panel.click('#draftBtn')
        time.sleep(0.3)
        draft = panel.input_value('#composerText')
        log('draft:', draft)
        check('$60/month' in draft and 'Northstar' in draft, 'template draft quotes the selected Northstar message')
        panel.screenshot(path=str(OUT / 'panel-draft.png'))
        panel.click('#sendBtn')
        time.sleep(5)
        last = bot_msgs(b_id)[-1]
        log('Brightline answered:', last['text'])
        check('$62/month' in last['text'] and 'loyalty' in last['text'], 'Brightline responds to the forwarded offer')

        # --- 6. reload: reconnects by itself ---
        bright.reload()
        time.sleep(3.5)
        check(state()['bots'][b_id]['status'] == 'connected', f"Brightline reconnects after reload (status={state()['bots'][b_id]['status']})")
        panel.bring_to_front()
        ui_send(b_id, 'Is that $62 if I add nothing else?')
        time.sleep(5)
        after = bot_msgs(b_id)[-1]
        check(after['id'] != last['id'] and '62' in after['text'], 'reply captured after reload: ' + after['text'])

        # --- 7. a chat inside a cross-origin frame that only appears when opened ---
        lumen = ctx.new_page()
        lumen.goto(f'{BASE}/lumen.html')
        time.sleep(0.5)
        l_tab = tab_id('lumen.html')
        r = cmd('bot:connect', tabId=l_tab, name='Lumen')
        check(r.get('ok') and r.get('mode') == 'waiting', f'Lumen: waits for the chat window to be opened ({r})')
        l_id = r['botId']
        lumen.click('#launcher')
        ok = wait_until(lambda: state()['bots'][l_id]['status'] == 'connected', 12)
        bot = state()['bots'][l_id]
        check(ok and bot['via'] == 'auto', f"Lumen: connects on its own once the chat opens (status={bot['status']})")
        check(bot.get('frameId') not in (None, 0), f"Lumen: attached inside the chat frame, not the page (frameId={bot.get('frameId')})")
        time.sleep(2)
        check(not bot_msgs(l_id), 'Lumen: the greeting already on screen is not reported as a new reply')
        lumen.screenshot(path=str(OUT / 'lumen-frame.png'))

        # --- 8. clean capture + reply alerts ---
        north.bring_to_front()  # you're looking at another tab, not Switchboard or Lumen
        r = cmd('bot:send', botId=l_id, text="What's your savings rate?")
        check(r.get('ok'), f'Lumen: message sent into the frame ({r})')
        check(wait_until(lambda: any('4.10%' in m['text'] for m in bot_msgs(l_id)), 15), 'Lumen: reply captured')
        time.sleep(2.5)  # make sure no second half arrives separately
        replies = bot_msgs(l_id)
        log('Lumen replies:', [m['text'] for m in replies])
        text = replies[-1]['text'] if replies else ''
        check(len(replies) == 1 and "Let me check today's rates." in text and '4.10% a year' in text,
              'two-part reply with a typing pause arrives as one message')
        check(text.splitlines() == ["Let me check today's rates.", 'Lumen Easy Saver pays 4.10% a year, with no monthly fee.'],
              f'no bot name, time, "Delivered", screen-reader label, avatar or 👍 in the reply ({text!r})')
        frame = lumen.frame_locator('#lumen-chat-frame')
        check('savings rate' in frame.locator('#log').inner_text(), 'Lumen: your message appears in the frame')
        s = state()
        badge = panel.evaluate('chrome.action.getBadgeText({})')
        check(s['unread'].get(l_id, 0) >= 1 and badge not in ('', None), f"reply alert: unread count and toolbar badge set (badge={badge!r})")
        panel.bring_to_front()
        panel.reload()  # opening Switchboard counts as having seen the replies
        panel.wait_for_selector('#timeline .msg')
        check(wait_until(lambda: not state()['unread'], 3) and panel.evaluate('chrome.action.getBadgeText({})') == '',
              'opening Switchboard clears the unread count and badge')

        # --- 9. a chat that ends, then restarts ---
        before = len(bot_msgs(l_id))
        cmd('bot:send', botId=l_id, text="That's all, thanks. Bye!")
        check(wait_until(lambda: state()['bots'][l_id]['status'] == 'ended', 15), 'Lumen: "Chat ended" marks the bot as ended')
        s = state()
        check(any('Have a great day' in m['text'] for m in bot_msgs(l_id)[before:]), 'Lumen: goodbye captured as a reply')
        check(any(m['from'] == 'system' and m['botId'] == l_id and 'Chat ended' in m['text'] for m in s['messages']), 'Lumen: the end shows as a notice, not a reply')
        check(not any('Chat ended' in m['text'] for m in bot_msgs(l_id)), '"Chat ended" is not mixed into a reply')
        r = cmd('bot:send', botId=l_id, text='Hello again')
        check(not r.get('ok') and 'switched off' in (r.get('error') or ''), f"sending to an ended chat explains what happened ({r.get('error')})")
        n_before = len(bot_msgs(l_id))
        frame.locator('text=Start a new chat').click()
        check(wait_until(lambda: state()['bots'][l_id]['status'] == 'connected', 12), 'Lumen: a new chat on the site reconnects by itself')
        check(any("I'm Lumi" in m['text'] for m in bot_msgs(l_id)[n_before:]), 'Lumen: the new chat greeting is captured')

        # --- 10. a chat frame from a site Switchboard isn't allowed into yet ---
        blocked = ctx.new_page()
        blocked.goto(f'{BASE}/lumen.html?open&frame={BLOCKED_FRAME}')
        time.sleep(2)
        r = cmd('bot:connect', tabId=tab_id('frame=http'), name='Lumen 2')
        check(r.get('ok') and r.get('mode') == 'needs-frame' and r.get('frameOrigin') == BLOCKED_FRAME,
              f'a chat in a frame from an unallowed site is named, so you can allow it ({r})')
        blocked_bot = r.get('botId')
        r = cmd('bot:connect', tabId=tab_id('frame=http'), repick=True)
        blocked.bring_to_front()
        blocked.wait_for_selector('[data-switchboard]', state='attached', timeout=5000)
        click_center(blocked, '#lumen-chat-frame')
        check(wait_until(lambda: (state()['picker'] or {}).get('blockedFrame') == BLOCKED_FRAME, 3),
              'during setup, clicking a frame Switchboard cannot see asks for access to it')
        check(panel.is_visible('#allowFrameBtn') and 'chat.lumen.test' in panel.text_content('#allowFrameBtn'),
              'the panel offers an "Allow chat.lumen.test" button')
        cmd('picker:cancel')
        cmd('bot:disconnect', botId=blocked_bot)
        blocked.close()

        # --- 11. fill-only mode: fills but does not press send ---
        panel.bring_to_front()
        panel.evaluate("chrome.storage.local.set({ settings: { fillOnly: true } })")
        time.sleep(0.2)
        count_before = north.locator('.msg.user').count()
        ui_send(n_id, 'Can I keep my number?')
        time.sleep(0.8)
        check(north.locator('.msg.user').count() == count_before and north.input_value('#input') == 'Can I keep my number?',
              'fill-only mode fills the box without sending')
        north.click('#send')  # you press Send on the site
        time.sleep(4.5)
        check(any('keep your number' in m['text'] for m in bot_msgs(n_id)), 'reply captured after you send on the site')
        panel.evaluate("chrome.storage.local.set({ settings: { fillOnly: false } })")

        # --- 12. closing a tab marks it closed ---
        north.close()
        time.sleep(0.5)
        check(state()['bots'][n_id]['status'] == 'closed', 'closing a tab marks that bot as closed')

        # --- 13. pointing at a chat inside a cross-origin frame yourself ---
        # (Done last: it replaces the saved setup for the demo site, which all demo pages share.)
        r = cmd('bot:connect', tabId=l_tab, repick=True)
        check(r.get('mode') == 'picking', 'Lumen: Set up again starts the 3-click setup')
        lumen.bring_to_front()
        frame.locator('[data-switchboard]').first.wait_for(state='attached', timeout=5000)
        click_center(lumen, '#lumen-chat-frame >> internal:control=enter-frame >> #log .entry.bot .text')
        time.sleep(0.5)
        check((state()['picker'] or {}).get('step') == 2, 'Lumen: picked the message list inside the frame')
        click_center(lumen, '#lumen-chat-frame >> internal:control=enter-frame >> #box')
        time.sleep(0.5)
        check((state()['picker'] or {}).get('step') == 3, 'Lumen: picked the message box inside the frame')
        click_center(lumen, '#lumen-chat-frame >> internal:control=enter-frame >> #sendBtn')
        time.sleep(1)
        s = state()
        bot = s['bots'][l_id]
        cfg = s['siteConfigs'].get(f'http://localhost:{PORT}') or {}
        check(bot['status'] == 'connected' and bot['via'] == 'picked' and bot['frameId'] not in (None, 0),
              f"Lumen: connected to the frame you pointed at (status={bot['status']}, frameId={bot.get('frameId')})")
        check(cfg.get('frameOrigin') == f'http://127.0.0.1:{PORT}' and cfg.get('container') == '#log', f'Lumen: setup saved for the frame ({cfg})')
        check(lumen.locator('[data-switchboard]').count() == 0 and frame.locator('[data-switchboard]').count() == 0, 'Lumen: setup overlays removed')
        n_before = len(bot_msgs(l_id))
        cmd('bot:send', botId=l_id, text='Can you beat 4.5%?')
        check(wait_until(lambda: any('4.50%' in m['text'] for m in bot_msgs(l_id)[n_before:]), 15), 'Lumen: replies still captured after pointing at the frame')

        panel.bring_to_front()
        time.sleep(0.3)
        panel.screenshot(path=str(OUT / 'panel-final.png'))
        check(not outside_requests, f'nothing was sent to Anthropic ({outside_requests})')
        check(not errors, 'no page errors' + (': ' + ' | '.join(errors) if errors else ''))
    except Exception as e:  # noqa: BLE001
        failures += 1
        log('ERROR', repr(e))
        import traceback
        traceback.print_exc()
    finally:
        ctx.close()
        server.shutdown()
        log(f'{failures} FAILURE(S)' if failures else 'ALL PASSED')

raise SystemExit(1 if failures else 0)
