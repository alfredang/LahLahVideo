//! Direct YouTube uploads with the user's own Google OAuth client (type "Desktop app").
//!
//! Sign-in happens in the user's normal browser: we open Google's consent page, Google redirects to
//! a one-shot listener on 127.0.0.1, and the code is exchanged with PKCE. Only the `youtube.upload`
//! scope is requested, so the app can add videos and nothing else. The upload uses YouTube's
//! resumable protocol in 8 MB pieces, so a dropped connection continues where it stopped.
//!
//! youtube.json in the app-data folder (user-only permissions) holds the client id, client secret
//! and refresh token. None of them is logged or sent anywhere but Google.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_http::reqwest::{self, header, Client, StatusCode};
use tauri_plugin_opener::OpenerExt;

const SCOPE: &str = "https://www.googleapis.com/auth/youtube.upload";
const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const UPLOAD_URL: &str = "https://www.googleapis.com/upload/youtube/v3/videos";
/// Must be a multiple of 256 KB (YouTube's rule).
const CHUNK: u64 = 8 * 1024 * 1024;
const MAX_RETRIES: u32 = 5;
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(240);

#[derive(Default)]
pub struct YoutubeState {
    cancel: AtomicBool,
    busy: AtomicBool,
}

#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
struct Account {
    client_id: String,
    client_secret: String,
    refresh_token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadRequest {
    path: String,
    title: String,
    description: String,
    tags: Vec<String>,
    privacy: String,
    made_for_kids: bool,
}

/// Clears the busy flag however the command ends.
struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn begin(state: &YoutubeState) -> Result<Busy<'_>, String> {
    if state.busy.swap(true, Ordering::SeqCst) {
        return Err("YouTube is already busy with another sign-in or upload.".into());
    }
    state.cancel.store(false, Ordering::SeqCst);
    Ok(Busy(&state.busy))
}

fn account_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("youtube.json"))
}

fn load(app: &AppHandle) -> Result<Account, String> {
    match fs::read_to_string(account_file(app)?) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("youtube.json is damaged: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Account::default()),
        Err(e) => Err(e.to_string()),
    }
}

fn save(app: &AppHandle, account: &Account) -> Result<(), String> {
    let text = serde_json::to_string_pretty(account).map_err(|e| e.to_string())?;
    crate::control::write_private(&account_file(app)?, &text).map_err(|e| e.to_string())
}

fn status_of(a: &Account) -> Value {
    json!({ "configured": !a.client_id.is_empty(), "connected": !a.refresh_token.is_empty(), "clientId": a.client_id })
}

fn client() -> Result<Client, String> {
    // 308 means "send the next piece" here, not a redirect.
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}

fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn with_query(base: &str, pairs: &[(&str, &str)]) -> Result<String, String> {
    tauri::Url::parse_with_params(base, pairs).map(String::from).map_err(|e| e.to_string())
}

fn form_body(pairs: &[(&str, &str)]) -> Result<String, String> {
    let url = with_query("http://localhost/", pairs)?;
    Ok(url.split_once('?').map(|(_, q)| q.to_string()).unwrap_or_default())
}

/// Google's own words for an error, without the request we sent.
fn google_error(status: StatusCode, body: &str) -> String {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let detail = v["error"]["message"]
        .as_str()
        .or_else(|| v["error_description"].as_str())
        .or_else(|| v["error"].as_str())
        .unwrap_or("no details");
    format!("Google answered {}: {}", status.as_u16(), detail)
}

async fn post_form(http: &Client, url: &str, pairs: &[(&str, &str)]) -> Result<Value, String> {
    let res = http
        .post(url)
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(form_body(pairs)?)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("Could not reach Google: {}", e.without_url()))?;
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(google_error(status, &text));
    }
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

