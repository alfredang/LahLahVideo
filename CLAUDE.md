# CLAUDE.md

Guidance for Claude Code in this repository.

## What this repo is

**LahLah Video**: a CapCut-style desktop video editor (Tauri 2 + React + TypeScript + Vite, FFmpeg sidecar for export) for the courses *Agentic AI for Video Creation* (WSQ) and *Create Micro Drama with AI*. The original topic-to-video Remotion pipeline lives on in `topic-to-video/` (its own package.json; run it from that folder).

## Commands

```bash
npm install
npm run dev        # browser-only editor at http://localhost:1420 (export disabled). ?demo=1 loads the demo
npm run desktop    # fetches FFmpeg for this machine into src-tauri/binaries, then `tauri dev` (needs Rust)
npm test           # vitest: parser, timeline ops, hand-off/SRT, FFmpeg builder
LAHLAH_FFMPEG=/path/to/ffmpeg npm test   # also renders a sample project for real
npm run build      # tsc + vite build
```

CI (`.github/workflows/ci.yml`) typechecks, tests with a real static FFmpeg, builds the web bundle and parses the PowerShell installer. `release.yml` builds `.dmg` (aarch64 + x64) and NSIS `.exe` on `v*` tags, and builds without releasing on `wip/**` and `release-test/**` branches. The `gh` token has no `workflow` scope: push workflow changes over SSH.

**Updates** (`src-tauri/src/updates.rs`, the same file as in LahLah Drama; `src/lib/updates.ts`): the app reads `releases/latest/download/latest.json`, keeps the signed package in its cache folder and installs it on quit or with Restart to update. So every release marked latest must carry all files, which the release job does in one step. The version is in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `mcp/`. `scripts/test-update.mjs` proves an update for real (its first lines say how); `LAHLAH_UPDATE_NOW=1` acts like pressing the button. The signing key is a GitHub secret (`TAURI_SIGNING_PRIVATE_KEY`) and is kept outside this repository, in `~/.config/tertiary/updates/` on the release Mac (one key for the Mac apps, one for LahLah Video and LahLah Drama). Never commit or print them. Without the key, installed apps refuse every later update, so keep a backup.

## Layout

