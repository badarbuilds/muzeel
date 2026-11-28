# ReelStudio CONTRACT — v0.5 (overrides V4 where they conflict)

Drivers (user's live test of v0.4): black cards instead of thumbnails; UI
sizes inconsistent/huge; Create layout unprofessional; the Connect flow
opens browsers that close/m multiply and login never registers; missing
format + duration options; Auto must NOT dump all style guides — prompts
should NAME styles and rely on the skills saved in the account.

## 1. Worker v0.5 — ONE persistent Chrome, real new-chat route

- **Single Chrome instance per account, launched once, NEVER restarted for
  mode.** The v0.4 `_ensureChrome(mode)` restart behaviour is the bug: it
  closed the login window mid-sign-in and spawned second instances. Replace
  with: launch once (offscreen position); `waitForLogin` MOVES THE SAME
  window on-screen and brings it to front (CDP `Browser.getWindowForTarget`
  + `Browser.setWindowBounds` to a normal 1100×800 window state, and
  `page.bringToFront()`); when login completes (or times out), move the
  same window back offscreen (-32000,-32000). No second Chrome, no relaunch,
  ever, for the life of the worker. checkSession / setup / jobs all use that
  one instance and its one page.
- **New chat = URL navigation:** `_startNewChat(page)` =
  `page.goto(new URL('thread/new', baseUrl))` (i.e. https://muse.ai/thread/new).
  Fallback: click `newChatButton` — SELECTORS list gains, FIRST:
  `[data-testid="hatch-chat-compose"]` and `button[aria-label="New side chat"]`
  (real DOM supplied by the user), then the older entries.
- **Chat URLs are /thread/<id>:** `_waitForChatUrl` and the monitor accept a
  settled URL whose path matches /^\/thread\/[^/]+/ and is not /thread/new.
  (Keep also accepting /chat/<id> for safety.)
- Fake harness: fake-server serves the fake page for /thread/new and
  /thread/<id> too; the fake page uses /thread/<id> pushState URLs and its
  New Chat button keeps `data-testid="hatch-chat-compose"`. E2E must prove:
  exactly ONE chrome process profile in use (context count/pages == 1 tab),
  login-window move functions are exercised in background mode without a
  relaunch (assert the browser process pid is unchanged across a
  waitForLogin→background transition — or, where pid is not observable,
  assert _ensureChrome launched exactly once via a launch counter on the
  worker), setup + two concurrent jobs still pass.

## 2. Templates v0.5 — NAME-BASED prompts (no embedded guides)

The account now holds the styles as SAVED skills (setup teaches + saves
them), so job prompts REFERENCE styles by name instead of embedding guides:

- `buildPrompt(job)` v5: job = { styles: [slugs], auto, mode, title, idea,
  script, voice, format, durationLabel }.
  - Manual (≥1 style): "Use your saved skill(s): <Name> (style slug:
    <slug>)..." — for several styles, list each name and add the mixture
    instruction (blend intelligently, scene by scene). NO style-guide
    content embedded.
  - Auto: list ONLY the style NAMES + slugs (the catalog), instruct Muse
    to choose the most suitable saved style(s) itself — multiple if the
    video calls for it — and proceed without asking.
  - Content block: topic title + idea, or the full script (script mode
    keeps the user's script verbatim — that is user content, not a guide).
  - Production lines: format ("Format: 9:16 vertical" / "16:9 widescreen" /
    "1:1 square"), duration ("Target duration: about <durationLabel>"),
    voice ("Voice: <display name>").
  - SPEED RULES + SFX RULE kept (shortened is fine, intent identical).
  - End protocol unchanged: attach the .mp4, reply exactly `VIDEO_READY`.
- `buildSetupPrompt` unchanged (it teaches + saves the skill).
- `getSkillContent` / bundled-skills.json stay (setup still uses them).
- Tests: manual prompt contains the style names and "saved skill" wording
  and does NOT contain a distinctive guide-only string (e.g. a long verbatim
  sentence from a style guide); auto prompt contains all 15 names but no
  guide body; format/duration lines present for each format value.

## 3. Renderer v0.5 — professional, consistent, compact

Design system discipline (this is the core of the user's complaint):
- ONE card size for styles EVERYWHERE (Create grid, Styles gallery,
  Dashboard quick create): a compact horizontal-ish card — thumbnail block
  at a fixed modest height (portrait thumb ~ 150–170px tall), name +
  status below. Dashboard quick-create uses the SAME card component at the
  same size (no more giant dashboard cards).
- Consistent spacing scale, same border radius, same paddings; thin,
  subtle scrollbars (styled, 8px, themed) — no chunky default sliders.
- **Thumbnails ALWAYS visible:** the card face is an `<img
  src="assets/posters/<slug>.jpg">` (guaranteed render). On hover, the
  preview <video> (same box, poster not needed) fades in and plays at 2x;
  on leave it pauses/resets and the img returns. A card must never show
  black/blank at rest. (Poster files are verified good — the v0.4 failure
  was the <video> element swallowing the poster.)
- Create layout: keep two panels but make them behave responsively —
  grid uses repeat(auto-fill, minmax(150px, 1fr)); panels stack under
  900px window width; nothing stretches into thin tall strips.
- **Format control** (left panel): segmented 3-way control — 9:16, 16:9,
  1:1. Default 9:16.
- **Duration control** (left panel): chips — 30 sec, 1 min, 2 min, 3 min,
  5 min, 10 min — plus a Custom option revealing a number input (minutes,
  min 1, max 30). Payload: `format` ('9:16'|'16:9'|'1:1'), `durationSec`
  (number), `durationLabel` (e.g. "30 seconds", "2 minutes", "7 minutes").
- createJob payload gains format/durationSec/durationLabel; job cards and
  Watch show format + duration chips when present. Mock mirrors all of it.

## 4. Main v0.5

- createJob: accept + validate format (default '9:16'), durationSec
  (default 30, clamp 15..1800), durationLabel (default '30 seconds');
  store on the job; pass { format, durationLabel } to buildPrompt;
  jobs:retry clones them; publicJob already passes extra fields through.
- Everything else unchanged (accounts, scheduler, migration, voices).
