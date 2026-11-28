# SkillStudio v0.1 — interface contract (do not change without updating this file)

## Bridge: window.skillstudio (preload -> main IPC)
- getState() -> { connected:boolean, connectReason:string, skills:SKILL[], settings:SETTINGS, stats:{videos:number,inProgress:number,skills:number} }
- connectLogin() -> {started:true}  (main opens Chrome login window; status arrives via onStatus)
- checkConnection() -> {connected:boolean, reason:string}
- addCookies(text) -> {ok:boolean, count:number, error?:string}
- disconnect() -> {ok:true}
- createJob({inputType:'title'|'script', text, theme, format:'9:16'|'16:9', length:'30s'|'60s'|'90s', voice}) -> JOB
- listJobs() -> JOB[]
- cancelJob(id) -> {ok:boolean}
- listVideos() -> VIDEO[]
- deleteVideo(id) -> {ok:boolean}
- downloadVideo(id) -> {ok:boolean, canceled?:boolean}
- openVideoFolder(id) -> {ok:boolean}
- getSettings() -> SETTINGS
- saveSettings(partial) -> SETTINGS
- onJobUpdate(cb) / onStatus(cb) — subscribe; cb receives JOB / getState()-shaped status

## Types
SKILL = { id, name, skillName, desc, art }  // art: 'a'|'b'|'c'|'d'|'e'
JOB = { id, title, theme, skill, inputType, text, format, length, voice, status:'queued'|'sending'|'working'|'downloading'|'done'|'failed'|'needs_login'|'canceled', progress:0-100, stageLabel, createdAt, finishedAt?, videoId?, error? }
VIDEO = { id, jobId, title, theme, skill, sizeBytes, createdAt, url }  // url = 'media://<id>' served by main protocol
SETTINGS = { appearance:'light'|'dark', backgroundBrowser:true, oneAtATime:true, autoDownload:true, videosFolderLabel:string, baseUrl:string }

## Worker: electron/worker/muse-worker.js (plain Node, NO electron imports)
Exports: { MuseWorker, SELECTORS, findChrome }
new MuseWorker({ profileDir, videosDir, baseUrl, port?, chromePath?, onProgress? })
- async checkSession() -> {connected, reason}
- async waitForLogin({timeoutMs, onTick}) -> {connected, reason}  // never closes the Chrome window on timeout
- async applyCookies(cookieArray) -> {applied:number}
- async runJob(job, promptText, {onProgress, isCanceled}) -> {filePath, sourceUrl}
  - throws Error with .code = 'NEEDS_LOGIN' | 'NO_COMPOSER' | 'TIMEOUT' | 'CANCELED' | 'NO_VIDEO' | 'CHROME_NOT_FOUND'
- async close()  // disconnects CDP only; does not kill user's Chrome in login mode. In background mode may close pages it opened.

## Worker helpers
- cookies.js: parseCookies(text) -> [{name,value,domain,path,expires?,httpOnly?,secure?}] supporting:
  Cookie-Editor/EditThisCookie JSON array, JSON object map, header string "a=1; b=2", Netscape cookie lines. Default domain '.muse.ai', path '/'.
- templates.js: SKILLS (same 5 skills as UI), buildPrompt(job) -> string ending with the marker
  instruction: attach the finished video file and reply with a line: VIDEO_READY
- Base URL default: https://muse.ai/ (settings.baseUrl can override; tests use a local fake URL)

## Hard product rules (from the user, durable)
- UI text is for non-technical users: no command lines, no raw logs, no file paths, no error codes.
- No fake/demo results: if Muse did not produce a video, the job fails honestly with a friendly message.
- Light warm-paper theme default (#F5F5F4), black primary buttons, deep teal accent #0E7A5F (dark: #35A98A on near-black). No violet, no steel blue.
- Footer/branding: "Developed by Badar Bukhari".
- One job at a time. Chrome automation uses the user's real Chrome with a dedicated profile, no automation flags; login window is never closed by the app on timeout/error.