- `src/lib/types.ts`, `src/lib/project.ts`: data model and pure timeline operations (main track is magnetic; transitions overlap clips).
- `src/lib/store.ts`: store + undo/redo (`apply(fn, coalesceKey)`); the playhead lives in a separate `clock` store.
- `src/export/ffmpeg.ts`: project -> one FFmpeg command (xfade, overlay, eq, amix, sidechaincompress). Pure and tested; keep preview (`src/components/Preview.tsx`) in step with it.
- `src/commands/parse.ts`: offline plain-English command parser; `execute.ts` runs commands. Every cheat-sheet line (`cheatsheet.ts`) must parse (tested).
- `src/lib/handoff.ts`: the `lahlah-edit/1` hand-off schema shared with the course skills. Do not change field names.
- `src-tauri/`: Rust shell (plugins only), capabilities, config. Bundle id `com.tertiaryinfotech.lahlahvideo`, deep-link scheme `lahlahvideo://`.
- `install/`: one-line installers referenced by the course labs. Keep the URLs and behaviour stable.
- `src/styles/tokens.css`: design tokens for the light (default) and dark (`[data-theme="dark"]`) themes; colours live here only. `--ink` flips in dark, so text on an ink fill uses `--on-ink`. `src/lib/theme.ts` holds the light/dark/system choice.
- Layout (`src/App.tsx`): AI sidebar (far left, collapses to a rail), asset panel (toggled from the top bar, `ASSET_GROUPS` in `LeftPanel.tsx`), Player, `RightPanel` (right; Inspector, Mixer and Check are its tabs, `ui.rightTab`; `ui.compact` closes it), a draggable splitter, then the timeline. CapCut/Resolve conventions, never their branding. Below 1400 px the AI sidebar and asset panel take turns (`setUI`). OpenShot is GPL: reimplement its ideas, copy no code.
- Dropped files: `dropInfo` / `placeDropped` in `src/actions.ts` decide by where they land (media panel, a track, or the end).
- Quality check (the Check tab, desktop only for now): `src/lib/quality.ts` holds the rules per kind of video (pure, tested), `check.ts` runs them on the open project, `components/Check.tsx` shows them. It never blocks an MP4 export; going public with things to fix needs a tick. State only platform limits you have read on that platform's own help page.
- Shot order: `src/lib/shots.ts` reads scene, shot and episode numbers from file names; imports and **Add all to the timeline** use it.
- Series (desktop only for now): `src/lib/episodes.ts` (order, join, `.m3u8`), `bookends.ts` (cover and end credits as clips), `cards.ts` (layout inside the safe area, and drawing), `src/series.ts` (actions), `components/Series.tsx` (the Episodes, Cover and Credits panels). A cover, episode card or credits is an ordinary picture clip known by its `label`; a credits roll is a tall picture with `y` keyframes. So the project format did not change. Opening these projects in the iOS and Android apps has not been tried yet.
- Posting to several networks: `src-tauri/src/socialpost.rs` (key in `socialpost.json`, mode 0600; https only; redirects off) and `src/lib/socialpost.ts`. The service's name and address live only in `src/lib/social-service.json`, so a rename is one edit there; only Settings shows the name (`POSTING_SERVICE_NAME`, tested), and everything else says "All three at once". Uses `/api/upload` and `/api/uploadposts/*` with an `up_` key, nothing else on that server. No real upload has been tested. Only the button in `components/Social.tsx`, under the full summary, may publish (tested). The same Idempotency-Key is kept while the outcome is unknown. Test against a local mock, never the live service.
- Sharing: `src/lib/social.ts` lists destinations; `src-tauri/src/youtube.rs` does the YouTube sign-in (PKCE, user's own client) and resumable upload. TikTok and Instagram are a hand-off (their APIs refuse unaudited apps). Commands and the API may export a file but never publish one.
- `src-tauri/src/control.rs` + `src/control/`: local API on 127.0.0.1 (random port, key in Settings › API, `control.json` in app data). Routes are defined once in `src/control/protocol.ts` and documented in `docs/openapi.json` / `docs/API.md`; tests check they agree.
- AI sidebar (Codex on Astra 6.3 by default; model ids are an allowlist, `CODEX_MODELS` in `agent.rs`): `src-tauri/src/agent.rs` finds the user's `claude` or `codex`, starts it headless per message with the MCP server attached, and streams its JSON lines to the web view; `src/agent/stream.ts` (pure, tested) turns them into chat messages, `src/agent/chat.ts` holds the conversation, `src/components/AgentPanel.tsx` is the UI. The web view chooses only agent, model, access level and text; arguments are built in Rust. The mic posts LahLah Voice's `RemoteControl` distributed notification (macOS, installed app only).
- `mcp/`: the MCP server (stdio) and the Claude Desktop extension (`mcp/bundle/manifest.json`, packed with `npm run bundle`). `cd mcp && npm test`; `node test/e2e.mjs <handoff> <out.mp4>` drives a running app end to end.
- Player smoothness: the playing main-track video drives the clock (`setMasterClock` in `src/lib/store.ts`); never seek it while playing. WebKit needs every media element unlocked by the Play gesture (`src/lib/mediaUnlock.ts`), so timeline media stays mounted. Splits of one recording share one media element (`continuousRuns` in `project.ts`); any other next clip starts silently `startup` seconds before its cut (`MediaEl` in `Preview.tsx`), because WebKit needs about 0.3 s to get a video moving. A covered window stops `requestAnimationFrame`, which looks like a player freeze when measuring. Measure with `node scripts/measure-player.mjs` (WebKit via Playwright).
- Moved files: `src/lib/missing.ts` tracks media whose file is gone (`missing_files` in `src-tauri/src/media.rs`; the fs plugin's `exists` refuses hidden folders, so do not use it for this) and relinks it. A cached thumbnail does not prove the file is there. Renaming a folder breaks the paths in saved `.lahlah` projects.
- Frame rate: projects follow their clips (`src/lib/fps.ts`); Higgsfield Seedance clips are 24 fps.
- `scripts/make_icon.swift`: renders the app icon in the LahLah family style (`swift scripts/make_icon.swift out.png --rounded`, then `npx tauri icon`). `--foreground` renders Android's adaptive layer.
- `ios/`: the native iPhone and iPad app (SwiftUI, iOS 17+, XcodeGen: edit `project.yml`, run `xcodegen generate`; the `.xcodeproj` is git-ignored). `Core/` mirrors `src/lib` (same `lahlah-project/1` and `lahlah-edit/1` fields), `Render/` has one Core Image `FramePainter` for preview and export, `UI/` the screens. `HomeView` holds the bottom navigation (Create, Videos, Settings). Its light theme is **LahLah Ember** (warm paper, as in the other LahLah phone apps), not the cooler desktop neutrals; `Appearance` in `UI/Brand.swift` is the Light/Dark/System choice, light by default, set on the window. Android has the same in `ui/Theme.kt`; change both together. Tests: `xcodebuild test -scheme LahLahVideo -destination id=<simulator>`; `EditorUITests/testStoreScreens` takes the App Store screenshots. Store text is in `ios/AppStore/metadata.json`. Debug builds open the demo at launch with `LAHLAH_DEMO=1`.
- The Android app is a separate project, `~/projects/tertiary/mobile/Android/lahlahvideoapp` (Kotlin, Compose, OpenGL; package `sg.com.tertiarycourses.lahlahvideo`). A change to the project format or to a look, transition or text preset has to be made in all three: `src/`, `ios/` and Android.

## Video creation skills

Three project-level skills (installed under [.claude/skills/](.claude/skills/), symlinked from `.agents/skills/`) extend video generation. When the user asks to create a video, **pick the skill that fits the topic** rather than always falling back to the built-in Remotion pipeline:

- **`remotion-best-practices`** — React/Remotion video. This is the **default** and matches the topic-to-video pipeline (`TopicVideo` composition, `plan.json`). Use it for the standard topic→script→TTS→render flow, social/explainer clips, and any change to the code in [topic-to-video/src/](topic-to-video/src/). Reach for it first unless the topic clearly calls for one of the others.
- **`manim`** — Python/Manim animations. Use when the topic is **mathematical, scientific, or educational** and needs precise, programmatic motion: equations, geometry, graphs, algorithms, physics, 3Blue1Brown-style explainers. Requires `manim>=0.19.0` and `python>=3.8` (separate from the Node pipeline; renders its own MP4).
- **`hyperframes`** — HTML-based video compositions. Use for **caption/subtitle-heavy or audio-reactive** content: lyric/beat-synced visuals, animated text highlighting (marker sweeps, hand-drawn circles, scribble), scene transitions (wipes, shader crossfades), and TTS voiceover synced to captions. Companion skills `hyperframes-cli` (init/lint/preview/render) and `hyperframes-media` (tts/transcribe/remove-background) cover its CLI workflow.

**Routing heuristic by topic:** math/science/algorithm explainer → `manim`; caption- or music-driven / stylised motion-graphics → `hyperframes`; everything else (general topic videos, the existing pipeline) → `remotion-best-practices`. Load the chosen skill before writing any video code so its conventions are followed. The supporting animation skills also installed (animejs, gsap, css-animations, lottie, three, typegpu, waapi, tailwind) are referenced by hyperframes and generally don't need to be invoked directly.
