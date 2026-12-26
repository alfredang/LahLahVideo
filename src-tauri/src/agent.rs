//! The AI panel: runs the user's own Claude Code or Codex against the open edit.
//!
//! LahLah Video does not ship or sign in to an AI model. It finds the `claude` or `codex` program
//! already installed on this computer, starts it headless for each message, and connects it to the
//! editor through the LahLah Video MCP server (`mcp/`), which calls the local API in control.rs.
//! The agent's replies arrive as JSON lines on stdout and are forwarded to the web view as
//! `agent://line` events; `src/agent/stream.ts` turns them into chat messages.
//!
//! The web view only chooses the agent, the access level and the text. The program, its arguments
//! and its working folder are decided here, so a page script cannot start arbitrary commands.
//!
//! Access levels:
//!   edit  the agent can use the editor tools and read files. Nothing else.
//!   full  the agent can also run commands and write files without asking (needed to create new
//!         videos: generate shots, write a hand-off, run a render). The user opts in.
//!
//! The mic button talks to LahLah Voice (macOS) with the same distributed notifications its
//! Wiki LLM and Planner mic buttons use.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::control::ControlHandle;

const MCP_NAME: &str = "lahlah-video";
const MCP_PACKAGE: &str = "https://github.com/alfredang/LahLahVideo/releases/latest/download/lahlah-video-mcp.tgz";

/// One line, no double quotes: on Windows the agents are `.cmd` shims and their arguments pass
/// through cmd.exe.
const SYSTEM_PROMPT: &str = "You are the editing assistant inside LahLah Video, a desktop video editor. The user is watching the timeline change beside this chat. Work through the lahlah-video tools: status first, get_timeline to read the edit, run_command for one plain-English edit at a time (split at 3 seconds, add crossfade, trim start to 1.5 seconds, add text 'Save first' at 2 seconds, make it vertical, add a cover, add end credits, check my video, undo), add_clips to bring in files or links, open_handoff to lay out a lahlah-edit/1 hand-off, set_captions for subtitles, snapshot to look at a frame. Make small edits, then check the result with get_timeline or snapshot. Export only when the user asks for the video file. You cannot publish: publish everywhere only opens a summary, and the user presses the button. To create a new video: agree on nothing you can sensibly decide yourself, plan a short shot list, make or gather each shot with the tools you have and save it in the current folder, lay the shots out with add_clips or open_handoff, then add titles, captions and transitions and check a snapshot. If you have only the editor tools, build it from the clips already in the project and say that Full access lets you make new shots. Every edit is undoable, so act on clear requests instead of asking for permission. Reply in one or two short plain sentences that say what changed on the timeline; leave out tool names, JSON and file paths unless the user needs a file.";

/// Codex models the panel may ask for: (id sent by the web view, Codex model name).
/// "default" leaves the choice to the user's own ~/.codex/config.toml.
const CODEX_MODELS: &[(&str, &str)] = &[("astra-6.3", "gpt-6.3-astra")];

fn codex_model(id: &str) -> Result<Option<&'static str>, String> {
    if id == "default" {
        return Ok(None);
    }
    CODEX_MODELS.iter().find(|(k, _)| *k == id).map(|(_, m)| Some(*m)).ok_or(format!("Unknown Codex model: {id}"))
}

#[derive(Default)]
pub struct AgentState {
    runs: Mutex<HashMap<u64, Arc<Mutex<Child>>>>,
    next: AtomicU64,
}

// ---------------- finding programs ----------------

/// A GUI app on macOS starts with a bare PATH, so ask the user's login shell for theirs (once).
fn search_path() -> &'static str {
    static PATH: OnceLock<String> = OnceLock::new();
    PATH.get_or_init(|| {
        let mut dirs: Vec<String> = Vec::new();
        #[cfg(unix)]
        {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
            let mut cmd = Command::new(shell);
            cmd.args(["-lic", "printf '__LLV__%s__LLV__' \"$PATH\""]);
            if let Some(out) = run_capture(cmd, Duration::from_secs(5)) {
                if let Some(found) = out.split("__LLV__").nth(1) {
                    dirs.extend(found.split(':').map(str::to_string));
                }
            }
        }
        let sep = if cfg!(windows) { ';' } else { ':' };
        if let Ok(own) = std::env::var("PATH") {
            dirs.extend(own.split(sep).map(str::to_string));
        }
        if let Some(home) = home_dir() {
            for sub in [".local/bin", ".claude/local", ".npm-global/bin", ".bun/bin", ".volta/bin", ".cargo/bin"] {
                dirs.push(home.join(sub).to_string_lossy().into_owned());
            }
        }
        #[cfg(unix)]
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(str::to_string));
        let mut seen = std::collections::HashSet::new();
        dirs.retain(|d| !d.is_empty() && seen.insert(d.clone()));
        dirs.join(&sep.to_string())
    })
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

