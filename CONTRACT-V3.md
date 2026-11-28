# ReelStudio CONTRACT — v0.3 (overrides V2 where they conflict)

v0.3 drivers (from the user's live test of v0.2):
1. BUG: styles showed "Ready" but jobs failed with SKILL_NOT_FOUND — the setup
   lived in a different chat, so a fresh job chat no longer had the style.
   FIX: **every job prompt is self-contained** (full style content embedded).
   The SKILL_NOT_FOUND protocol is REMOVED. Setup becomes preparation only;
   jobs never depend on it and never fail for it.
2. SPEED is the #1 priority: parallel setup (all styles at once, one tab each),
   parallel jobs (several videos at once, one new chat each), and job prompts
   with explicit speed rules (no research, no questions, make the video now).
3. Multiple Muse accounts, used in parallel; new jobs go to the least busy
   connected account.
4. UI overhaul: dashboard redesigned; Create = form on TOP, styles BELOW as
   smaller VIDEO cards (hover plays at 2x); styles are MULTI-SELECT (1–3) and
   blend intelligently ("mixture"); Styles gallery cards smaller, same videos.

## Templates v3 (worker/templates.js)

- `buildPrompt(job)` v3: job = `{ styles: [slug, ...1..3], mode, title, idea,
  script, voice }`.
  - Embeds the FULL bundled content of EACH selected style (getSkillContent).
  - One style: "Make this video in the <Name> style, following the style guide
    below exactly."
  - 2–3 styles: "MIXTURE of styles" instruction — blend them intelligently:
    Muse decides scene by scene which treatment fits each part (e.g.
    typography for punchy lines, charts when numbers appear, diagrams for
    processes), one coherent video, one voiceover.
  - SPEED RULES block (verbatim intent): work fast and directly; do NOT browse
    or research news/facts; do NOT ask questions; do NOT write plans, documents
    or quality reports; do NOT use the video-generation tool (region-blocked) —
    build with code/images/stock as the style guide says; if you can work in
    parallel (multiple agents/sub-tasks), do so; target ~30 seconds, 9:16;
    start immediately.
  - Ends: attach the finished .mp4 and reply with exactly one line:
    `VIDEO_READY`. No SKILL_NOT_FOUND anywhere.
- `buildSetupPrompt(style)` unchanged from v0.2.

## Worker v3 (worker/muse-worker.js)

- The worker owns ONE Chrome (profile) with a browser context; **each unit of
  work gets its own page (tab)**: runJob opens a fresh page, setup opens one
  page per style. Pages are closed when their work finishes. (Login flow keeps
  its single visible page as before.)
- `setupSkills({ slugs, onProgress })` v3 — PARALLEL: open one page per slug
  (all at once), in each: new chat → paste setup prompt → submit immediately.
  Then poll all pages until each replies `SKILL_READY <slug>` (occurrence
  counting per page, as before) or times out (240s each, counted from its own
  submit). onProgress({slug,status}) with 'setting' when submitted, then
  'ready'/'failed'. Returns {slug: status}. Throws NEEDS_LOGIN if the session
  is dead (checked once up front).
- `runJob(job, prompt, { onProgress, isCanceled })` — same stages and download
  behaviour as v0.2, but on its own page, so several runJob calls on the same
  worker run CONCURRENTLY. SKILL_NOT_FOUND handling removed.
- Everything else (cookies, checkSession, waitForLogin, clearSession, SELECTORS
  single object, lightweight hidden flags) unchanged.

## Main v3

- **Accounts.** store: `accounts.json` = [{ id, label, createdAt }];
  vault per account (`vaults: { accountId: enc }` inside vault.json v2);
  connection per account (connection.json becomes { accountId: {connected,
  reason} }); setup per account (setup.json = { accountId: { slug: status } }).
  MIGRATION: if v0.2 single vault/connection/setup exist and no accounts, fold
  them into "Account 1" so an upgraded install keeps its session.
- **Worker pool:** Map accountId → MuseWorker({ profileDir:
  userData/profiles/<accountId>, port: 9556 + accountIndex }). Account index is
  stable per account id (store a port number on the account record).
- **Setup:** when an account becomes connected, set up ALL 15 styles on it in
  parallel (worker.setupSkills). Progress events carry { accountId, slug,
  status }. Setup state never blocks jobs.
- **Scheduler:** jobs run in PARALLEL — up to 3 at once in total, max 3 per
  account. On createJob, assign the connected account with the fewest active
  jobs (tie → first). Job record gains accountId + accountLabel + styles[]
  (slugs) + styleNames for display. If no account is connected, createJob
  returns a friendly error. Cancel works per job as before.
- **IPC:** `accounts:list` → [{ id, label, connected, reason, stylesReady,
  stylesTotal }]; `accounts:connectLogin` (creates a new account, runs its
  login flow, then its parallel setup); `accounts:connectCookies` (text →
  new account via cookies, verify, setup); `accounts:remove` (id) — clears
  that account's vault, setup, worker session; `accounts:check` (id).
  `skills:list` → per ACTIVE summary: styles with status aggregated as
  "ready if ready on at least one connected account" plus per-account detail
  is available via accounts:list counts. (Renderer uses accounts for setup UI;
  the Create grid enables a style when it is ready on ≥1 connected account OR
  not set up anywhere — jobs are self-contained, so the grid never hard-blocks
  on setup; badges show "Setting up…" while any account is setting up.)
  `skills:setup` (accountId?, slug?) — retry setup (one style or all missing)
  on one or all connected accounts.
  `createJob` input: `{ styles: [slug...], mode, title, idea, script, voice }`
  (legacy single-style fields still accepted).
  getState: { accounts, styles, settings, stats { videos, inProgress,
  stylesReady (max over accounts), accountsConnected } }.
- Friendly errors updated: no more SKILL_NOT_FOUND copy.

## Renderer v3

- Same theme (light warm paper, black buttons, deep teal, R logo, no violet,
  no paths/logs/codes). Everything denser and cleaner — v0.2 screens looked
  empty/washed out; use clear section titles, tighter cards, subtle borders.
- **Dashboard (redesigned):** top row = 4 compact stat cards (Videos created,
  In progress, Styles ready x/15, Accounts connected n). "Accounts" strip:
  one chip per account (label, Connected dot, styles x/15) + "Add account"
  button → Connect screen. "Quick create": the 3 Popular styles as SMALL
  video cards (hover plays 2x). "Active jobs": live list with progress bars
  (or a friendly empty line). "Latest videos": thumbnail grid of recent
  videos (video element, poster from preview or first frame n/a — use the
  media:// url with preload="metadata") → click opens Watch.
- **Connect Muse screen = Accounts manager:** explanation line, list of
  accounts (label, status, styles ready count, Remove button), and two add
  cards: "Connect with Login" and "Paste Cookies" — each ADDS an account.
  Note: "Add more than one Muse account — new videos automatically spread
  across your accounts, so one account's limit never stops you." Setup
  progress for the most recent account shown as a compact bar (n of 15).
- **Create Video (restructured):** TOP card = the form: tabs Topic / Script;
  Topic tab: label Topic, input placeholder "Enter the title"; label
  "Explain your idea", textarea; Script tab: paste-script textarea; voice
  select; big Generate button + one-line summary of the current selection
  ("Style: Kinetic Typography + Data Chart Story · Voice: Helio").
  BELOW: "Choose styles — pick 1 to 3. Picking more than one blends them
  intelligently." Grid of SMALL cards (3–4 per row): each card is a VIDEO
  (assets/previews/<slug>.mp4, poster = assets/styles/<slug>.jpg,
  preload="metadata", muted, loop; mouseenter → play() with
  playbackRate = 2; mouseleave → pause + currentTime = 0), name under it,
  status line (Ready / Setting up… / Popular tag). Selected cards get a teal
  ring + a number badge (1, 2, 3) showing blend order. Clicking a 4th shows
  the hint "You can blend up to 3 styles." Generate disabled unless ≥1 style
  selected, input non-empty, and ≥1 account connected (hint explains which).
- **Styles gallery:** smaller cards (same hover-2x videos), name, status,
  "Create like this" → Create with ONLY that style selected.
- **Jobs:** one card per job, all visible at once: title, style names
  (mixture shown as "A + B"), account label, stage label, progress bar,
  Cancel while active. Done → "Watch" button.
- **My Videos / Watch:** as v0.2, plus style-mixture names and account label
  on the Watch details.
- **Settings:** accounts summary + "Re-run setup" (all accounts, missing
  styles), appearance etc. as before.
- **Mock bridge:** simulate 1 account connecting, parallel setup progress
  (several styles flipping ready in waves), a second account addable, jobs
  running 2–3 at once with independent progress, mixture jobs completing with
  a preview file. Same API shape as the real bridge.
- Bridge (preload) additions: accountsList, accountsConnectLogin,
  accountsConnectCookies, accountsRemove, accountsCheck; skillsList /
  skillsSetup / onSkillsProgress kept (progress payloads now include
  accountId); createJob v3 payload; onJobUpdate / onStatus kept (status now
  carries accounts).