/// Reads "GET /?code=...&state=... HTTP/1.1". None for unrelated requests such as /favicon.ico.
fn parse_callback(line: &str, want_state: &str) -> Option<Result<String, String>> {
    let path = line.split_whitespace().nth(1)?;
    let url = tauri::Url::parse(&format!("http://localhost{path}")).ok()?;
    let get = |k: &str| url.query_pairs().find(|(q, _)| q == k).map(|(_, v)| v.into_owned());
    if get("code").is_none() && get("error").is_none() {
        return None;
    }
    // Someone else's request must not finish (or cancel) our sign-in.
    if get("state").as_deref() != Some(want_state) {
        return None;
    }
    if let Some(e) = get("error") {
        return Some(Err(if e == "access_denied" { "Sign-in was cancelled.".into() } else { format!("Google said: {e}") }));
    }
    get("code").map(Ok)
}

/// Waits for Google's redirect. Runs on a blocking thread.
fn wait_for_code(listener: TcpListener, state: &str, cancelled: impl Fn() -> bool) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + SIGN_IN_TIMEOUT;
    while Instant::now() < deadline {
        if cancelled() {
            return Err("Sign-in was cancelled.".into());
        }
        let mut stream = match listener.accept() {
            Ok((s, _)) => s,
            Err(_) => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let mut buf = [0u8; 8192];
        let mut len = 0;
        while len < buf.len() && !buf[..len].contains(&b'\n') {
            match stream.read(&mut buf[len..]) {
                Ok(n) if n > 0 => len += n,
                _ => break,
            }
        }
        let text = String::from_utf8_lossy(&buf[..len]);
        let result = parse_callback(text.lines().next().unwrap_or(""), state);
        let message = match &result {
            Some(Ok(_)) => "YouTube is connected. You can close this tab and go back to LahLah Video.",
            Some(Err(_)) => "YouTube was not connected. Close this tab and try again in LahLah Video.",
            None => "Nothing to see here.",
        };
        let page = format!("<!doctype html><meta charset=utf-8><title>LahLah Video</title><body style=\"font:18px system-ui;display:grid;place-items:center;height:90vh\"><p>{message}</p>");
        let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", page.len(), page);
        if let Some(r) = result {
            return r;
        }
    }
    Err("Sign-in timed out. Try again.".into())
}

fn metadata(r: &UploadRequest) -> Result<Value, String> {
    let title = r.title.trim();
    if title.is_empty() || title.chars().count() > 100 {
        return Err("The YouTube title needs 1 to 100 characters.".into());
    }
    if title.contains(['<', '>']) || r.description.contains(['<', '>']) {
        return Err("YouTube does not allow < or > in the title or description.".into());
    }
    if r.description.len() > 5000 {
        return Err("The YouTube description is over 5000 bytes. Shorten it.".into());
    }
    if !["public", "unlisted", "private"].contains(&r.privacy.as_str()) {
        return Err("Choose Public, Unlisted or Private.".into());
    }
    Ok(json!({
        "snippet": { "title": title, "description": r.description, "tags": r.tags, "categoryId": "22" },
        "status": { "privacyStatus": r.privacy, "selfDeclaredMadeForKids": r.made_for_kids }
    }))
}

/// "bytes=0-8388607" -> 8388608, the next byte YouTube wants.
fn next_offset(range: Option<&str>) -> u64 {
    range.and_then(|r| r.rsplit('-').next()).and_then(|e| e.trim().parse::<u64>().ok()).map_or(0, |e| e + 1)
}

async fn pause(seconds: f64) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(Duration::from_secs_f64(seconds))).await;
}

struct Upload<'a> {
    http: &'a Client,
    endpoint: &'a str,
    token: &'a str,
    chunk: u64,
    /// First retry wait in seconds; doubles each time.
    backoff: f64,
}

