# ReelStudio CONTRACT — v0.2 addendum (overrides CONTRACT.md where they conflict)

Product renamed: **SkillStudio → ReelStudio** (v0.2.0). Core change: the 15 video
skills ship INSIDE the app and are auto-installed into the user's connected Muse
account at connect time. Users never upload skills themselves.

## Styles (was "skills" in the UI — UI now always says "style")

15 styles, fixed order, slug → display name:
sketch-explainer "Sketch Explainer", sticky-notes "Sticky Notes",
kinetic-typography "Kinetic Typography", countdown-top10 "Countdown Top 10",
motion-graphics "Motion Graphics", data-chart "Data Chart Story",
timeline-history "Timeline History", map-animation "Map Animation",
ai-image-story "AI Image Story", editorial-collage "Editorial Collage",
comic-story "Comic Story", stock-image "Stock Image",
stock-footage "Stock Footage", youtube-clip "YouTube Clip",
saas-promo "Product Promo".

Skill content is bundled at `electron/worker/bundled-skills.json`:
`{ "styles": [ { "slug", "name", "content" } ] }` (content = the skill's SKILL.md +
style guide). The worker loads it; the renderer never touches it.

## Setup flow — LAZY (user decision 2026-11-20, overrides any all-at-connect idea)

Setting up all 15 at connect would take far too long. Instead:

- **At connect:** only the MAIN THREE styles are set up automatically —
  `MAIN_STYLES = ['sketch-explainer', 'sticky-notes', 'kinetic-typography']`
  (exported from templates.js). UI copy: "Setting up your starter styles".
- **Every other style is set up lazily:** when the user selects a not-set-up style
  in Create Video (or via "Create like this"), the app sets up just that style in
  the background, the UI shows **"Setting up this style…"**, and once it is ready
  the user enters their idea and creates. `skillsSetup(slug?)`: with a slug → that
  style only; without → starter three / retries. Style statuses:
  'ready' | 'setting' | 'not_setup' | 'failed'.
- Every setup and every video job happens in a **fresh new chat**.
- **The browser stays hidden** for all setup and job work, and as lightweight as
  possible (offscreen window + light launch flags: mute audio, no extensions, no
  background networking/sync, small window). The only visible window ever is the
  one-time sign-in window when the user clicks Connect with Login (with Paste
  Cookies, nothing ever opens).

## Worker additions (templates.js + muse-worker.js)

- `STYLES` export: the 15 `{slug, name}` in the order above (single source for main).
- `buildSetupPrompt(style)` → message sent to Muse in a fresh chat:
  explains this is one of ReelStudio's built-in video styles, includes the full
  skill content, asks Muse to learn/save it for future video requests in this
  account, and to confirm by replying with exactly one line: `SKILL_READY <slug>`.
- `setupSkills({ slugs, onProgress })` on the worker: for each slug, in order:
  open a NEW chat, send the setup prompt, wait until the assistant's reply contains
  `SKILL_READY <slug>` (count occurrences vs. the echoed user prompt, same trick as
  runJob), call `onProgress({ slug, status })` with status 'setting' before and
  'ready' / 'failed' after. Per-skill timeout 240s → 'failed', continue with next.
  Returns `{ slug: 'ready'|'failed' }`. Throws NEEDS_LOGIN if the session is dead.
- `buildPrompt(job)` v2: job = `{ styleSlug, mode: 'title'|'script', title, idea,
  script, voice }`. The prompt tells Muse to use the ReelStudio style that was set
  up earlier (`<name>`), includes title/topic and the idea explanation (or the full
  script in script mode), asks for a ~30 second 9:16 video made with that style,
  and ends with the existing protocol: attach the finished .mp4 and reply with
  exactly `VIDEO_READY`; if the style was never set up, reply `SKILL_NOT_FOUND`.
  runJob keeps its stage flow (sending → working → downloading → done) and marker
  counting; it now passes the job's styleSlug through.

## Main process

- After ANY successful connect (login flow completes, or cookies applied and
  session verified), if the store's setup map is not all 'ready', main runs
  `worker.setupSkills` for the missing/failed slugs in the background and emits
  `skills:progress` events `{ slug, status, readyCount, total }` to the renderer.
  Setup state persists in the store (`setup: { slug: status }`); Disconnect clears
  it. Setup runs one-at-a-time alongside the job queue (jobs wait for setup of
  their style — main simply lets the queue process after setup finishes; if a job's
  style failed setup, the job fails with the friendly "that style could not be set
  up" message).
- IPC:
  - `skills:list` → `[{ slug, name, status: 'ready'|'setting'|'pending'|'failed',
    image: 'assets/styles/<slug>.jpg', preview: 'assets/previews/<slug>.mp4' }]`
    (preview may be missing for a style → renderer falls back to the image).
  - `skills:setup` → (re)run setup for all not-ready styles; resolves when done.
  - `jobs:create` now takes `{ styleSlug, mode, title, idea, script, voice }`.
- Window title / app name: ReelStudio (package.json productName).

## Renderer

- Brand: **ReelStudio** everywhere (title, sidebar, dashboard greeting "Welcome to
  ReelStudio"). Logo mark: black rounded square, white bold **R**, teal dot.
  Footer stays "Developed by Badar Bukhari". Same light warm-paper theme, black
  buttons, deep teal accent. NO violet, no raw paths/logs/error codes.
- **Connect screen:** after connection succeeds, show a "Setting up skills" panel:
  progress bar (n of 15) + the style list with spinner → check as each becomes
  ready. When all ready: "All styles are ready — create your first video" button.
- **Dashboard:** if setup is incomplete, a status card mirrors the same progress.
- **Create Video:** heading "Choose style" — grid of style cards (image
  `assets/styles/<slug>.jpg` + name). A style that is not ready yet is dimmed and
  not selectable, with a small "Setting up…" label. Below: tabs Title / Script.
  Title tab fields: label **Topic**, input placeholder **"Enter the title"**;
  label **"Explain your idea"**, textarea placeholder "Describe what the video
  should show…". Script tab: paste-full-script textarea. Voice select as before.
  Create button disabled until a ready style is selected and input is non-empty.
- **Styles screen** (replaces Skills screen; nav label "Styles"): gallery cards,
  one per style: a `<video>` preview (`assets/previews/<slug>.mp4`, poster =
  the style image, preload="metadata", plays on click, muted toggle not needed —
  keep native controls off; click toggles play/pause) with the style name under it
  and a **"Create like this"** button → navigates to Create Video with that style
  preselected. If a preview file is missing, show the image instead of the video.
- Settings: adds a "Re-run skill setup" button (calls skills:setup) and shows how
  many styles are ready.
- Plain-browser mock bridge: simulate the whole v0.2 flow (connect → staggered
  setup progress → styles ready; jobs complete with a sample preview file as the
  "video") so the UI can be previewed without Electron.
- Bridge (preload) additions: `skillsList()`, `skillsSetup()`,
  `onSkillsProgress(cb)`; `createJob` payload per above; everything else from the
  v0.1 contract unchanged.
