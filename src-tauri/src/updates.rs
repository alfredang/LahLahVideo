// The app keeps itself up to date from the latest GitHub release. The same file is in LahLah Video and LahLah Drama.
//
// It looks for a newer version 10 seconds after the start and every 4 hours, and downloads it when "Update
// automatically" is on. The new version is put in place when the app quits, or at once with "Restart to update":
// nothing ever restarts by itself. The plugin refuses a download that is not signed with our key.

use serde::Serialize;
use std::{fs, path::PathBuf, sync::Mutex, thread, time::Duration};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const FIRST_CHECK: Duration = Duration::from_secs(10);
const CHECK_EVERY: Duration = Duration::from_secs(4 * 3600);

/// What the window shows. `status` is one of: none, unsupported, checking, current, available, downloading, ready, error.
#[derive(Clone, Serialize)]
pub struct Info {
    status: &'static str,
    version: String,
    percent: u8,
    error: String,
    auto: bool,
    current: String,
}

pub struct Updates(Mutex<Inner>);

struct Inner {
    info: Info,
    update: Option<Update>,
    restart: bool,
}

fn settings_file(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("updates.json"))
}

fn package_file(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("update.package"))
}

/// The switch is on until someone turns it off.
fn read_auto(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text).ok().and_then(|v| v["auto"].as_bool()).unwrap_or(true)
}

/// Why this copy cannot replace itself, or None when it can.
fn blocked(exe: &str, debug: bool) -> Option<&'static str> {
    if debug {
        return Some("Updates come with the installed app.");
    }
    // Opened from the disk image, or from the read-only copy macOS makes of an app that was never moved.
    if exe.starts_with("/Volumes/") || exe.contains("/AppTranslocation/") {
        return Some("Move the app to your Applications folder to get updates.");
    }
    None
}

fn reason(e: impl std::fmt::Display) -> String {
    e.to_string().lines().next().unwrap_or("unknown error").chars().take(200).collect()
}

/// Changes what the window shows, and tells it.
fn change(app: &AppHandle, edit: impl FnOnce(&mut Inner)) -> Info {
    let info = {
        let updates = app.state::<Updates>();
        let mut inner = updates.0.lock().unwrap();
        edit(&mut inner);
        inner.info.clone()
    };
    if let (Some(window), Ok(json)) = (app.get_webview_window("main"), serde_json::to_string(&info)) {
        let _ = window.eval(format!("window.dispatchEvent(new CustomEvent('lahlah-update', {{ detail: {json} }}))"));
    }
    info
}

fn show(inner: &mut Inner, status: &'static str, version: &str, percent: u8, error: String) {
    inner.info = Info { status, version: version.into(), percent, error, ..inner.info.clone() };
}

/// Moves from one of `from` to `to` in one step, so two checks or two downloads never run at once.
fn enter(app: &AppHandle, from: &[&str], to: &'static str) -> bool {
    let mut entered = false;
    change(app, |inner| {
        if from.contains(&inner.info.status) {
            let version = if to == "downloading" { inner.info.version.clone() } else { String::new() };
            show(inner, to, &version, 0, String::new());
            entered = true;
        }
    });
    entered
}

async fn check(app: &AppHandle) {
    if !enter(app, &["none", "current", "available", "error"], "checking") {
        return;
    }
    let found = match app.updater_builder().timeout(Duration::from_secs(60)).build() {
        Ok(updater) => updater.check().await,
        Err(e) => Err(e),
    };
    let info = change(app, |inner| match found {
        Ok(Some(update)) => {
            show(inner, "available", &update.version.clone(), 0, String::new());
            inner.update = Some(update);
        }
        Ok(None) => show(inner, "current", "", 0, String::new()),
        Err(e) => show(inner, "error", "", 0, reason(e)),
    });
    if info.status == "available" && info.auto {
        download(app).await;
    }
}

async fn download(app: &AppHandle) {
    if !enter(app, &["available"], "downloading") {
        return;
    }
    let Some(update) = app.state::<Updates>().0.lock().unwrap().update.clone() else { return };
    let (mut got, mut shown) = (0u64, 0u8);
    let result = update
        .download(
            |chunk, total| {
                got += chunk as u64;
                let percent = total.filter(|t| *t > 0).map_or(0, |t| (got * 100 / t).min(100) as u8);
                if percent > shown {
                    shown = percent;
                    change(app, |inner| inner.info.percent = percent);
                }
            },
            || {},
        )
        .await
        .map_err(reason)
        .and_then(|bytes| {
            // On disk until the app quits, rather than in memory for days.
            let file = package_file(app).ok_or("no folder for the download")?;
            fs::create_dir_all(file.parent().unwrap()).map_err(reason)?;
            fs::write(file, bytes).map_err(reason)
        });
    change(app, |inner| match result {
        Ok(()) => show(inner, "ready", &update.version, 100, String::new()),
        Err(e) => show(inner, "error", &update.version, 0, e),
    });
    // For tests and for computers nobody sits at: the same as pressing "Restart to update".
    if std::env::var_os("LAHLAH_UPDATE_NOW").is_some() {
        install(app);
    }
}