impl Upload<'_> {
    async fn run(&self, path: &Path, meta: &Value, progress: impl Fn(f64), cancelled: impl Fn() -> bool) -> Result<String, String> {
        let mut file = fs::File::open(path).map_err(|e| format!("Could not open the exported video: {e}"))?;
        let total = file.metadata().map_err(|e| e.to_string())?.len();
        if total == 0 {
            return Err("The exported video is empty.".into());
        }
        let session = self.start(meta, total).await?;
        let mut offset = 0u64;
        let mut failures = 0u32;
        let mut ask = false;
        loop {
            if cancelled() {
                let _ = self.http.delete(&session).timeout(Duration::from_secs(10)).send().await;
                return Err("Upload cancelled.".into());
            }
            // After a hiccup, ask how much arrived ("bytes */total") before sending more.
            let (range, body) = if ask {
                (format!("bytes */{total}"), Vec::new())
            } else {
                let size = self.chunk.min(total - offset);
                let mut buf = vec![0u8; size as usize];
                file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
                file.read_exact(&mut buf).map_err(|e| format!("Could not read the video: {e}"))?;
                (format!("bytes {}-{}/{}", offset, offset + size - 1, total), buf)
            };
            let sent = self
                .http
                .put(&session)
                .header(header::AUTHORIZATION, format!("Bearer {}", self.token))
                .header(header::CONTENT_RANGE, range)
                .header(header::CONTENT_LENGTH, body.len())
                .body(body)
                .timeout(Duration::from_secs(600))
                .send()
                .await;
            let problem = match sent {
                Ok(res) if res.status().is_success() => {
                    let text = res.text().await.map_err(|e| e.without_url().to_string())?;
                    let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
                    progress(1.0);
                    return v["id"].as_str().map(String::from).ok_or_else(|| "YouTube took the video but returned no link. Check YouTube Studio.".into());
                }
                Ok(res) if res.status().as_u16() == 308 => {
                    let next = next_offset(res.headers().get(header::RANGE).and_then(|h| h.to_str().ok())).min(total);
                    // Only real progress resets the retry count, so a stuck session cannot loop for ever.
                    if next > offset || ask {
                        if next > offset {
                            failures = 0;
                        }
                        offset = next;
                        ask = next >= total;
                        progress(offset as f64 / total as f64);
                        if !ask {
                            continue;
                        }
                    }
                    "YouTube stopped accepting data".to_string()
                }
                Ok(res) if res.status().is_server_error() || res.status() == StatusCode::TOO_MANY_REQUESTS => format!("YouTube answered {}", res.status().as_u16()),
                Ok(res) => {
                    let status = res.status();
                    return Err(google_error(status, &res.text().await.unwrap_or_default()));
                }
                Err(e) => format!("Connection lost: {}", e.without_url()),
            };
            failures += 1;
            if failures > MAX_RETRIES {
                return Err(format!("{problem}. Gave up after {MAX_RETRIES} tries; the MP4 is still on your computer."));
            }
            pause(self.backoff * f64::from(1u32 << (failures - 1))).await;
            ask = true;
        }
    }

    async fn start(&self, meta: &Value, total: u64) -> Result<String, String> {
        let url = with_query(self.endpoint, &[("uploadType", "resumable"), ("part", "snippet,status")])?;
        let res = self
            .http
            .post(url)
            .header(header::AUTHORIZATION, format!("Bearer {}", self.token))
            .header(header::CONTENT_TYPE, "application/json; charset=UTF-8")
            .header("X-Upload-Content-Length", total)
            .header("X-Upload-Content-Type", "video/mp4")
            .body(meta.to_string())
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(|e| format!("Could not reach YouTube: {}", e.without_url()))?;
        let status = res.status();
        let location = res.headers().get(header::LOCATION).and_then(|h| h.to_str().ok()).map(String::from);
        if !status.is_success() {
            return Err(google_error(status, &res.text().await.unwrap_or_default()));
        }
        location.ok_or_else(|| "YouTube did not open an upload session.".into())
    }
}

#[tauri::command]
pub fn youtube_status(app: AppHandle) -> Result<Value, String> {
    Ok(status_of(&load(&app)?))
}