fn find_program(name: &str) -> Option<PathBuf> {
    let sep = if cfg!(windows) { ';' } else { ':' };
    let names: Vec<String> = if cfg!(windows) {
        ["exe", "cmd", "bat"].iter().map(|ext| format!("{name}.{ext}")).collect()
    } else {
        vec![name.to_string()]
    };
    for dir in search_path().split(sep) {
        for n in &names {
            let p = Path::new(dir).join(n);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    // The Codex and ChatGPT desktop apps carry their own copy.
    #[cfg(target_os = "macos")]
    if name == "codex" {
        for app in ["Codex.app", "ChatGPT.app"] {
            let p = Path::new("/Applications").join(app).join("Contents/Resources/codex");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

/// Runs a short command and returns its stdout, or None if it fails or takes too long.
fn run_capture(mut cmd: Command, timeout: Duration) -> Option<String> {
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    hide_window(&mut cmd);
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut s = String::new();
        let _ = std::io::Read::read_to_string(&mut stdout, &mut s);
        s
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => thread::sleep(Duration::from_millis(40)),
            Err(_) => return None,
        }
    }
    reader.join().ok()
}

#[allow(unused_variables)]
fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
}

fn version_of(program: &Path) -> Option<String> {
    let mut cmd = Command::new(program);
    cmd.arg("--version").env("PATH", search_path());
    let out = run_capture(cmd, Duration::from_secs(8))?;
    let v = out.split_whitespace().find(|w| w.chars().next().is_some_and(|c| c.is_ascii_digit()))?;
    Some(v.to_string())
}

/// Some(true/false) when the program can say whether the user is signed in, None when it can't.
fn signed_in(agent: &str, program: &Path) -> Option<bool> {
    let mut cmd = Command::new(program);
    cmd.env("PATH", search_path());
    if agent == "codex" {
        // `codex login status` exits 0 only when signed in.
        cmd.args(["login", "status"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        hide_window(&mut cmd);
        let mut child = cmd.spawn().ok()?;
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return Some(status.success()),
                Ok(None) if start.elapsed() > Duration::from_secs(10) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                Ok(None) => thread::sleep(Duration::from_millis(40)),
                Err(_) => return None,
            }
        }
    }
    cmd.args(["auth", "status"]);
    let out = run_capture(cmd, Duration::from_secs(10))?;
    let flat: String = out.chars().filter(|c| !c.is_whitespace()).collect();
    if flat.contains("\"loggedIn\":true") {
        Some(true)
    } else if flat.contains("\"loggedIn\":false") {
        Some(false)
    } else {
        None
    }
}

/// The command that signs in: (program arguments, what to show the user).
fn login_args(agent: &str) -> Option<&'static [&'static str]> {
    match agent {
        "codex" => Some(&["login"]),
        "claude" => Some(&["auth", "login"]),
        _ => None,
    }
}

/// Opens a terminal window that runs the agent's own sign-in, which opens the browser.
#[tauri::command(async)]
pub fn agent_login(app: AppHandle, agent: String) -> Result<String, String> {
    let args = login_args(&agent).ok_or("Unknown agent")?;
    let label = if agent == "codex" { "Codex" } else { "Claude Code" };
    let program = find_program(&agent).ok_or(format!("{label} is not installed on this computer."))?;
    let shown = format!("{agent} {}", args.join(" "));
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let _ = std::fs::create_dir_all(&dir);
        let script = dir.join(format!("sign-in-{agent}.command"));
        let quoted = program.to_string_lossy().replace('\'', "'\\''");
        let body = format!("#!/bin/sh\nexport PATH='{}'\nclear\necho 'Signing in to {label} for LahLah Video. Your browser will open.'\n'{quoted}' {}\necho\necho 'Done. You can close this window and go back to LahLah Video.'\n", search_path().replace('\'', "'\\''"), args.join(" "));
        std::fs::write(&script, body).map_err(|e| e.to_string())?;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
        Command::new("/usr/bin/open").arg(&script).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    {
        let _ = &app;
        let mut cmd = Command::new("cmd");
        cmd.args(["/c", "start", "", "cmd", "/k"]).arg(&program).args(args);
        cmd.spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (&app, &program);
        return Err(format!("Open a terminal and run: {shown}"));
    }
    #[allow(unreachable_code)]
    Ok(shown)
}

fn voice_installed() -> bool {
    #[cfg(target_os = "macos")]
    {
        let mut places = vec![PathBuf::from("/Applications/LahLah Voice.app")];
        if let Some(home) = home_dir() {
            places.push(home.join("Applications/LahLah Voice.app"));
        }
        places.iter().any(|p| p.exists())
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// What the AI panel needs to know before the first message.
#[tauri::command(async)]
pub fn agent_detect(control: State<'_, ControlHandle>) -> Value {
    let describe = |name: &str| match find_program(name) {
        Some(p) => json!({ "path": p.to_string_lossy(), "version": version_of(&p), "signedIn": signed_in(name, &p) }),
        None => Value::Null,
    };
    json!({
        "claude": describe("claude"),
        "codex": describe("codex"),
        "node": find_program("node").is_some(),
        "apiEnabled": control.info()["enabled"],
        "voice": voice_installed(),
    })
}

// ---------------- building the command ----------------

/// How the agent starts the LahLah Video MCP server: (program, arguments).
fn mcp_server() -> (String, Vec<String>) {
    let node = find_program("node").map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| "node".into());
    // A local build wins: LAHLAH_MCP_SERVER, or mcp/dist/server.js when running from the repo.
    let local = std::env::var("LAHLAH_MCP_SERVER").ok().map(PathBuf::from).or_else(|| {
        cfg!(debug_assertions).then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../mcp/dist/server.js"))
    });
    if let Some(script) = local.filter(|p| p.is_file()) {
        return (node, vec![script.to_string_lossy().into_owned()]);
    }
    if cfg!(windows) {
        ("cmd".into(), vec!["/c".into(), "npx".into(), "-y".into(), MCP_PACKAGE.into()])
    } else {
        let npx = find_program("npx").map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| "npx".into());
        (npx, vec!["-y".into(), MCP_PACKAGE.into()])
    }
}

/// A TOML string for Codex's `-c key=value`: single-quoted (no escapes) unless it holds a quote.
fn toml_str(s: &str) -> String {
    if !s.contains('\'') && !s.contains('\n') {
        format!("'{s}'")
    } else {
        format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n"))
    }
}

fn valid_session(id: &str) -> bool {
    // Never starts with a dash, so it can not be read as another flag.
    id.len() <= 64 && id.starts_with(|c: char| c.is_ascii_alphanumeric()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub struct Launch<'a> {
    pub agent: &'a str,
    pub access: &'a str,
    /// A CODEX_MODELS id or "default". Claude Code ignores it.
    pub model: &'a str,
    pub session: Option<&'a str>,
    /// Path of the JSON file that tells Claude Code how to start the MCP server.
    pub mcp_config: &'a str,
    pub mcp: (&'a str, &'a [String]),
    pub control_file: &'a str,
}

/// Arguments for one headless turn. The message itself goes in on stdin.
pub fn build_args(l: &Launch) -> Result<Vec<String>, String> {
    if let Some(id) = l.session {
        if !valid_session(id) {
            return Err("That chat can not be continued. Start a new chat.".into());
        }
    }
    let full = match l.access {
        "edit" => false,
        "full" => true,
        other => return Err(format!("Unknown access level: {other}")),
    };
    let s = |v: &str| v.to_string();
    match l.agent {
        "claude" => {
            let mut a = vec![s("-p"), s("--verbose"), s("--output-format"), s("stream-json"), s("--include-partial-messages")];
            a.extend([s("--append-system-prompt"), s(SYSTEM_PROMPT), s("--mcp-config"), s(l.mcp_config)]);
            if full {
                // The user's own MCP servers and skills stay available (Higgsfield, hand-off skills).
                a.extend([s("--permission-mode"), s("bypassPermissions")]);
            } else {
                a.extend([s("--strict-mcp-config"), s("--permission-mode"), s("default")]);
                a.extend([s("--tools"), s("Read,Glob,Grep")]);
                a.extend([s("--allowedTools"), format!("mcp__{MCP_NAME},Read,Glob,Grep")]);
            }
            if let Some(id) = l.session {
                a.extend([s("--resume"), s(id)]);
            }
            Ok(a)
        }
        "codex" => {
            let mut a = vec![s("exec")];
            if let Some(id) = l.session {
                a.extend([s("resume"), s(id)]);
            }
            a.extend([s("--json"), s("--skip-git-repo-check")]);
            let model = codex_model(l.model)?;
            let mut c = |kv: String| a.extend([s("-c"), kv]);
            if let Some(m) = model {
                c(format!("model={}", toml_str(m)));
            }
            c(format!("sandbox_mode={}", toml_str(if full { "workspace-write" } else { "read-only" })));
            if full {
                c(s("sandbox_workspace_write.network_access=true"));
            }
            c(format!("approval_policy={}", toml_str("never")));
            let server = format!("mcp_servers.{MCP_NAME}");
            c(format!("{server}.command={}", toml_str(l.mcp.0)));
            c(format!("{server}.args=[{}]", l.mcp.1.iter().map(|x| toml_str(x)).collect::<Vec<_>>().join(",")));
            c(format!("{server}.env={{LAHLAH_VIDEO_CONTROL_FILE={}}}", toml_str(l.control_file)));
            // Without this, `approval_policy=never` refuses every editor tool that changes something.
            c(format!("{server}.default_tools_approval_mode={}", toml_str("approve")));
            a.push(s("-")); // read the message from stdin
            Ok(a)
        }
        other => Err(format!("Unknown agent: {other}")),
    }
}

/// Codex has no system-prompt flag, so the first message of a chat carries the brief.
pub fn build_input(agent: &str, session: Option<&str>, context: &str, prompt: &str) -> String {
    let mut text = String::new();
    if agent == "codex" && session.is_none() {
        text.push_str(SYSTEM_PROMPT);
        text.push_str("\n\n");
    }
    if !context.trim().is_empty() {
        text.push_str(context.trim());
        text.push_str("\n\n");
    }
    text.push_str(prompt.trim());
    text.push('\n');
    text
}

// ---------------- running ----------------

fn workspace(app: &AppHandle) -> PathBuf {
    let base = app.path().video_dir().or_else(|_| app.path().document_dir()).unwrap_or_else(|_| std::env::temp_dir());
    let dir = base.join("LahLah Video").join("AI");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Starts one turn. Returns a run id; output arrives as `agent://line`, the end as `agent://exit`.
#[tauri::command(async)]
pub fn agent_send(
    app: AppHandle,
    state: State<'_, AgentState>,
    control: State<'_, ControlHandle>,
    agent: String,
    access: String,
    model: Option<String>,
    prompt: String,
    context: Option<String>,
    session: Option<String>,
) -> Result<u64, String> {
    if prompt.trim().is_empty() {
        return Err("Type or say what you want to change.".into());
    }
    let label = if agent == "codex" { "Codex" } else { "Claude Code" };
    let program = find_program(&agent).filter(|_| agent == "claude" || agent == "codex").ok_or(format!("{label} is not installed on this computer."))?;
    let info = control.info();
    if info["enabled"] != json!(true) {
        return Err("Turn on Settings › API › Allow API control so the AI can edit this video.".into());
    }
    let control_file = info["controlFile"].as_str().unwrap_or_default().to_string();
    let (mcp_cmd, mcp_args) = mcp_server();

    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let _ = std::fs::create_dir_all(&data);
    let mcp_config = data.join("agent-mcp.json");
    let doc = json!({ "mcpServers": { MCP_NAME: { "command": mcp_cmd, "args": mcp_args, "env": { "LAHLAH_VIDEO_CONTROL_FILE": control_file } } } });
    std::fs::write(&mcp_config, serde_json::to_string_pretty(&doc).unwrap_or_default()).map_err(|e| e.to_string())?;

    let args = build_args(&Launch {
        agent: &agent,
        access: &access,
        model: model.as_deref().unwrap_or("default"),
        session: session.as_deref(),
        mcp_config: &mcp_config.to_string_lossy(),
        mcp: (&mcp_cmd, &mcp_args),
        control_file: &control_file,
    })?;
    let input = build_input(&agent, session.as_deref(), context.as_deref().unwrap_or(""), &prompt);

    let mut cmd = Command::new(&program);
    cmd.args(&args).current_dir(workspace(&app)).env("PATH", search_path());
    let run = state.next.fetch_add(1, Ordering::SeqCst) + 1;
    let (lines, done) = (app.clone(), app.clone());
    let child = spawn_streaming(
        cmd,
        input,
        move |err, line| {
            let _ = lines.emit("agent://line", json!({ "run": run, "err": err, "line": line }));
        },
        move |code| {
            if let Some(st) = done.try_state::<AgentState>() {
                st.runs.lock().unwrap().remove(&run);
            }
            let _ = done.emit("agent://exit", json!({ "run": run, "code": code }));
        },
    )
    .map_err(|e| format!("Could not start {label}: {e}"))?;
    state.runs.lock().unwrap().insert(run, child);
    Ok(run)
}

/// Starts `cmd`, writes `input` to its stdin, and reports each non-empty line of stdout
/// (`false`) and stderr (`true`), then the exit code once both streams have closed.
fn spawn_streaming(
    mut cmd: Command,
    input: String,
    on_line: impl Fn(bool, String) + Send + Sync + 'static,
    on_exit: impl FnOnce(Option<i32>) + Send + 'static,
) -> std::io::Result<Arc<Mutex<Child>>> {
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_window(&mut cmd);
    let mut child = cmd.spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        thread::spawn(move || {
            let _ = stdin.write_all(input.as_bytes());
        });
    }
    let on_line = Arc::new(on_line);
    let forward = |stream: Option<Box<dyn std::io::Read + Send>>, err: bool| {
        let on_line = on_line.clone();
        thread::spawn(move || {
            if let Some(s) = stream {
                for line in BufReader::new(s).lines().map_while(Result::ok) {
                    if !line.trim().is_empty() {
                        on_line(err, line);
                    }
                }
            }
        })
    };
    let out_thread = forward(child.stdout.take().map(|s| Box::new(s) as _), false);
    let err_thread = forward(child.stderr.take().map(|s| Box::new(s) as _), true);
    let child = Arc::new(Mutex::new(child));
    let waiter = child.clone();
    thread::spawn(move || {
        let _ = out_thread.join();
        let _ = err_thread.join();
        on_exit(waiter.lock().unwrap().wait().ok().and_then(|s| s.code()));
    });
    Ok(child)
}

#[tauri::command]
pub fn agent_stop(state: State<'_, AgentState>, run: u64) {
    if let Some(child) = state.runs.lock().unwrap().get(&run) {
        let _ = child.lock().unwrap().kill();
    }
}

/// Stops every agent still running (app exit).
pub fn shutdown(state: &AgentState) {
    for child in state.runs.lock().unwrap().values() {
        let _ = child.lock().unwrap().kill();
    }
}

// ---------------- LahLah Voice mic button (macOS) ----------------

/// Starts or stops hands-free dictation in LahLah Voice. It types into the box in front, and
/// answers with `voice://state` events: "listening", "working" or "idle".
///
/// LahLah Voice only hears the toggle while it is open, so a closed one is opened first (in the
/// background, so this app stays in front, which LahLah Voice requires). Async: it may wait a few
/// seconds for LahLah Voice to start, and must not hold the main thread.
#[tauri::command(async)]
pub fn voice_toggle() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        voice::ensure_running()?;
        voice::toggle();
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("LahLah Voice runs on the Mac. On Windows, click in the box and press Win + H.".into())
    }
}

