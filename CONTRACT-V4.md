# ReelStudio CONTRACT — v0.4 (overrides V3 where they conflict)

Drivers (user's live test of v0.3): previews showed black/blank first frames
and cropped cards; parallel setup tabs ate RAM; voices list too small; the
3-style cap and Create layout still wrong; Jobs screen needs to be stronger.

## 1. ONE TAB per account (worker) — replaces v0.3 parallel pages

- The worker owns ONE page (tab) per account again. ALL tab work is
  serialized inside the worker; nothing else may drive the page concurrently.
- **Setup (sequential, same tab):** for each slug, in order: start a NEW CHAT
  in the same tab — click the New Chat control (add `newChatButton` to
  SELECTORS: best-effort list incl. `[data-testid="new-chat"]`,
  `a[href="/new"]`, `button[aria-label*="New chat" i]`, `a[href="/"]`) or fall
  back to `page.goto(baseUrl)`. Paste the setup prompt, submit, then poll
  THAT chat until `SKILL_READY <slug>` (baseline occurrence counting) or 240s,
  then move to the next slug. onProgress per slug as before.
- **Jobs (submit fast, monitor by cycling):** `runJob(job, prompt, opts)`
  keeps its signature and returns a promise, but internally registers a
  tracker with the worker's single monitor loop:
  1. SUBMIT phase (one tracker at a time, in the tab): new chat (as above),
     fill + submit the prompt, wait until the page URL settles on a chat URL
     (or ~8s), record `tracker.chatUrl = page.url()`, baseline marker count.
     Stage → 'working'.
  2. MONITOR phase: the loop cycles through active trackers — goto
     tracker.chatUrl, read the chat: if VIDEO_READY count exceeds baseline
     and a downloadable .mp4 link exists → download it (same in-page fetch
     approach as before) → resolve with { filePath }. If the chat shows the
     account hit its limit / an error state, reject with NEEDS_LOGIN only for
     a signed-out state; otherwise keep waiting until the job timeout
     (default 25 min from submit) → reject TIMEOUT. Cancel → reject CANCELED
     and drop the tracker.
  3. The loop runs while any tracker is active (poll cadence ~5s between
     tab operations), then stops. Multiple runJob promises on one worker
     therefore progress in parallel server-side while sharing one tab.
- checkSession / waitForLogin / applyCookies / clearSession unchanged in
  behaviour (they use the same one page; login flow must not run while the
  monitor loop is active — main never overlaps them).

## 2. Templates v0.4

- `buildSetupPrompt(style)`: ADD the save instruction — Muse must SAVE the
  style as a permanent skill in its account (memory/skills) under the style's
  name, so any future chat can use it without being re-taught; then confirm
  with `SKILL_READY <slug>`. Everything else unchanged.
- `buildPrompt(job)`: job = `{ styles: [slug...] (ANY number, no cap),
  auto: bool, mode, title, idea, script, voice }`.
  - Manual: embed every selected style's full content; 1 style = single-style
    wording, ≥2 = mixture wording (blend intelligently, scene by scene).
  - `auto: true` (styles empty): embed ALL 15 style guides; instruct Muse
    to analyse the topic/idea, choose the 1–3 best-fitting styles itself and
    blend them if that helps — then make the video. No asking, no announcing.
  - SPEED RULES stay, PLUS the SFX RULE: "Sound effects: never synthesize or
    generate your own SFX. Use professional, license-free sound effects
    fetched from public free libraries (such as Pixabay Sound Effects,
    Mixkit or freesound.org), as the style guides describe."
  - Voice line uses the voice DISPLAY name (see VOICES).
- `VOICES` export — the real Muse voice library (display name → used in
  prompts; previews are generated from these same voices):
  helio "Helio — Gentle Male", aria "Aria — Warm Female",
  melody "Melody — Dynamic Sparkler", magnus "Magnus — Deep British Male",
  isabella "Isabella — Soothing British Female", casper "Casper — Storyteller Male",
  atlas "Atlas — Enthusiastic British Male", marisol "Marisol — Bright Female",
  miles "Miles — Smooth Male", lumi "Lumi — Bubbly Female",
  ronan "Ronan — Casual Male", paloma "Paloma — Light British Female".
  Each entry: { id, name, desc } (desc = short character words).
- **SFX in skill packages:** in ~/workspace/custom-skills/, find the packages
  whose SKILL.md / references mention generating or synthesizing sound
  effects (at least saas-promo-video, motion-graphics-explainer,
  kinetic-typography-video — grep to confirm) and amend them: SFX must be
  FETCHED from public license-free libraries (Pixabay Sound Effects, Mixkit,
  freesound.org), never self-generated/synthesized. Then REGENERATE
  electron/worker/bundled-skills.json from the packages exactly as it was
  built for v0.2 (same per-style content composition — inspect the current
  JSON to mirror it).

## 3. Assets (coordinator-produced; renderer just references them)

- `renderer/assets/posters/<slug>.jpg` — frame at ~3.5s of each sample
  (540×960). Cards use this as the visible thumbnail/poster.
- `renderer/assets/previews/<slug>.mp4` — re-encoded tiny: 540×960, 24fps,
  crf 36, no audio, faststart (target a few hundred KB). Bundled offline.
- `renderer/assets/voices/<voice-id>.mp3` — short spoken preview per voice.

## 4. Renderer v0.4

- **Style cards everywhere** (Create grid, Styles gallery, Dashboard quick
  create): portrait **9:16** cards (aspect-ratio: 9/16, full reel visible,
  nothing cropped), `<video preload="none" poster="assets/posters/<slug>.jpg">`;
  hover → play at playbackRate 2; leave → pause + reset. Name + status under
  the video area, compact.
- **Create Video — two-panel layout:** LEFT panel (fixed ~380px, sticky):
  Topic/Script tabs, Topic input ("Enter the title"), "Explain your idea",
  script textarea, **Voice selector** (below), big Generate button + summary
  line. RIGHT panel: "Choose styles" header + the grid (small cards,
  ~5 per row, panel scrolls internally — the page itself should barely
  scroll). 
- **Voice selector:** a proper list (from `getState().voices`): each row =
  name + character words + a round play button that plays
  `assets/voices/<id>.mp3` (click again / another row stops the previous).
  Selected row highlighted. Default: helio.
- **Selection rules:** NO cap on styles (badges number 1..n). First card in
  the grid is **Auto** ("Auto — Muse chooses the best style for your
  topic"): selecting Auto clears manual picks and vice versa. Generate
  enabled when (Auto OR ≥1 style) + non-empty input + ≥1 connected account.
  createJob payload: `{ styles: [...], auto: bool, mode, title, idea,
  script, voice }` where voice = display name.
- **Jobs screen — stronger:** job cards with a small poster thumbnail (first
  style's poster; for Auto, a neutral Auto tile; done jobs may use their
  video), title, chips (style names or "Auto", account label, voice), stage
  label + progress bar for active jobs, friendly error for failed, and
  actions: **Watch** (done), **Retry** (failed/canceled → `jobsRetry(id)`
  creates a fresh job with the same inputs), **Remove** (`jobsRemove(id)`,
  finished jobs only), **Cancel** (active). Keep the "What the stages mean"
  help card.
- Mock bridge: mirror everything (voices list, auto jobs, retry/remove,
  one-tab irrelevant — mock stays instant), same API shapes.

## 5. Main v0.4

- `getState()` gains `voices: VOICES.map({id, name, desc})`.
- createJob: no 3-style cap; accepts `auto: true` (styles stored as [],
  job.auto = true, styleNames = ['Auto — Muse chooses']); voice defaults to
  "Helio — Gentle Male". runOneJob passes { styles, auto, ... } to
  buildPrompt; for auto jobs the video record's skill label is
  "Auto — Muse chooses".
- New IPC: `jobs:retry` (clone a finished/failed job's inputs into a new
  queued job; returns the new publicJob), `jobs:remove` (delete the job
  record; not for active jobs). Preload: `jobsRetry(id)`, `jobsRemove(id)`.
- Everything else from v0.3 (accounts, scheduler, migration) unchanged.