/// Save the user's own OAuth client. Changing it signs the old one out.
#[tauri::command]
pub fn youtube_configure(app: AppHandle, client_id: String, client_secret: String) -> Result<Value, String> {
    let client_id = client_id.trim().to_string();
    let client_secret = client_secret.trim().to_string();
    if !client_id.ends_with(".apps.googleusercontent.com") {
        return Err("A Google client ID ends with .apps.googleusercontent.com.".into());
    }
    if client_secret.is_empty() {
        return Err("Paste the client secret too.".into());
    }
    let account = Account { client_id, client_secret, refresh_token: String::new() };
    save(&app, &account)?;
    Ok(status_of(&account))
}

#[tauri::command]
pub async fn youtube_connect(app: AppHandle, state: State<'_, YoutubeState>) -> Result<Value, String> {
    let _busy = begin(&state)?;
    let mut account = load(&app)?;
    if account.client_id.is_empty() {
        return Err("Add your Google client ID first.".into());
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let redirect = format!("http://127.0.0.1:{}", listener.local_addr().map_err(|e| e.to_string())?.port());
    let verifier = random_token()?;
    let nonce = random_token()?;
    let url = with_query(
        AUTH_URL,
        &[
            ("client_id", &account.client_id),
            ("redirect_uri", &redirect),
            ("response_type", "code"),
            ("scope", SCOPE),
            ("code_challenge", &challenge(&verifier)),
            ("code_challenge_method", "S256"),
            ("state", &nonce),
            ("access_type", "offline"),
            ("prompt", "consent"),
        ],
    )?;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())?;
    let waiter = app.clone();
    let code = tauri::async_runtime::spawn_blocking(move || wait_for_code(listener, &nonce, || waiter.state::<YoutubeState>().cancel.load(Ordering::SeqCst)))
        .await
        .map_err(|e| e.to_string())??;
    let v = post_form(
        &client()?,
        TOKEN_URL,
        &[
            ("client_id", &account.client_id),
            ("client_secret", &account.client_secret),
            ("code", &code),
            ("code_verifier", &verifier),
            ("grant_type", "authorization_code"),
            ("redirect_uri", &redirect),
        ],
    )
    .await?;
    account.refresh_token = v["refresh_token"].as_str().ok_or("Google did not return a sign-in token. Try again.")?.to_string();
    save(&app, &account)?;
    Ok(status_of(&account))
}

/// Forget the sign-in here and ask Google to revoke it. The client id stays.
#[tauri::command]
pub async fn youtube_disconnect(app: AppHandle) -> Result<Value, String> {
    let mut account = load(&app)?;
    let token = std::mem::take(&mut account.refresh_token);
    save(&app, &account)?;
    if !token.is_empty() {
        let _ = post_form(&client()?, REVOKE_URL, &[("token", &token)]).await;
    }
    Ok(status_of(&account))
}

