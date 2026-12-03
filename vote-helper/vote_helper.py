#!/usr/bin/env python3
"""Sky Vote Helper: opens 6b6t's vote pages with your username already filled in.

You solve each captcha and press Vote yourself; this only saves the typing.

    python vote_helper.py

Uses Playwright's browser when it's installed (fills the name in for you).
Without it, it opens the pages in your normal browser and copies your name to
the clipboard so you can paste it.
"""

import json
import re
import threading
import tkinter as tk
import webbrowser
from pathlib import Path
from tkinter import ttk, messagebox

import sys
HERE = Path(sys.executable).resolve().parent if getattr(sys, 'frozen', False) else Path(__file__).resolve().parent
SETTINGS = HERE / 'vote_helper.json'
PROFILE = HERE / 'vote_profile'   # browser profile, keeps cookies between runs

NAME_OK = re.compile(r'^[A-Za-z0-9_]{3,16}$')

SITES = {
    'minecraftservers': {
        'url': 'https://minecraftservers.org/vote/630986',
        'username_sel': '#username',
    },
    'minecraft-mp': {
        'url': 'https://minecraft-mp.com/server/299178/vote/',
        'username_sel': '#nickname',
        'consent_sel': '#accept',
    },
    'minecraft-serverlist': {
        'url': 'https://minecraft-serverlist.com/server/6982/vote',
        'username_sel': 'input[name="mc_username"]',
    },
    'minecraft-buzz': {
        'url': 'https://minecraft.buzz/vote/6b6t',
        'username_sel': 'input[name="username"]',
    },
    'planetminecraft': {
        'url': 'https://www.planetminecraft.com/server/top-minecraft-anarchy-server-in-2024-6b6t-org-1-21-anarchy-pvp-survival-no-rules-no-resets-no-bans/vote/',
        'username_sel': 'input[name="mcname"]',
    },
    'mclike': {
        'url': 'https://mclike.com/vote-192064',
        'username_sel': 'input[name="PlayerCollector[nickname]"]',
    },
    'topminecraftservers': {
        'url': 'https://topminecraftservers.org/vote/24740',
        'username_sel': '#username',
    },
}

# Common "accept cookies" buttons, clicked if present so the form isn't covered
COOKIE_BUTTONS = [
    '[data-cookiefirst-action="accept"]',
    '#onetrust-accept-btn-handler',
    '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
    '#didomi-notice-agree-button',
    '.osano-cm-accept-all',
    'button:has-text("Accept all")',
    'button:has-text("Accept")',
    'button:has-text("I agree")',
]

BANNER_JS = """(name) => {
    let n = document.getElementById('sky-vote-banner');
    if (!n) {
        n = document.createElement('div'); n.id = 'sky-vote-banner';
        Object.assign(n.style, { position: 'fixed', left: '50%', bottom: '16px',
            transform: 'translateX(-50%)', zIndex: 2147483647, background: '#111',
            color: '#fff', border: '2px solid #ff69b4', borderRadius: '10px',
            padding: '10px 16px', font: '15px/1.4 system-ui, sans-serif' });
        document.body.appendChild(n);
    }
    n.textContent = 'Sky Vote Helper: name filled in (' + name + '). Do the captcha and press Vote.';
}"""


def load_settings():
    try:
        return json.loads(SETTINGS.read_text(encoding='utf-8'))
    except Exception:
        return {'username': '', 'names': [], 'sites': list(SITES)}


def save_settings(data):
    try:
        SETTINGS.write_text(json.dumps(data, indent=2), encoding='utf-8')
    except Exception:
        pass


def open_with_playwright(username, sites, log):
    """Open one tab per site and fill in the name. Returns when the browser is closed."""
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        ctx = None
        # Use the browser already on the PC (Edge is on every Windows 10/11), then Chrome
        for channel in ('msedge', 'chrome', None):
            try:
                kw = {'channel': channel} if channel else {}
                ctx = p.chromium.launch_persistent_context(str(PROFILE), headless=False, no_viewport=True, **kw)
                break
            except Exception:
                continue
        if ctx is None:
            raise RuntimeError('no Edge or Chrome found')
        closed = threading.Event()
        ctx.on('close', lambda *_: closed.set())
        first = ctx.pages[0] if ctx.pages else None
        for i, name in enumerate(sites):
            cfg = SITES[name]
            page = first if (i == 0 and first) else ctx.new_page()
            try:
                page.goto(cfg['url'], wait_until='domcontentloaded', timeout=45000)
                for sel in COOKIE_BUTTONS:
                    try:
                        btn = page.locator(sel).first
                        if btn.count() and btn.is_visible():
                            btn.click(timeout=1500)
                            break
                    except Exception:
                        pass
                box = page.locator(cfg['username_sel']).first
                box.wait_for(timeout=20000)
                box.fill(username)
                if cfg.get('consent_sel'):
                    try:
                        page.locator(cfg['consent_sel']).first.check(timeout=2000)
                    except Exception:
                        pass
                box.scroll_into_view_if_needed()
                page.evaluate(BANNER_JS, username)
                log(f'{name}: name filled in, your turn')
            except Exception as e:
                log(f'{name}: opened, fill the name yourself ({type(e).__name__})')
        log('All pages open. Close the browser when you are done.')
        closed.wait()


