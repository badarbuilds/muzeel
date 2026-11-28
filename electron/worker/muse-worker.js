'use strict';

// ReelStudio Muse worker — plain Node, no Electron imports.
//
// Drives the user's real Chrome (dedicated profile, spawned as a plain
// detached process with a remote-debugging port, NO automation flags) and
// talks to it over CDP with playwright-core. The same proven pattern as
// ClipForge.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { STYLES, buildSetupPrompt } = require('./templates');

let playwright = null;
function loadPlaywright() {
  if (playwright) return playwright;
  try {
    playwright = require('playwright-core');
    return playwright;
  } catch (cause) {
    // Packaged builds (v0.9.0+) keep playwright-core OUTSIDE app.asar in
    // resources/pw-core (extraResources), so tiny patch updates only need
    // to replace app.asar. Fall back to that copy before giving up.
    if (process.resourcesPath) {
      try {
        playwright = require(path.join(process.resourcesPath, 'pw-core'));
        return playwright;
      } catch { /* fall through to the friendly error below */ }
    }
    const err = makeError(
      'playwright-core is not installed, so the browser cannot be driven.',
      'PLAYWRIGHT_MISSING'
    );
    err.cause = cause;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Selectors — ALL page selectors live in this one object so the first live
// run on the user's PC can be patched in exactly one place.
// ---------------------------------------------------------------------------
const SELECTORS = {
  composer: [
    'textarea[data-testid="composer"]',
    'textarea[data-testid="chat-input"]',
    'textarea[data-testid="message-input"]',
    '[data-testid="composer"] textarea',
    '[data-testid="chat-composer"]',
    'div[contenteditable="true"][data-testid="composer"]',
    'div[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"][data-placeholder]',
    'textarea[placeholder*="message" i]',
    'textarea[placeholder*="ask" i]',
    'textarea[placeholder*="type" i]',
    'textarea',
    '[role="textbox"]',
  ],
  sendButton: [
    'button[data-testid="send-button"]',
    'button[data-testid="send"]',
    'button[aria-label="Send message"]',
    'button[aria-label="Send"]',
    'button[aria-label*="send" i]',
    'button:has-text("Send")',
    'button[type="submit"]',
  ],
  newChat: [
    'a[data-testid="new-chat"]',
    'button[data-testid="new-chat"]',
    '[data-testid="new-conversation"]',
    'a[aria-label="New chat"]',
    'button[aria-label="New chat"]',
    'a[aria-label="New conversation"]',
    'button[aria-label="New conversation"]',
    'a:has-text("New chat")',
    'button:has-text("New chat")',
    'a:has-text("New conversation")',
    'button:has-text("New conversation")',
  ],
  // v0.5: the preferred New Chat control for starting a fresh chat in the
  // SAME tab. The first two entries are the real Muse DOM (supplied from a
  // live page); the rest are older fallbacks. Note _startNewChat primarily
  // navigates to /thread/new — this list is the click fallback.
  newChatButton: [
    '[data-testid="hatch-chat-compose"]',
    'button[aria-label="New side chat"]',
    '[data-testid="new-chat"]',
    'a[href="/new"]',
    'button[aria-label*="New chat" i]',
    'a[href="/"]',
  ],
  stopGenerating: [
    'button[data-testid="stop-generating"]',
    'button[data-testid="stop-button"]',
    'button[aria-label="Stop generating"]',
    'button[aria-label="Stop response"]',
    'button[aria-label*="stop" i]',
    'button:has-text("Stop generating")',
  ],
  loginButton: [
    'a[data-testid="login-button"]',
    'button[data-testid="login-button"]',
    'a[href*="/login"]',
    'a[href*="/signin"]',
    'a[href*="/sign-in"]',
    'button:has-text("Log in")',
    'a:has-text("Log in")',
    'button:has-text("Sign in")',
    'a:has-text("Sign in")',
    'button:has-text("Login")',
  ],
  videoLink: [
    "a[href$='.mp4']",
    "a[href$='.webm']",
    "a[href$='.mov']",
    "a[href*='.mp4?']",
    "a[href*='.mp4&']",
    "a[download][href*='.mp4']",
    'a[download]',
  ],
  // v0.6: on the real Muse the finished video appears in the chat as a
  // VIDEO ELEMENT — a wrapper carrying data-hatch-video-wrapper around a
  // <video> whose src is a blob: URL — not as a download link. The plain
  // 'video' fallback keeps the check working if the wrapper markup shifts.
  videoEl: [
    '[data-hatch-video-wrapper] video',
    'video[data-hatch-video-src]',
    'video',
  ],
};

// Text fragments that mean "you are looking at a login wall".
const LOGIN_WALL_PHRASES = [
  'log in to continue',
  'sign in to continue',
  'you must log in',
  'you need to log in',
  'please log in',
  'log in to your account',
  'sign in to your account',
];

function makeError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// Infrastructure failures: the page, context or browser itself is gone
// (or the session died). Unlike a per-item failure, these abort the
// whole operation — retrying the next item would fail identically.
function isInfraError(err) {
  if (!err) return false;
  if (err.code === 'NEEDS_LOGIN' || err.code === 'CHROME_UNREACHABLE' || err.code === 'PAGE_CLOSED') return true;
  const msg = err.message || '';
  return /target.*closed|page.*closed|context.*closed|browser.*closed|has been closed|browser.*disconnect|not connected/i.test(msg);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function countOccurrences(haystack, needle) {
  if (!haystack || !needle) return 0;
  return haystack.split(needle).length - 1;
}

// A URL the browser has settled on for an open chat: /thread/<id> on the
// real Muse (anything but the /thread/new composer route), or the older
// /chat/<id> shape, kept for safety.
function isSettledChatUrl(url) {
  if (!url) return false;
  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  if (pathname === '/thread/new') return false;
  return /^\/thread\/[^/]+/.test(pathname) || /^\/chat\/[^/]+/.test(pathname);
}

// ---------------------------------------------------------------------------
// findChrome
// ---------------------------------------------------------------------------
function existing(p) {
  try {
    return p && fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

const CHROME_BASENAME_RE = /^(chrome|chrome\.exe|msedge|msedge\.exe|chromium|chromium-browser|google-chrome.*)$/i;

function findChrome() {
  // An env override is honoured only when it actually names a Chrome /
  // Chromium / Edge executable — never an arbitrary binary that happens
  // to sit in the variable.
  const envPath = process.env.SKILLSTUDIO_CHROME || process.env.CHROME_PATH;
  if (envPath && CHROME_BASENAME_RE.test(path.basename(envPath))) {
    const fromEnv = existing(envPath);
    if (fromEnv) return fromEnv;
  }

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const candidates = [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      // Edge as a last resort — it is Chromium and speaks CDP the same way.
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    for (const c of candidates) if (existing(c)) return c;
    return null;
  }

  if (process.platform === 'darwin') {
    return existing('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  }

  // linux
  const puppeteerRoot = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
  try {
    const versions = fs.readdirSync(puppeteerRoot).sort();
    for (let i = versions.length - 1; i >= 0; i--) {
      const candidate = path.join(puppeteerRoot, versions[i], 'chrome-linux64', 'chrome');
      if (existing(candidate)) return candidate;
    }
  } catch { /* not installed there */ }
  for (const c of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existing(c)) return c;
  }
  return null;
}

// ---------------------------------------------------------------------------
// MuseWorker
// ---------------------------------------------------------------------------
class MuseWorker {
  constructor({ profileDir, videosDir, baseUrl, port, chromePath, onProgress } = {}) {
    this.profileDir = profileDir;
    this.videosDir = videosDir;
    this.baseUrl = baseUrl || 'https://muse.ai/';
    this.port = port || 9556;
    this.chromePath = chromePath || null;
    this.onProgress = typeof onProgress === 'function' ? onProgress : null;

    this._browser = null;      // playwright CDP browser handle
    this._context = null;
    this._chromeProc = null;   // spawned Chrome child process
    this._launchCount = 0;     // how many times Chrome was actually spawned
    this._openedPages = new Set();
    this._ensurePromise = null; // serializes _ensureChrome calls
    // v0.4 ONE TAB design: the worker owns a single page. Every operation
    // that drives that page runs through _tabChain, and active jobs are
    // tracked by the single monitor loop instead of owning pages.
    this._tabChain = Promise.resolve();
    this._trackers = new Set();
    this._monitorRunning = false;
  }

  _origin() {
    try {
      return new URL(this.baseUrl).origin;
    } catch {
      return this.baseUrl;
    }
  }

  _wantHeadless() {
    return process.env.SKILLSTUDIO_HEADLESS === '1'
      || (process.platform === 'linux' && process.env.SKILLSTUDIO_TEST === '1');
  }

  // Serialized wrapper: only one caller may run the launch/connect dance
  // at a time; the rest wait for it and then re-check.
  //
  // v0.5: there is exactly ONE Chrome per worker, launched once and never
  // restarted. The v0.4 design relaunched Chrome whenever the "mode"
  // changed (visible login window vs hidden background window) — that
  // closed the login window while the user was still signing in and could
  // leave two browsers open. Now the single instance always starts parked
  // off-screen, and waitForLogin merely MOVES that same window on-screen
  // (see _moveWindow) and back again afterwards.
  async _ensureChrome() {
    if (this._ensurePromise) {
      try { await this._ensurePromise; } catch { /* fall through and retry */ }
    }
    const run = this._ensureChromeInner();
    this._ensurePromise = run;
    try {
      await run;
    } finally {
      if (this._ensurePromise === run) this._ensurePromise = null;
    }
  }

  async _ensureChromeInner() {
    if (this._browser) {
      try {
        if (this._browser.isConnected()) return;
      } catch { /* fall through and reconnect */ }
      this._browser = null;
      this._context = null;
    }

    const chromePath = this.chromePath || findChrome();
    if (!chromePath) {
      throw makeError('Google Chrome could not be found on this computer.', 'CHROME_NOT_FOUND');
    }
    this.chromePath = chromePath;

    const endpoint = `http://127.0.0.1:${this.port}`;
    const procAlive = this._chromeProc && !this._chromeProc.killed && this._chromeProc.exitCode === null;
    if (!procAlive) {
      // Before spawning a new Chrome, give an already-running one on
      // this port one quick chance to answer — a previous Chrome may
      // have outlived its worker (or the process handle was lost), and
      // adopting it beats launching a second browser on the profile.
      try {
        const { chromium } = loadPlaywright();
        const adopted = await chromium.connectOverCDP(endpoint, { timeout: 2000 });
        if (adopted) {
          this._browser = adopted;
          this._context = this._browser.contexts()[0] || (await this._browser.newContext());
          return;
        }
      } catch { /* nothing answering — spawn below */ }
      if (this.profileDir) fs.mkdirSync(this.profileDir, { recursive: true });
      const args = [
        `--remote-debugging-port=${this.port}`,
        `--user-data-dir=${this.profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
      ];
      const headless = this._wantHeadless();
      // Lightweight flags: less CPU/RAM/network noise while Muse works.
      const LIGHT_FLAGS = [
        '--mute-audio',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-features=Translate,MediaRouter',
      ];
      if (headless) {
        args.push('--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,900', ...LIGHT_FLAGS);
      } else {
        // A real window (NOT headless — downloads and the signed-in
        // session behave exactly like a normal browser), parked far
        // off-screen so the user never sees it until waitForLogin moves
        // this same window on-screen for sign-in.
        args.push('--window-position=-32000,-32000', '--window-size=900,700', ...LIGHT_FLAGS);
      }
      args.push(this.baseUrl);
      this._launchCount += 1;
      this._chromeProc = spawn(chromePath, args, { detached: true, stdio: 'ignore' });
      this._chromeProc.on('error', () => {});
      if (this._chromeProc.unref) this._chromeProc.unref();
    }

    const { chromium } = loadPlaywright();
    const deadline = Date.now() + 20000;
    let lastErr = null;
    while (Date.now() < deadline) {
      try {
        this._browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
        break;
      } catch (err) {
        lastErr = err;
        await sleep(500);
      }
    }
    if (!this._browser) {
      throw makeError(
        'The browser could not be reached. Please try again.',
        'CHROME_UNREACHABLE'
      );
    }
    this._context = this._browser.contexts()[0] || (await this._browser.newContext());
  }

  // v0.4: THE page. The worker owns exactly one tab per account; every
  // unit of work shares it (see _runTabOp) instead of opening new tabs —
  // the v0.3 one-tab-per-job design ate the user's RAM.
  async _getPage() {
    const origin = this._origin();
    const pages = this._context.pages();
    for (const p of pages) {
      try {
        if (p.url() && p.url().startsWith(origin)) return p;
      } catch { /* ignore */ }
    }
    if (pages.length) return pages[0];
    const page = await this._context.newPage();
    this._openedPages.add(page);
    return page;
  }

  // Every operation that drives the one tab (job submits, monitor checks,
  // session checks) runs through this chain, so two operations can never
  // touch the page at the same time.
  _runTabOp(fn) {
    const op = this._tabChain.then(fn, fn);
    this._tabChain = op.then(() => {}, () => {});
    return op;
  }

  // Move THE worker's one Chrome window by talking to the browser over
  // CDP: resolve the window that owns this page's target, then set its
  // bounds. Used by waitForLogin to bring the (single, already-running)
  // window on-screen for sign-in and park it off-screen again afterwards
  // — no relaunch, no second window, ever. Every failure here is
  // non-fatal: worst case the window simply stays where it was.
  async _moveWindow(page, bounds) {
    let session = null;
    try {
      if (!this._context || !page) return;
      session = await this._context.newCDPSession(page);
      const { windowId } = await session.send('Browser.getWindowForTarget');
      if (windowId === undefined || windowId === null) return;
      await session.send('Browser.setWindowBounds', { windowId, bounds });
    } catch { /* non-fatal: the window stays wherever it is */ }
    try { if (session) await session.detach(); } catch { /* ignore */ }
  }

  async _moveWindowOnScreen(page) {
    await this._moveWindow(page, {
      windowState: 'normal', left: 60, top: 60, width: 1100, height: 800,
    });
    try { await page.bringToFront(); } catch { /* non-fatal */ }
  }

  async _moveWindowOffScreen(page) {
    await this._moveWindow(page, {
      windowState: 'normal', left: -32000, top: -32000, width: 900, height: 700,
    });
  }

  // Start a fresh chat in the ONE tab. v0.5 primary route: navigate
  // straight to the app's new-chat URL (https://muse.ai/thread/new) —
  // the route the real Muse uses. Fallback: click the New Chat control
  // when one is on the page, else reload the app root (which is itself a
  // fresh chat). Never opens another tab.
  async _startNewChat(page) {
    const newChatUrl = new URL('thread/new', this.baseUrl).toString();
    let navigated = false;
    try {
      await page.goto(newChatUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      navigated = Boolean(page.url() && page.url().startsWith(this._origin()));
    } catch { /* fall through to the click fallback */ }
    if (navigated) {
      await sleep(800);
      return;
    }
    if (!page.url() || !page.url().startsWith(this._origin())) {
      await page.goto(this.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await sleep(800);
    }
    const control = (await this._firstVisible(page, SELECTORS.newChatButton))
      || (await this._firstVisible(page, SELECTORS.newChat));
    if (control) {
      await control.click().catch(() => {});
      await sleep(800);
      return;
    }
    await page.goto(this.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await sleep(800);
  }

  // After a submit, wait until the page URL settles on a chat URL (or ~8s)
  // and return the URL the new chat lives at, so the monitor can find its
  // way back to it later.
  async _waitForChatUrl(page) {
    const deadline = Date.now() + 8000;
    let last = page.url();
    let stable = 0;
    while (Date.now() < deadline) {
      await sleep(400);
      const url = page.url();
      if (url === last) {
        stable += 1;
        if (isSettledChatUrl(url) && stable >= 2) break;
      } else {
        last = url;
        stable = 0;
      }
    }
    return page.url();
  }

  async _firstVisible(page, selectors) {
    for (const sel of selectors) {
      try {
        const loc = page.locator(sel).first();
        if ((await loc.count()) > 0 && (await loc.isVisible({ timeout: 400 }).catch(() => false))) return loc;
      } catch { /* try next selector */ }
    }
    return null;
  }

  async _anyPresent(page, selectors) {
    for (const sel of selectors) {
      try {
        const loc = page.locator(sel).first();
        if ((await loc.count()) > 0 && (await loc.isVisible({ timeout: 400 }).catch(() => false))) return true;
      } catch { /* try next selector */ }
    }
    return false;
  }

  // True when a URL is an authentication / identity-provider location:
  // a known IdP host, any host starting with "auth", or a /login /
  // /signin path on a foreign origin. While the browser sits on such a
  // page the user is mid-sign-in — the worker must never navigate it
  // away (that would destroy the sign-in flow).
  _isAuthUrl(url) {
    if (!url) return false;
    let u;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    const host = u.hostname.toLowerCase();
    const pathname = u.pathname.toLowerCase();
    if (host === 'accounts.google.com' || host.endsWith('.google.com')) return true;
    if (host === 'login.microsoftonline.com') return true;
    if (host === 'github.com' && pathname.startsWith('/login')) return true;
    if (host.startsWith('auth')) return true;
    if (u.origin !== this._origin() && /\/(login|signin|sign-in)(\/|$)/.test(pathname)) return true;
    return false;
  }

  async _pageText(page) {
    try {
      return await page.evaluate(() => (document.body ? document.body.innerText || '' : ''));
    } catch {
      return '';
    }
  }

  // FAIL CLOSED: a page only counts as connected when the composer is
  // actually present AND nothing about the page looks like a login
  // wall — no login path, no login-wall phrase, no login button. Any
  // doubt means "not connected", with the reason named.
  async _sessionOnPage(page) {
    let url = '';
    try { url = page.url() || ''; } catch { /* ignore */ }
    let pathname = '';
    try { pathname = new URL(url).pathname; } catch { pathname = url; }
    const onLoginPath = /\/(login|signin|sign-in)(\/|$)/i.test(pathname) || this._isAuthUrl(url);
    const composer = await this._anyPresent(page, SELECTORS.composer);
    const loginButton = await this._anyPresent(page, SELECTORS.loginButton);
    const text = (await this._pageText(page)).toLowerCase();
    const wallPhrase = LOGIN_WALL_PHRASES.some((p) => text.includes(p));
    if (composer && !onLoginPath && !wallPhrase && !loginButton) {
      return { connected: true, reason: 'Connected to Muse' };
    }
    let reason = 'Not signed in to Muse yet';
    if (onLoginPath) reason = 'Not signed in to Muse yet (login page)';
    else if (wallPhrase) reason = 'Not signed in to Muse yet (login wall)';
    else if (loginButton) reason = 'Not signed in to Muse yet (login button shown)';
    else if (!composer) reason = 'Not signed in to Muse yet (no composer found)';
    return { connected: false, reason };
  }

  async checkSession(opts = {}) {
    const noNavigate = Boolean(opts && opts.noNavigate);
    return this._runTabOp(async () => {
      await this._ensureChrome();
      const page = await this._getPage();
      try {
        const current = page.url() || '';
        // Never navigate away from an auth/IdP page (the user may be
        // mid-sign-in there), and never navigate at all when the
        // caller asked for a passive check.
        if (!noNavigate && !this._isAuthUrl(current)
          && (!current || !current.startsWith(this._origin()))) {
          await page.goto(this.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        }
      } catch { /* evaluate on whatever loaded */ }
      await sleep(1200);
      return this._sessionOnPage(page);
    });
  }

  async waitForLogin({ timeoutMs = 10 * 60 * 1000, onTick } = {}) {
    // v0.5: sign-in happens in the worker's ONE Chrome window. The window
    // (launched parked off-screen) is MOVED on-screen and brought to the
    // front; the user signs in there; when the wait ends — signed in or
    // timed out — the SAME window is moved back off-screen. The browser
    // is never closed, killed or relaunched here, whatever happens: the
    // user may still be mid-sign-in, and the session must survive.
    await this._ensureChrome();
    const page = await this._getPage();
    await this._moveWindowOnScreen(page);
    try {
      let deadline = Date.now() + timeoutMs;
      let extensions = 0;
      let last = { connected: false, reason: 'Not signed in to Muse yet' };
      while (true) {
        // Passive checks only: polling for login must never navigate
        // the sign-in page away from under the user.
        last = await this.checkSession({ noNavigate: true }).catch(() => last);
        if (typeof onTick === 'function') {
          try { onTick(last); } catch { /* ignore */ }
        }
        if (last.connected) return last;
        if (Date.now() >= deadline) {
          // The user is still on an auth/IdP page — they are mid
          // sign-in (often a slow OAuth round-trip). Give them more
          // time instead of parking the window away from them.
          let current = '';
          try { current = page.url() || ''; } catch { /* ignore */ }
          if (extensions < 3 && this._isAuthUrl(current)) {
            extensions += 1;
            deadline += 2 * 60 * 1000;
          } else {
            break;
          }
        }
        await sleep(2000);
      }
      return last;
    } finally {
      await this._moveWindowOffScreen(page);
    }
  }

  async applyCookies(cookieArray) {
    await this._ensureChrome();
    const arr = Array.isArray(cookieArray) ? cookieArray : [];
    // Cookies are applied ONE BY ONE: a single bad cookie must not take
    // the whole batch down with it. The domain is always forced to the
    // app's own host and the path to '/' — a cookie's stored url/domain
    // is never trusted to place it somewhere else.
    let domain = '.muse.ai';
    try { domain = `.${new URL(this.baseUrl).hostname}`; } catch { /* keep default */ }
    let applied = 0;
    let failed = 0;
    for (const c of arr) {
      if (!c || !c.name) { failed += 1; continue; }
      const out = {
        name: String(c.name),
        value: c.value === undefined || c.value === null ? '' : String(c.value),
        domain,
        path: '/',
      };
      if (c.expires !== undefined && c.expires !== null && Number(c.expires) > 0) {
        let exp = Number(c.expires);
        if (exp > 1e11) exp = exp / 1000; // milliseconds, not seconds
        out.expires = Math.floor(exp);
      }
      if (c.httpOnly !== undefined) out.httpOnly = Boolean(c.httpOnly);
      if (c.secure !== undefined) out.secure = Boolean(c.secure);
      const sameSite = c.sameSite || c.samesite;
      if (sameSite) {
        const v = String(sameSite).toLowerCase();
        if (v === 'strict') out.sameSite = 'Strict';
        else if (v === 'lax') out.sameSite = 'Lax';
        else if (v === 'none' || v === 'no_restriction') out.sameSite = 'None';
      }
      if (out.sameSite === 'None') out.secure = true;
      try {
        await this._context.addCookies([out]);
        applied += 1;
      } catch {
        failed += 1;
      }
    }
    return { applied, failed };
  }

  async _collectVideoLinks(page) {
    try {
      return await page.evaluate(() => {
        const out = [];
        const seen = new Set();
        document.querySelectorAll('a[href]').forEach((a) => {
          const href = a.href || '';
          if (/\.(mp4|webm|mov)(\?|#|$)/i.test(href) && !seen.has(href)) {
            seen.add(href);
            out.push(href);
          }
        });
        return out;
      });
    } catch {
      return [];
    }
  }

  // v0.6: the source URL of the finished video's <video> element, or ''.
  // The first selector (in SELECTORS.videoEl order) that matches an
  // element with a usable src wins; when several elements match it, the
  // LAST one is the newest message's video. el.src / el.currentSrc are
  // absolute URLs (a blob: URL stays a blob: URL — it can only be fetched
  // from inside this page, which is exactly what _downloadVideo does).
  async _collectVideoSrc(page) {
    try {
      return await page.evaluate((selectors) => {
        for (const sel of selectors) {
          let els;
          try { els = document.querySelectorAll(sel); } catch { continue; }
          let found = '';
          els.forEach((el) => {
            const src = el.currentSrc || el.src || el.getAttribute('data-hatch-video-src') || '';
            if (src) found = src;
          });
          if (found) return found;
        }
        return '';
      }, SELECTORS.videoEl);
    } catch {
      return '';
    }
  }

  // Download URLs are allowlisted before anything is fetched: blob:
  // URLs (the finished video element's own URL) and https: URLs on
  // public hosts — plus, so the app can save videos it serves itself,
  // URLs on the app's own origin. http:, file:, data: and javascript:
  // URLs, and https: URLs pointing at private/loopback addresses, are
  // all rejected: a page must never be able to aim this fetch at the
  // user's LAN or local files.
  _assertDownloadUrlAllowed(url) {
    const raw = String(url || '');
    if (/^blob:/i.test(raw)) return;
    let u;
    try {
      u = new URL(raw);
    } catch {
      throw makeError('The video address could not be understood.', 'DOWNLOAD_BLOCKED');
    }
    try {
      if (u.origin === this._origin()) return;
    } catch { /* fall through to the strict checks */ }
    if (u.protocol !== 'https:') {
      throw makeError('Only secure video addresses can be downloaded.', 'DOWNLOAD_BLOCKED');
    }
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    const isPrivate = host === 'localhost' || host.endsWith('.localhost')
      || host === '::1' || host === '0.0.0.0'
      || (ipv4 && (
        Number(ipv4[1]) === 10 || Number(ipv4[1]) === 127 || Number(ipv4[1]) === 0
        || (Number(ipv4[1]) === 172 && Number(ipv4[2]) >= 16 && Number(ipv4[2]) <= 31)
        || (Number(ipv4[1]) === 192 && Number(ipv4[2]) === 168)
        || (Number(ipv4[1]) === 169 && Number(ipv4[2]) === 254)
      ));
    if (isPrivate) {
      throw makeError('That video address points at a private network address.', 'DOWNLOAD_BLOCKED');
    }
  }

  async _downloadVideo(page, url, jobId, isCanceled) {
    // A relative address (e.g. '/fake.mp4' from a link) resolves
    // against the app origin before the allowlist is applied.
    if (!/^[a-z][a-z0-9+.-]*:/i.test(String(url || ''))) {
      try { url = new URL(String(url || ''), this.baseUrl).toString(); } catch { /* allowlist will reject it */ }
    }
    this._assertDownloadUrlAllowed(url);
    // A blob: URL's "pathname" is the wrapped page URL, which carries no
    // extension — anything unparseable or extensionless saves as .mp4.
    let ext = 'mp4';
    try {
      const match = new URL(url).pathname.match(/\.(mp4|webm|mov)$/i);
      if (match) ext = match[1].toLowerCase();
    } catch { /* keep the .mp4 default */ }
    fs.mkdirSync(this.videosDir, { recursive: true });
    const filePath = path.join(this.videosDir, `${jobId}.${ext}`);
    const partPath = `${filePath}.part`;
    const canceled = () => typeof isCanceled === 'function' && isCanceled();
    try {
      // Fetch inside the page so the signed-in session cookies apply,
      // and stash the bytes on a page global. Only the byte SIZE comes
      // back here — the payload itself is streamed out in 1MB slices
      // below, so a large video never has to fit in one evaluate call
      // or one base64 string. The initial fetch gets a 5-minute cap.
      const fetchPromise = page.evaluate(async (u) => {
        const res = await fetch(u, { credentials: 'include' });
        if (!res.ok) throw new Error('download failed: ' + res.status);
        const buf = await res.arrayBuffer();
        window.__muzeelDl = buf;
        return buf.byteLength;
      }, url);
      const total = await Promise.race([
        fetchPromise,
        sleep(5 * 60 * 1000).then(() => {
          throw makeError('Downloading the video took too long.', 'DOWNLOAD_TIMEOUT');
        }),
      ]);
      if (!total || !(total > 0)) {
        throw makeError('The downloaded video was empty.', 'NO_VIDEO');
      }
      fs.writeFileSync(partPath, '');
      const SLICE = 1024 * 1024;
      for (let offset = 0; offset < total; offset += SLICE) {
        if (canceled()) {
          throw makeError('This video was canceled.', 'CANCELED');
        }
        const b64 = await page.evaluate(({ off, len }) => {
          const buf = window.__muzeelDl;
          if (!buf) throw new Error('download buffer missing');
          const bytes = new Uint8Array(buf, off, Math.min(len, buf.byteLength - off));
          let bin = '';
          const CHUNK = 0x8000;
          for (let i = 0; i < bytes.length; i += CHUNK) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
          }
          return btoa(bin);
        }, { off: offset, len: SLICE });
        const chunk = Buffer.from(b64, 'base64');
        if (offset === 0 && ext === 'mp4') {
          // An .mp4 must carry the ISO-BMFF 'ftyp' box type at bytes
          // 4-8 — anything else is not the video it claims to be.
          if (chunk.length < 8 || chunk.toString('ascii', 4, 8) !== 'ftyp') {
            throw makeError('The downloaded file is not a valid MP4 video.', 'INVALID_VIDEO');
          }
        }
        fs.appendFileSync(partPath, chunk);
      }
      if (canceled()) {
        throw makeError('This video was canceled.', 'CANCELED');
      }
      const written = fs.statSync(partPath).size;
      if (!(written > 0) || written !== total) {
        throw makeError('The downloaded video was incomplete.', 'NO_VIDEO');
      }
      fs.renameSync(partPath, filePath);
      try { await page.evaluate(() => { window.__muzeelDl = null; }); } catch { /* ignore */ }
      return filePath;
    } catch (err) {
      try { fs.unlinkSync(partPath); } catch { /* ignore */ }
      throw err;
    }
  }

  // Read back what is actually in the composer element (a textarea's
  // value, or a contenteditable's text). Returns null when the content
  // cannot be read at all — callers treat that as "unverifiable", not
  // as a mismatch.
  async _readComposer(composer) {
    try {
      const value = await composer.evaluate((el) => {
        if (el.value !== undefined && el.value !== null) return String(el.value);
        return String(el.innerText || el.textContent || '');
      });
      return value === undefined || value === null ? null : String(value);
    } catch {
      return null;
    }
  }

  _fillMatches(content, promptText) {
    if (content === null) return true; // unreadable — cannot verify
    const want = String(promptText || '').trim();
    const got = String(content).trim();
    if (got.length < Math.floor(want.length * 0.9)) return false;
    if (want.length > 0 && got.slice(0, 80) !== want.slice(0, 80)) return false;
    return true;
  }

  async _clearComposer(page, composer) {
    try { await composer.fill(''); } catch { /* try keys below */ }
    const content = await this._readComposer(composer);
    if (content && content.length) {
      try { await composer.click(); } catch { /* ignore */ }
      try { await page.keyboard.press('Control+A'); } catch { /* ignore */ }
      try { await page.keyboard.press('Backspace'); } catch { /* ignore */ }
    }
  }

  // Fill the composer and PROVE the prompt landed: read the content
  // back and compare it with what was meant to go in. insertText is
  // tried first (as before); on a mismatch the composer is cleared and
  // the other method gets exactly one attempt. Still wrong after that
  // is a hard failure — submitting a truncated or empty prompt would
  // silently waste a whole job.
  async _fillComposerVerified(page, composer, promptText) {
    let usedMethod = null;
    try {
      await page.keyboard.insertText(promptText);
      usedMethod = 'insert';
    } catch { /* fall back to fill() below */ }
    if (!usedMethod) {
      await composer.fill(promptText);
      usedMethod = 'fill';
    }
    if (this._fillMatches(await this._readComposer(composer), promptText)) return;
    const other = usedMethod === 'insert' ? 'fill' : 'insert';
    await this._clearComposer(page, composer);
    if (other === 'fill') {
      await composer.fill(promptText);
    } else {
      await page.keyboard.insertText(promptText);
    }
    if (this._fillMatches(await this._readComposer(composer), promptText)) return;
    throw makeError('The message could not be typed into Muse properly. Please try again.', 'FILL_FAILED');
  }

  // After a submit attempt, the chat counts as submitted when its URL
  // has settled on a chat URL, or when the composer no longer holds the
  // prompt (it was consumed by the send).
  async _waitSubmitted(page, promptText, timeoutMs) {
    const probe = String(promptText || '').trim().slice(0, 80);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try { if (isSettledChatUrl(page.url())) return true; } catch { /* keep polling */ }
      const composer = await this._firstVisible(page, SELECTORS.composer);
      if (composer) {
        const content = await this._readComposer(composer);
        if (content !== null && probe && !content.includes(probe)) return true;
      }
      await sleep(300);
    }
    try { return isSettledChatUrl(page.url()); } catch { return false; }
  }

  // Click Send (or press Enter when there is no button) and PROVE the
  // message actually went. An Enter that did not submit gets one
  // Control+Enter attempt; a prompt still sitting in the composer
  // after that is a hard failure, not a silently "working" job.
  async _sendAndVerify(page, promptText) {
    const sendBtn = await this._firstVisible(page, SELECTORS.sendButton);
    let usedEnter = false;
    if (sendBtn) {
      await sendBtn.click();
    } else {
      await page.keyboard.press('Enter');
      usedEnter = true;
    }
    if (await this._waitSubmitted(page, promptText, 8000)) return;
    if (usedEnter) {
      try { await page.keyboard.press('Control+Enter'); } catch { /* ignore */ }
      if (await this._waitSubmitted(page, promptText, 4000)) return;
    }
    throw makeError('Muse did not accept the message. Please try again.', 'SEND_UNCONFIRMED');
  }

  // -------------------------------------------------------------------------
  // Jobs — ONE TAB: submit fast, then monitor by cycling.
  //
  // runJob keeps its signature and returns a promise, but internally it
  // only registers a tracker with the worker's single monitor loop:
  //   SUBMIT phase (one tracker at a time, serialized in the one tab):
  //     fresh chat, fill + submit, wait for the URL to settle on the chat
  //     URL, record chatUrl + baseline VIDEO_READY count. Stage 'working'.
  //   MONITOR phase: the loop cycles the active trackers — goto the
  //     tracker's chatUrl, and the job is complete when a finished
  //     <video> element shows up in the chat (the real Muse presents
  //     the video that way, as a blob: element, not a link), or when
  //     VIDEO_READY shows beyond the baseline with a downloadable .mp4
  //     link; either way the file is downloaded (in-page fetch, as
  //     before) and the promise resolves { filePath }. Muse keeps
  //     generating
  //     server-side while the tab is off visiting other chats, so several
  //     runJob promises progress together through the single tab.
  // -------------------------------------------------------------------------
  async runJob(job, promptText, { onProgress, isCanceled, jobTimeoutMs, pollIntervalMs } = {}) {
    const report = (status, progress, stageLabel) => {
      const payload = { status, progress, stageLabel };
      if (typeof onProgress === 'function') { try { onProgress(payload); } catch { /* ignore */ } }
      if (this.onProgress) { try { this.onProgress(payload); } catch { /* ignore */ } }
    };
    const timeoutMs = jobTimeoutMs || (job && (job.jobTimeoutMs || job.timeoutMs)) || 25 * 60 * 1000;
    report('sending', 5, 'Sending to Muse');
    return new Promise((resolve, reject) => {
      const tracker = {
        job,
        promptText,
        report,
        isCanceled: typeof isCanceled === 'function' ? isCanceled : () => false,
        timeoutMs,
        pollMs: pollIntervalMs || (job && job.pollIntervalMs) || 5000,
        state: 'queued', // queued -> working -> settled
        createdAt: Date.now(),
        chatUrl: null,
        baseline: countOccurrences(promptText, 'VIDEO_READY'),
        baselineSrcs: new Set(),
        baselineLinks: new Set(),
        downloadAttempts: 0,
        _candidateSrc: null,
        _candidateCount: 0,
        submittedAt: 0,
        progress: 15,
        stopAbsentPolls: 0,
        loginWallPolls: 0,
        settled: false,
        resolve,
        reject,
      };
      this._trackers.add(tracker);
      this._runTabOp(() => this._submitTracker(tracker)).catch(() => {});
      this._ensureMonitor();
    });
  }

  _settleTracker(tracker, err, result) {
    if (tracker.settled) return;
    tracker.settled = true;
    tracker.state = 'settled';
    this._trackers.delete(tracker);
    if (err) tracker.reject(err);
    else tracker.resolve(result);
  }

  async _submitTracker(tracker) {
    try {
      if (tracker.settled) return;
      if (tracker.isCanceled()) throw makeError('This video was canceled.', 'CANCELED');
      await this._ensureChrome();
      const page = await this._getPage();
      if (!page.url() || !page.url().startsWith(this._origin())) {
        await page.goto(this.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await sleep(800);
      }
      const session = await this._sessionOnPage(page);
      if (!session.connected) {
        throw makeError('Your Muse session needs you to sign in again.', 'NEEDS_LOGIN');
      }
      await this._startNewChat(page);
      if (tracker.isCanceled()) throw makeError('This video was canceled.', 'CANCELED');

      // Baseline for completion detection, captured in the fresh chat
      // BEFORE our prompt goes in: whatever video src / download links
      // are already here (a reused chat's earlier results) can never
      // count as THIS job's finished video.
      try {
        const curSrc = await this._collectVideoSrc(page);
        tracker.baselineSrcs = new Set(curSrc ? [curSrc] : []);
      } catch { tracker.baselineSrcs = new Set(); }
      try {
        const curLinks = await this._collectVideoLinks(page);
        tracker.baselineLinks = new Set(Array.isArray(curLinks) ? curLinks : []);
      } catch { tracker.baselineLinks = new Set(); }

      const composer = await this._firstVisible(page, SELECTORS.composer);
      if (!composer) {
        throw makeError('Muse could not be reached properly. Please try again in a moment.', 'NO_COMPOSER');
      }
      tracker.report('sending', 10, 'Sending to Muse');
      await composer.click().catch(() => {});
      await this._fillComposerVerified(page, composer, tracker.promptText);
      await sleep(300);
      await this._sendAndVerify(page, tracker.promptText);
      tracker.submittedAt = Date.now();
      tracker.chatUrl = await this._waitForChatUrl(page);
      tracker.state = 'working';
      tracker.report('working', 15, 'Muse is working on your video');
    } catch (err) {
      this._settleTracker(tracker, err);
    }
  }

  _ensureMonitor() {
    if (this._monitorRunning) return;
    this._monitorRunning = true;
    (async () => {
      try {
        await this._monitorLoop();
      } catch { /* the loop must never take the worker down */ }
      this._monitorRunning = false;
      // A tracker registered in the same instant the loop drained is not
      // lost: restart the loop for it.
      if (this._trackers.size > 0) this._ensureMonitor();
    })();
  }

  async _monitorLoop() {
    while (this._trackers.size > 0) {
      const trackers = [...this._trackers].filter((t) => !t.settled);
      if (!trackers.length) break;
      let cycleMs = 5000;
      for (const t of trackers) cycleMs = Math.min(cycleMs, t.pollMs || 5000);
      cycleMs = Math.max(200, cycleMs);
      for (const tracker of trackers) {
        if (tracker.settled) continue;
        // Queued trackers are not exempt from cancel/timeout: a job
        // whose submit never gets the tab must not hang forever.
        if (tracker.isCanceled()) {
          this._settleTracker(tracker, makeError('This video was canceled.', 'CANCELED'));
          continue;
        }
        if (tracker.state === 'queued') {
          if (Date.now() - (tracker.createdAt || Date.now()) > 90 * 1000) {
            this._settleTracker(tracker, makeError('The video could not be sent to Muse in time. Please try again.', 'TIMEOUT'));
          }
          continue;
        }
        if (tracker.state !== 'working') continue;
        if (Date.now() - tracker.submittedAt > tracker.timeoutMs) {
          this._settleTracker(tracker, makeError('Muse took too long to make this video. Please try again.', 'TIMEOUT'));
          continue;
        }
        await this._runTabOp(() => this._checkTracker(tracker)).catch(async (err) => {
          // A closed page/context usually means Chrome went away. Try
          // ONE recovery; if Chrome cannot be reached again, no
          // tracker can ever finish — settle them all honestly.
          const msg = err && err.message ? err.message : '';
          if (/target.*closed|page.*closed|context.*closed|browser.*closed|has been closed|disconnect/i.test(msg)) {
            try {
              await this._ensureChrome();
            } catch {
              for (const t of [...this._trackers]) {
                this._settleTracker(t, makeError('The browser could not be reached. Please try again.', 'CHROME_UNREACHABLE'));
              }
            }
          }
        });
        await sleep(Math.min(1000, cycleMs));
      }
      await sleep(cycleMs);
    }
  }

  async _checkTracker(tracker) {
    if (tracker.settled) return;
    const page = await this._getPage();
    if (tracker.chatUrl && page.url() !== tracker.chatUrl) {
      await page.goto(tracker.chatUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await sleep(600);
    }

    // A signed-out state is the one hard stop; anything else the chat
    // shows (including a usage-limit notice) just keeps waiting until the
    // job timeout. Two consecutive sightings are required, so a transient
    // page state can never kill a job that is still generating.
    const session = await this._sessionOnPage(page);
    if (!session.connected) {
      tracker.loginWallPolls += 1;
      if (tracker.loginWallPolls >= 2) {
        this._settleTracker(tracker, makeError('Your Muse session needs you to sign in again.', 'NEEDS_LOGIN'));
      }
      return;
    }
    tracker.loginWallPolls = 0;

    const text = await this._pageText(page);
    // The user's own message echoes our prompt back into the chat, and the
    // prompt itself contains the marker — so the marker only counts when
    // it appears MORE times than it does in the prompt we sent.
    const links = await this._collectVideoLinks(page);
    const videoSrc = await this._collectVideoSrc(page);
    const stopVisible = await this._anyPresent(page, SELECTORS.stopGenerating);
    tracker.stopAbsentPolls = stopVisible ? 0 : tracker.stopAbsentPolls + 1;

    tracker.progress = Math.min(88, tracker.progress + 3);
    tracker.report('working', tracker.progress, 'Muse is working on your video');

    // v0.6 completion rule (a): a <video> element with a src IS the
    // finished video — on the real Muse that element (a blob: URL inside
    // a data-hatch-video-wrapper) is how a completed video appears, and
    // there may never be a download link or a fresh marker to wait for.
    // v0.7: the src only counts when it is NEW (not in the baseline
    // captured before submit) and STABLE — the same src on two
    // consecutive polls — so a previous chat's leftover video, or a
    // still-swap­ping preview element, can never complete the wrong job.
    const isNewSrc = Boolean(videoSrc) && !(tracker.baselineSrcs && tracker.baselineSrcs.has(videoSrc));
    if (isNewSrc) {
      if (tracker._candidateSrc === videoSrc) {
        tracker._candidateCount = (tracker._candidateCount || 0) + 1;
      } else {
        tracker._candidateSrc = videoSrc;
        tracker._candidateCount = 1;
      }
      if (tracker._candidateCount >= 2) {
        if (await this._downloadAndSettle(tracker, page, videoSrc)) return;
        // A failed download is retried on the next polls — only the
        // third failed attempt settles the job as unsavable.
        tracker.downloadAttempts = (tracker.downloadAttempts || 0) + 1;
        if (tracker.downloadAttempts >= 3) {
          this._settleTracker(tracker, makeError('Your video was made but could not be saved. Please try again.', 'NO_VIDEO'));
        }
        return;
      }
      // Candidate not yet stable — keep waiting (the link rule below
      // may still complete the job in the meantime).
    } else {
      tracker._candidateSrc = null;
      tracker._candidateCount = 0;
    }

    // Completion rule (b), the original one: the VIDEO_READY marker
    // beyond the prompt's own echo (or a settled, no-longer-generating
    // chat) together with a downloadable video link — but only links
    // that were NOT already on the page before this job was submitted.
    const newLinks = links.filter((l) => !(tracker.baselineLinks && tracker.baselineLinks.has(l)));
    if (!newLinks.length) return;
    const readyMarker = countOccurrences(text, 'VIDEO_READY') > tracker.baseline;
    const ready = readyMarker || tracker.stopAbsentPolls >= 2;
    if (!ready) return;

    const sourceUrl = newLinks[newLinks.length - 1];
    if (!(await this._downloadAndSettle(tracker, page, sourceUrl))) {
      tracker.downloadAttempts = (tracker.downloadAttempts || 0) + 1;
      if (tracker.downloadAttempts >= 3) {
        this._settleTracker(tracker, makeError('Your video was made but could not be saved. Please try again.', 'NO_VIDEO'));
      }
    }
  }

  // Download sourceUrl (in-page fetch, so blob: URLs and the signed-in
  // session both work) and settle the tracker with the saved file.
  // Returns false when the transfer failed, leaving the tracker unsettled
  // so the caller can fall back or report the failure itself.
  async _downloadAndSettle(tracker, page, sourceUrl) {
    tracker.report('downloading', 92, 'Saving your video');
    let filePath;
    try {
      filePath = await this._downloadVideo(page, sourceUrl, tracker.job.id, tracker.isCanceled);
    } catch {
      return false;
    }
    tracker.report('downloading', 97, 'Saving your video');
    tracker.report('done', 100, 'Video ready');
    this._settleTracker(tracker, null, { filePath, sourceUrl });
    return true;
  }

  // -------------------------------------------------------------------------
  // Skill setup — SEQUENTIAL in the ONE tab. For each style, in
  // order: start a fresh chat in the same tab (New Chat control, else
  // reload the app root), paste the setup prompt, submit, then poll THAT
  // chat until Muse confirms with `SKILL_READY <slug>` (baseline
  // occurrence counting vs the sent prompt) or the style's own 240s
  // budget runs out — then move on to the next style. One tab, one chat
  // at a time: deliberately light on the user's PC. Safe to call
  // repeatedly.
  // -------------------------------------------------------------------------
  async setupSkills({ slugs, onProgress, timeoutMs, pollIntervalMs } = {}) {
    const list = Array.isArray(slugs) && slugs.length
      ? slugs
      : STYLES.map((s) => s.slug);
    const progress = (slug, status) => {
      if (typeof onProgress === 'function') {
        try { onProgress({ slug, status }); } catch { /* ignore */ }
      }
    };
    const perSkillTimeoutMs = timeoutMs || 240 * 1000;
    const pollMs = pollIntervalMs || 4000;

    // Session check, once, up front — on the one page, inside the tab
    // chain so it cannot race a job submit.
    await this._ensureChrome();
    const page = await this._getPage();
    await this._runTabOp(async () => {
      if (!page.url() || !page.url().startsWith(this._origin())) {
        await page.goto(this.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await sleep(800);
      }
      const session = await this._sessionOnPage(page);
      if (!session.connected) {
        throw makeError('Your Muse session needs you to sign in again.', 'NEEDS_LOGIN');
      }
    });

    const results = {};
    for (const slug of list) {
      try {
        results[slug] = await this._setupOneStyle(page, slug, {
          progress, perSkillTimeoutMs, pollMs,
        });
      } catch (err) {
        // Infrastructure failures (the page or browser is gone, or the
        // session died) abort the whole setup — later styles would
        // fail the same way. Anything else is that style's own failure.
        if (isInfraError(err)) throw err;
        progress(slug, 'failed');
        results[slug] = 'failed';
      }
    }
    return results;
  }

  // Teaches one style in a fresh chat on the shared page and waits for
  // its confirmation marker. Emits 'setting' at submit, then 'ready' or
  // 'failed'; returns the same status.
  async _setupOneStyle(page, slug, { progress, perSkillTimeoutMs, pollMs }) {
    const style = STYLES.find((s) => s.slug === slug) || { slug, name: slug };
    const promptText = buildSetupPrompt(style);
    const marker = `SKILL_READY ${slug}`;
    // Baseline marker count, cached ONCE for this style (the prompt we
    // sent echoes the marker back into the chat exactly this many
    // times; only occurrences beyond it are Muse's confirmation).
    const baseline = countOccurrences(promptText, marker);

    // SUBMIT phase — inside the tab chain, so it can never interleave
    // with a job submit or a monitor check on the shared page.
    let chatUrl = null;
    let noComposer = false;
    await this._runTabOp(async () => {
      await this._startNewChat(page);
      const composer = await this._firstVisible(page, SELECTORS.composer);
      if (!composer) {
        noComposer = true;
        return;
      }
      await composer.click().catch(() => {});
      await this._fillComposerVerified(page, composer, promptText);
      await sleep(300);
      await this._sendAndVerify(page, promptText);
      chatUrl = await this._waitForChatUrl(page);
    });
    if (noComposer) {
      progress(slug, 'failed');
      return 'failed';
    }
    progress(slug, 'setting');

    // POLL phase — OUTSIDE the chain (the wait can run for minutes and
    // must not starve other tab work). Each poll is one short chain
    // slice: verify the browser is still alive, get back to this
    // style's chat if the tab wandered, and count the marker.
    const submittedAt = Date.now();
    while (true) {
      if (Date.now() - submittedAt > perSkillTimeoutMs) {
        progress(slug, 'failed');
        return 'failed';
      }
      const count = await this._runTabOp(async () => {
        let closed = false;
        try { closed = page.isClosed(); } catch { closed = true; }
        if (closed) throw makeError('The browser page was closed.', 'PAGE_CLOSED');
        if (!this._browser || !this._browser.isConnected()) {
          throw makeError('The browser connection was lost.', 'CHROME_UNREACHABLE');
        }
        if (chatUrl && page.url() !== chatUrl) {
          await page.goto(chatUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
          await sleep(400);
        }
        return countOccurrences(await this._pageText(page), marker);
      });
      if (count > baseline) {
        progress(slug, 'ready');
        return 'ready';
      }
      await sleep(pollMs);
    }
  }

  async clearSession() {
    // Disconnect support: remove all cookies from the dedicated profile's
    // live context (only when a browser connection already exists).
    if (this._context) {
      try { await this._context.clearCookies(); } catch { /* ignore */ }
    }
  }

  async close() {
    // Any job still being monitored can no longer finish — settle it so
    // its promise never hangs.
    for (const tracker of [...this._trackers]) {
      this._settleTracker(tracker, makeError('This video was canceled.', 'CANCELED'));
    }
    // Disconnect Playwright from Chrome only. The spawned Chrome is the
    // user's own browser window and is left running; we close just the
    // pages this worker opened itself.
    for (const page of this._openedPages) {
      try { await page.close(); } catch { /* ignore */ }
    }
    this._openedPages.clear();
    if (this._browser) {
      try { await this._browser.close(); } catch { /* ignore */ }
      this._browser = null;
      this._context = null;
    }
    // Also stop the Chrome process this worker spawned, so a closed
    // worker never leaves an orphaned browser behind on the profile.
    if (this._chromeProc) {
      try { this._chromeProc.kill(); } catch { /* already gone */ }
      this._chromeProc = null;
    }
  }
}

module.exports = { MuseWorker, SELECTORS, findChrome };