#[tauri::command]
pub fn youtube_cancel(state: State<'_, YoutubeState>) {
    state.cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn youtube_upload(app: AppHandle, state: State<'_, YoutubeState>, request: UploadRequest) -> Result<Value, String> {
    let _busy = begin(&state)?;
    let meta = metadata(&request)?;
    let mut account = load(&app)?;
    if account.refresh_token.is_empty() {
        return Err("Connect your YouTube account first.".into());
    }
    let http = client()?;
    let token = match post_form(
        &http,
        TOKEN_URL,
        &[
            ("client_id", &account.client_id),
            ("client_secret", &account.client_secret),
            ("refresh_token", &account.refresh_token),
            ("grant_type", "refresh_token"),
        ],
    )
    .await
    {
        Ok(v) => v["access_token"].as_str().ok_or("Google did not return an access token.")?.to_string(),
        Err(e) if e.starts_with("Google answered 400") => {
            // Revoked or expired: forget it, so the app offers Connect again.
            account.refresh_token.clear();
            save(&app, &account)?;
            return Err("Your YouTube sign-in has expired. Connect again, then upload.".into());
        }
        Err(e) => return Err(e),
    };
    let upload = Upload { http: &http, endpoint: UPLOAD_URL, token: &token, chunk: CHUNK, backoff: 1.0 };
    let id = upload
        .run(
            Path::new(&request.path),
            &meta,
            |f| {
                let _ = app.emit("youtube-progress", f);
            },
            || state.cancel.load(Ordering::SeqCst),
        )
        .await?;
    Ok(json!({ "id": id, "url": format!("https://youtu.be/{id}") }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    fn request(title: &str) -> UploadRequest {
        UploadRequest { path: String::new(), title: title.into(), description: "Hi".into(), tags: vec![], privacy: "private".into(), made_for_kids: false }
    }

    #[test]
    fn pkce_matches_rfc7636_example() {
        assert_eq!(challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[test]
    fn callback_needs_our_state() {
        assert_eq!(parse_callback("GET /?state=s&code=4%2Fabc HTTP/1.1", "s"), Some(Ok("4/abc".into())));
        assert_eq!(parse_callback("GET /?state=other&code=x HTTP/1.1", "s"), None);
        assert_eq!(parse_callback("GET /favicon.ico HTTP/1.1", "s"), None);
        assert!(matches!(parse_callback("GET /?state=s&error=access_denied HTTP/1.1", "s"), Some(Err(_))));
    }

    #[test]
    fn checks_metadata() {
        assert!(metadata(&request("")).is_err());
        assert!(metadata(&request("a < b")).is_err());
        assert!(metadata(&request(&"x".repeat(101))).is_err());
        assert_eq!(metadata(&request("Kopi")).unwrap()["status"]["privacyStatus"], "private");
    }

    #[test]
    fn reads_range_header() {
        assert_eq!(next_offset(Some("bytes=0-9")), 10);
        assert_eq!(next_offset(None), 0);
    }

    /// A stand-in for YouTube that fails once mid-way and keeps only part of one piece.
    #[test]
    fn resumable_upload_survives_errors() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr().to_ip().unwrap());
        let got = Arc::new(Mutex::new(Vec::<u8>::new()));
        let store = got.clone();
        let session = format!("{base}/session");
        std::thread::spawn(move || {
            let mut puts = 0;
            for mut req in server.incoming_requests() {
                let header = |name: &str, value: String| tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes()).unwrap();
                if *req.method() == tiny_http::Method::Post {
                    let _ = req.respond(tiny_http::Response::empty(200).with_header(header("Location", session.clone())));
                    continue;
                }
                let range = req.headers().iter().find(|h| h.field.equiv("Content-Range")).unwrap().value.to_string();
                let mut body = Vec::new();
                req.as_reader().read_to_end(&mut body).unwrap();
                puts += 1;
                let mut data = store.lock().unwrap();
                if puts == 2 {
                    data.extend_from_slice(&body[..3]); // only part of it arrived
                    let _ = req.respond(tiny_http::Response::empty(503));
                    continue;
                }
                if !range.starts_with("bytes */") {
                    let from: usize = range[6..].split('-').next().unwrap().parse().unwrap();
                    assert_eq!(from, data.len());
                    data.extend_from_slice(&body);
                }
                if data.len() == 25 {
                    let _ = req.respond(tiny_http::Response::from_string("{\"id\":\"vid123\"}"));
                } else {
                    let last = data.len() - 1;
                    let _ = req.respond(tiny_http::Response::empty(308).with_header(header("Range", format!("bytes=0-{last}"))));
                }
            }
        });
        let path = std::env::temp_dir().join(format!("lahlah-yt-{}.mp4", std::process::id()));
        let bytes: Vec<u8> = (0..25).collect();
        fs::write(&path, &bytes).unwrap();
        let http = client().unwrap();
        let up = Upload { http: &http, endpoint: &format!("{base}/videos"), token: "t", chunk: 10, backoff: 0.01 };
        let id = tauri::async_runtime::block_on(up.run(&path, &json!({}), |_| {}, || false));
        let _ = fs::remove_file(&path);
        assert_eq!(id.unwrap(), "vid123");
        assert_eq!(*got.lock().unwrap(), bytes);
    }
}