def open_in_normal_browser(root, username, sites, log):
    root.clipboard_clear()
    root.clipboard_append(username)
    for name in sites:
        webbrowser.open_new_tab(SITES[name]['url'])
        log(f'{name}: opened')
    log(f'"{username}" is copied: paste it (Ctrl+V) into each page, do the captcha, press Vote.')


class App:
    def __init__(self, root):
        self.root = root
        root.title('Sky Vote Helper')
        root.geometry('480x560')
        root.configure(bg='#0e1016')
        s = load_settings()

        style = ttk.Style(root)
        style.theme_use('clam')
        style.configure('.', background='#0e1016', foreground='#e7e9ef')
        style.configure('TCheckbutton', background='#0e1016', foreground='#e7e9ef')
        style.configure('Pink.TButton', background='#ff69b4', foreground='#000', padding=(14, 8))
        style.map('Pink.TButton', background=[('active', '#ff8cc6'), ('disabled', '#444')])

        tk.Label(root, text='Sky Vote Helper', bg='#0e1016', fg='#ff69b4',
                 font=('Segoe UI', 16, 'bold')).pack(anchor='w', padx=16, pady=(14, 0))
        tk.Label(root, text='Fills in your name on each vote page. You do the captcha and press Vote.',
                 bg='#0e1016', fg='#8a92a6', wraplength=420, justify='left').pack(anchor='w', padx=16)

        tk.Label(root, text='Account (your name or one of your builder bots)', bg='#0e1016',
                 fg='#e7e9ef').pack(anchor='w', padx=16, pady=(14, 2))
        self.names = [n for n in s.get('names', []) if NAME_OK.match(n)]
        if s.get('username') and s['username'] not in self.names:
            self.names.insert(0, s['username'])
        row = tk.Frame(root, bg='#0e1016')
        row.pack(fill='x', padx=16)
        self.name = ttk.Combobox(row, values=self.names)
        self.name.set(s.get('username', self.names[0] if self.names else ''))
        self.name.pack(side='left', fill='x', expand=True)
        ttk.Button(row, text='Save', command=self.add_name).pack(side='left', padx=(6, 0))
        ttk.Button(row, text='Remove', command=self.remove_name).pack(side='left', padx=(6, 0))

        tk.Label(root, text='Sites', bg='#0e1016', fg='#e7e9ef').pack(anchor='w', padx=16, pady=(14, 2))
        self.vars = {}
        for name in SITES:
            v = tk.BooleanVar(value=name in s.get('sites', list(SITES)))
            self.vars[name] = v
            ttk.Checkbutton(root, text=name, variable=v).pack(anchor='w', padx=24)

        self.btn = ttk.Button(root, text='Open vote pages', style='Pink.TButton', command=self.start)
        self.btn.pack(fill='x', padx=16, pady=14)

        self.out = tk.Text(root, height=7, bg='#0b0d12', fg='#e7e9ef', bd=0, wrap='word')
        self.out.pack(fill='both', expand=True, padx=16, pady=(0, 14))

    def _save(self):
        save_settings({'username': self.name.get().strip(), 'names': self.names,
                       'sites': [n for n, v in self.vars.items() if v.get()]})

    def add_name(self):
        n = self.name.get().strip()
        if not NAME_OK.match(n):
            messagebox.showerror('Name', 'Type a valid Minecraft name (3-16 letters, digits or _).')
            return
        if n not in self.names:
            self.names.append(n)
            self.name['values'] = self.names
        self._save()

    def remove_name(self):
        n = self.name.get().strip()
        if n in self.names:
            self.names.remove(n)
            self.name['values'] = self.names
            self.name.set(self.names[0] if self.names else '')
        self._save()

    def log(self, msg):
        self.root.after(0, lambda: (self.out.insert('end', msg + '\n'), self.out.see('end')))

    def start(self):
        username = self.name.get().strip()
        if not NAME_OK.match(username):
            messagebox.showerror('Name', 'Type a valid Minecraft name (3-16 letters, digits or _).')
            return
        sites = [n for n, v in self.vars.items() if v.get()]
        if not sites:
            messagebox.showerror('Sites', 'Tick at least one site.')
            return
        if username not in self.names:
            self.names.append(username)
            self.name['values'] = self.names
        self._save()
        self.out.delete('1.0', 'end')

        try:
            import playwright  # noqa: F401
        except ImportError:
            self.log('Playwright is not installed, using your normal browser.')
            open_in_normal_browser(self.root, username, sites, self.log)
            return

        self.btn.state(['disabled'])

        def work():
            try:
                open_with_playwright(username, sites, self.log)
            except Exception as e:
                self.log(f'Browser problem ({e}); opening in your normal browser instead.')
                self.root.after(0, lambda: open_in_normal_browser(self.root, username, sites, self.log))
            finally:
                self.root.after(0, lambda: self.btn.state(['!disabled']))

        threading.Thread(target=work, daemon=True).start()


if __name__ == '__main__':
    root = tk.Tk()
    App(root)
    root.mainloop()
