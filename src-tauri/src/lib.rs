// LahLah Video desktop shell. The editor is the React app in ../src; this file wires up the
// plugins it needs (files, dialogs, the bundled FFmpeg sidecar, web downloads, opening links and
// folders, lahlahvideo:// deep links), the local control API in control.rs and the AI panel's
// Claude Code / Codex launcher in agent.rs, direct YouTube uploads in youtube.rs, and posting to
// several networks at once through SocialPost in socialpost.rs. updates.rs keeps the app up to date.

mod agent;
mod control;
mod media;
mod socialpost;
mod updates;
mod youtube;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // A second launch (e.g. a lahlahvideo:// link on Windows) hands its URL to the running app.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }

    let app = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            control::control_reply,
            control::api_info,
            control::api_set_enabled,
            control::api_regenerate_key,
            agent::agent_detect,
            agent::agent_send,
            agent::agent_login,
            agent::agent_stop,
            agent::voice_toggle,
            media::missing_files,
            youtube::youtube_status,
            youtube::youtube_configure,
            youtube::youtube_connect,
            youtube::youtube_disconnect,
            youtube::youtube_upload,
            youtube::youtube_cancel,
            socialpost::socialpost_status,
            socialpost::socialpost_configure,
            socialpost::socialpost_forget,
            socialpost::socialpost_profiles,
            socialpost::socialpost_publish,
            socialpost::socialpost_result,
            socialpost::socialpost_cancel,
            updates::update_state,
            updates::update_check,
            updates::update_download,
            updates::update_install,
            updates::update_set_auto
        ])
        .setup(|app| {
            // macOS registers the scheme from Info.plist; Windows and Linux register at runtime.
            #[cfg(any(windows, target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = app.deep_link().register_all();
            }
            updates::start(app.handle());
            let handle = control::start(app.handle());
            app.manage(handle);
            app.manage(agent::AgentState::default());
            app.manage(youtube::YoutubeState::default());
            app.manage(socialpost::SocialpostState::default());
            agent::watch_voice(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building LahLah Video");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(ctl) = handle.try_state::<control::ControlHandle>() {
                ctl.shutdown();
            }
            if let Some(agents) = handle.try_state::<agent::AgentState>() {
                agent::shutdown(&agents);
            }
            updates::finish(handle);
        }
    });
}