/// Call once from the main thread: forwards LahLah Voice's state to the web view.
#[allow(unused_variables)]
pub fn watch_voice(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    voice::watch(app.clone());
}

#[cfg(target_os = "macos")]
mod voice {
    use std::ffi::{c_char, c_void, CStr, CString};
    use std::sync::OnceLock;
    use tauri::{AppHandle, Emitter};

    // LahLah Voice: NovaVoiceCore `RemoteControl`.
    const TOGGLE: &str = "com.tertiaryinfotech.lahlahvoice.toggleDictation";
    const STATE: &str = "com.tertiaryinfotech.lahlahvoice.state";
    const UTF8: u32 = 0x0800_0100;
    const DELIVER_IMMEDIATELY: isize = 4;

    type Ref = *const c_void;
    type Callback = extern "C" fn(center: Ref, observer: *mut c_void, name: Ref, object: Ref, user_info: Ref);

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFNotificationCenterGetDistributedCenter() -> Ref;
        fn CFNotificationCenterAddObserver(center: Ref, observer: Ref, callback: Callback, name: Ref, object: Ref, behavior: isize);
        fn CFNotificationCenterPostNotification(center: Ref, name: Ref, object: Ref, user_info: Ref, deliver_immediately: u8);
        fn CFStringCreateWithCString(alloc: Ref, c_str: *const c_char, encoding: u32) -> Ref;
        fn CFStringGetCString(string: Ref, buffer: *mut c_char, size: isize, encoding: u32) -> u8;
        fn CFRelease(cf: Ref);
    }

    static APP: OnceLock<AppHandle> = OnceLock::new();

    fn cf_string(s: &str) -> Ref {
        let c = CString::new(s).unwrap_or_default();
        unsafe { CFStringCreateWithCString(std::ptr::null(), c.as_ptr(), UTF8) }
    }

    const BUNDLE_ID: &str = "com.tertiaryinfotech.novavoice.mac";

    fn is_running() -> bool {
        std::process::Command::new("/usr/bin/pgrep")
            .args(["-x", "LahLah Voice"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    /// Opens LahLah Voice in the background when it is closed and waits until it is listening
    /// for the toggle.
    pub fn ensure_running() -> Result<(), String> {
        if is_running() {
            return Ok(());
        }
        let opened = std::process::Command::new("/usr/bin/open")
            .args(["-g", "-b", BUNDLE_ID])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !opened {
            return Err("LahLah Voice could not be opened. Open it from Applications, then press the mic again.".into());
        }
        for _ in 0..40 {
            if is_running() {
                // The process is up before it has registered for the toggle.
                std::thread::sleep(std::time::Duration::from_millis(1500));
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        Err("LahLah Voice did not start. Open it from Applications, then press the mic again.".into())
    }

    pub fn toggle() {
        unsafe {
            let name = cf_string(TOGGLE);
            CFNotificationCenterPostNotification(CFNotificationCenterGetDistributedCenter(), name, std::ptr::null(), std::ptr::null(), 1);
            CFRelease(name);
        }
    }

    extern "C" fn on_state(_center: Ref, _observer: *mut c_void, _name: Ref, object: Ref, _info: Ref) {
        if object.is_null() {
            return;
        }
        let mut buf = [0 as c_char; 64];
        let ok = unsafe { CFStringGetCString(object, buf.as_mut_ptr(), buf.len() as isize, UTF8) };
        if ok == 0 {
            return;
        }
        let state = unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned();
        if let Some(app) = APP.get() {
            let _ = app.emit("voice://state", state);
        }
    }

    pub fn watch(app: AppHandle) {
        if APP.set(app).is_err() {
            return;
        }
        unsafe {
            let name = cf_string(STATE);
            CFNotificationCenterAddObserver(CFNotificationCenterGetDistributedCenter(), std::ptr::null(), on_state, name, std::ptr::null(), DELIVER_IMMEDIATELY);
            CFRelease(name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn launch<'a>(agent: &'a str, access: &'a str, session: Option<&'a str>, mcp_args: &'a [String]) -> Launch<'a> {
        Launch { agent, access, model: "astra-6.3", session, mcp_config: "/data/agent-mcp.json", mcp: ("npx", mcp_args), control_file: "/data/Application Support/control.json" }
    }

    #[test]
    fn claude_edit_mode_only_gets_the_editor_and_read_tools() {
        let mcp = vec!["-y".to_string(), MCP_PACKAGE.to_string()];
        let a = build_args(&launch("claude", "edit", None, &mcp)).unwrap();
        let has = |x: &str| a.iter().any(|v| v == x);
        assert!(has("-p") && has("stream-json") && has("--strict-mcp-config"));
        assert!(has("mcp__lahlah-video,Read,Glob,Grep"));
        assert!(!has("bypassPermissions") && !has("--resume"));
    }

    #[test]
    fn claude_full_access_and_resume() {
        let a = build_args(&launch("claude", "full", Some("4326b193-1e48-4025-bb3f-c71a87b15f06"), &[])).unwrap();
        assert!(a.windows(2).any(|w| w == ["--permission-mode", "bypassPermissions"]));
        assert!(a.windows(2).any(|w| w == ["--resume", "4326b193-1e48-4025-bb3f-c71a87b15f06"]));
        assert!(!a.iter().any(|v| v == "--strict-mcp-config"));
    }

    #[test]
    fn codex_reads_stdin_and_gets_the_mcp_server() {
        let mcp = vec!["-y".to_string(), MCP_PACKAGE.to_string()];
        let a = build_args(&launch("codex", "edit", Some("01a1f6be-d26b-7480"), &mcp)).unwrap();
        assert_eq!(&a[..3], ["exec", "resume", "01a1f6be-d26b-7480"]);
        assert_eq!(a.last().unwrap(), "-");
        assert!(a.contains(&"sandbox_mode='read-only'".to_string()));
        assert!(a.contains(&"model='gpt-6.3-astra'".to_string()));
        assert!(a.contains(&"mcp_servers.lahlah-video.command='npx'".to_string()));
        assert!(a.contains(&"mcp_servers.lahlah-video.default_tools_approval_mode='approve'".to_string()));
        assert!(a.contains(&format!("mcp_servers.lahlah-video.args=['-y','{MCP_PACKAGE}']")));
        assert!(a.contains(&"mcp_servers.lahlah-video.env={LAHLAH_VIDEO_CONTROL_FILE='/data/Application Support/control.json'}".to_string()));
    }

    #[test]
    fn rejects_what_the_web_view_must_not_choose() {
        assert!(build_args(&launch("bash", "edit", None, &[])).is_err());
        assert!(build_args(&launch("claude", "root", None, &[])).is_err());
        assert!(build_args(&launch("claude", "edit", Some("x; rm -rf ~"), &[])).is_err());
        assert!(build_args(&launch("claude", "edit", Some("--dangerously-skip-permissions"), &[])).is_err());
    }

    #[test]
    fn codex_model_comes_from_the_list() {
        assert_eq!(codex_model("default"), Ok(None));
        assert!(codex_model("x' -c sandbox_mode='danger-full-access").is_err());
    }

    #[test]
    fn the_system_prompt_survives_cmd_exe() {
        assert!(!SYSTEM_PROMPT.contains('"') && !SYSTEM_PROMPT.contains('\n') && !SYSTEM_PROMPT.contains('%'));
    }

    #[test]
    fn codex_first_message_carries_the_brief() {
        let first = build_input("codex", None, "[Editor: Kopi, 31.5 s]", "add a crossfade");
        assert!(first.starts_with(SYSTEM_PROMPT) && first.contains("[Editor: Kopi, 31.5 s]\n\nadd a crossfade"));
        assert_eq!(build_input("codex", Some("abc"), "", "undo"), "undo\n");
        assert_eq!(build_input("claude", None, "", "undo"), "undo\n");
    }

    #[cfg(unix)]
    #[test]
    fn streams_stdin_stdout_stderr_and_the_exit_code() {
        use std::sync::mpsc;
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "cat; echo; echo oops >&2; exit 3"]);
        let (tx, rx) = mpsc::channel();
        let (line_tx, exit_tx) = (Mutex::new(tx.clone()), tx);
        spawn_streaming(
            cmd,
            "{\"type\":\"a\"}\n\n{\"type\":\"b\"}".into(),
            move |err, line| line_tx.lock().unwrap().send((err, line, None)).unwrap(),
            move |code| exit_tx.send((false, String::new(), Some(code))).unwrap(),
        )
        .unwrap();
        let mut out = Vec::new();
        let mut errs = Vec::new();
        loop {
            let (err, line, exit) = rx.recv_timeout(Duration::from_secs(10)).expect("the run should end");
            if let Some(code) = exit {
                assert_eq!(code, Some(3));
                break;
            }
            if err { errs.push(line) } else { out.push(line) }
        }
        assert_eq!(out, ["{\"type\":\"a\"}", "{\"type\":\"b\"}"]);
        assert_eq!(errs, ["oops"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_stopped_run_still_reports_its_end() {
        use std::sync::mpsc;
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "exec sleep 30"]);
        let (tx, rx) = mpsc::channel();
        let child = spawn_streaming(cmd, String::new(), |_, _| {}, move |code| tx.send(code).unwrap()).unwrap();
        child.lock().unwrap().kill().unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(10)).expect("exit is reported"), None);
    }

    #[test]
    fn sign_in_commands() {
        assert_eq!(login_args("codex"), Some(&["login"][..]));
        assert_eq!(login_args("claude"), Some(&["auth", "login"][..]));
        assert_eq!(login_args("sh"), None);
    }

    #[test]
    fn toml_strings() {
        assert_eq!(toml_str("C:\\Users\\me"), "'C:\\Users\\me'");
        assert_eq!(toml_str("it's"), "\"it's\"");
    }
}