fn install(app: &AppHandle) {
    let info = change(app, |inner| inner.restart = inner.info.status == "ready");
    if info.status == "ready" {
        app.request_restart(); // `finish` runs on the way out
    }
}

/// Call this in `setup`, before the window opens.
pub fn start(app: &AppHandle) {
    let auto = settings_file(app).and_then(|f| fs::read_to_string(f).ok()).is_none_or(|text| read_auto(&text));
    let exe = std::env::current_exe().unwrap_or_default();
    let why = blocked(&exe.to_string_lossy(), cfg!(debug_assertions));
    let info = Info {
        status: if why.is_some() { "unsupported" } else { "none" },
        version: String::new(),
        percent: 0,
        error: why.unwrap_or_default().into(),
        auto,
        current: app.package_info().version.to_string(),
    };
    app.manage(Updates(Mutex::new(Inner { info, update: None, restart: false })));
    if let Some(file) = package_file(app) {
        let _ = fs::remove_file(file);
    }
    if why.is_some() {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(FIRST_CHECK);
        loop {
            tauri::async_runtime::block_on(check(&app));
            thread::sleep(CHECK_EVERY);
        }
    });
}

/// Call this last when the app ends (`RunEvent::Exit`): it puts a downloaded version in place.
/// On Windows it starts the installer and never returns.
pub fn finish(app: &AppHandle) {
    let Some(updates) = app.try_state::<Updates>() else { return };
    let (update, restart) = {
        let mut inner = updates.0.lock().unwrap();
        if inner.info.status != "ready" {
            return;
        }
        (inner.update.take(), inner.restart)
    };
    let (Some(update), Some(file)) = (update, package_file(app)) else { return };
    let result = fs::read(&file).map_err(reason).and_then(|bytes| {
        let _ = fs::remove_file(&file);
        update.restart_after_install(restart).install(bytes).map_err(reason)
    });
    if let Err(e) = result {
        eprintln!("The update could not be installed: {e}");
    }
}

#[tauri::command]
pub fn update_state(updates: State<'_, Updates>) -> Info {
    updates.0.lock().unwrap().info.clone()
}

#[tauri::command]
pub async fn update_check(app: AppHandle) {
    check(&app).await;
}

#[tauri::command]
pub async fn update_download(app: AppHandle) {
    download(&app).await;
}

#[tauri::command]
pub fn update_install(app: AppHandle) {
    install(&app);
}

#[tauri::command]
pub async fn update_set_auto(app: AppHandle, on: bool) -> Result<(), String> {
    let file = settings_file(&app).ok_or("no settings folder")?;
    fs::create_dir_all(file.parent().unwrap()).map_err(reason)?;
    fs::write(file, serde_json::json!({ "auto": on }).to_string()).map_err(reason)?;
    let info = change(&app, |inner| inner.info.auto = on);
    if on && info.status == "available" {
        download(&app).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_switch_is_on_until_someone_turns_it_off() {
        assert!(read_auto(""));
        assert!(read_auto("{}"));
        assert!(read_auto(r#"{"auto":true}"#));
        assert!(!read_auto(r#"{"auto":false}"#));
    }

    #[test]
    fn only_an_installed_copy_updates_itself() {
        assert!(blocked("/Applications/LahLah.app/Contents/MacOS/lahlah", false).is_none());
        assert!(blocked(r"C:\Users\a\AppData\Local\LahLah\lahlah.exe", false).is_none());
        assert!(blocked("/Volumes/LahLah/LahLah.app/Contents/MacOS/lahlah", false).is_some());
        assert!(blocked("/private/var/folders/x/T/AppTranslocation/1/d/LahLah.app/Contents/MacOS/lahlah", false).is_some());
        assert!(blocked("/Applications/LahLah.app/Contents/MacOS/lahlah", true).is_some());
    }

    #[test]
    fn a_failure_is_one_short_line() {
        assert_eq!(reason("no network\nmore"), "no network");
        assert_eq!(reason("x".repeat(500)).len(), 200);
    }
}
