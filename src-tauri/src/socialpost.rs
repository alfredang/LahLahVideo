//! Post a finished MP4 to YouTube, Instagram and TikTok in one go through SocialPost, the user's own
//! (self-hosted) social media software. REST only: GET /api/uploadposts/me, POST /api/upload,
//! GET /api/uploadposts/status.
//!
//! socialpost.json in the app-data folder (user-only permissions) holds the address and the API key.
//! The key is never logged, never handed back to the page, and only ever sent to that address: over
//! https (http is for this computer only), with redirects off.
//!
//! Posting is public. Nothing here decides to post: the page calls `socialpost_publish` only from the
//! button under the full summary, and the local control API has no route to it.

use futures_util::stream;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_http::reqwest::{self, header, multipart, Body, Client, StatusCode};

/// The software's name and usual address, shared with the page. A rename is one edit there.
const SERVICE: &str = include_str!("../../src/lib/social-service.json");
const NETWORKS: [&str; 3] = ["youtube", "instagram", "tiktok"];
const CHUNK: usize = 256 * 1024;
/// SocialPost answers only after every network has taken the video.
const POST_TIMEOUT: Duration = Duration::from_secs(45 * 60);

fn default_url() -> String {
    serde_json::from_str::<Value>(SERVICE).ok().and_then(|v| v["baseUrl"].as_str().map(String::from)).unwrap_or_default()
}

#[derive(Default)]
pub struct SocialpostState {
    cancel: Arc<AtomicBool>,
    busy: AtomicBool,
}

#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
struct Account {
    base_url: String,
    api_key: String,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PublishRequest {
    path: String,
    title: String,
    description: String,
    /// The profile (a set of connected accounts) in SocialPost.
    profile: String,
    networks: Vec<String>,
    /// ISO-8601, or empty to post now.
    scheduled: Option<String>,
    /// Sent as Idempotency-Key: the same key twice makes one post.
    key: String,
}

struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn account_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("socialpost.json"))
}

fn load_from(file: &Path) -> Result<Account, String> {
    match fs::read_to_string(file) {
        // The parser's own message could quote the file, so it is not passed on.
        Ok(text) => serde_json::from_str(&text).map_err(|_| "socialpost.json is damaged. Remove the key in Settings and add it again.".to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Account::default()),
        Err(e) => Err(e.to_string()),
    }
}

fn save_to(file: &Path, account: &Account) -> Result<(), String> {
    let text = serde_json::to_string_pretty(account).map_err(|e| e.to_string())?;
    crate::control::write_private(file, &text).map_err(|e| e.to_string())
}

fn status_of(a: &Account) -> Value {
    json!({
        "configured": !a.api_key.is_empty(),
        "baseUrl": if a.base_url.is_empty() { default_url() } else { a.base_url.clone() },
    })
}

/// The address without a trailing slash. Refuses anything that would send the key in the clear.
fn check_base(raw: &str) -> Result<String, String> {
    let raw = if raw.trim().is_empty() { default_url() } else { raw.trim().to_string() };
    let url = tauri::Url::parse(&raw).map_err(|_| "Type the full address, starting with https://.".to_string())?;
    let host = url.host_str().unwrap_or("");
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    if host.is_empty() || !(url.scheme() == "https" || (url.scheme() == "http" && local)) {
        return Err("The address must start with https://, so your key is not sent in the clear.".into());
    }
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("Use the plain address only, for example https://post.example.com.".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

fn auth(key: &str) -> Result<header::HeaderValue, String> {
    let mut v = header::HeaderValue::from_str(&format!("Apikey {key}")).map_err(|_| "That key has characters a key cannot have. Copy it again.".to_string())?;
    v.set_sensitive(true);
    Ok(v)
}

fn client() -> Result<Client, String> {
    // No redirects: the key goes to the address the user typed and nowhere else.
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}

fn server_words(status: StatusCode, v: &Value) -> String {
    if status == StatusCode::UNAUTHORIZED {
        return "The key was not accepted. Copy it again, or make a new one.".into();
    }
    if status.is_redirection() {
        return format!("That address sends visitors somewhere else ({}). Type the final address.", status.as_u16());
    }
    match v["error"].as_str() {
        Some(e) => e.chars().take(400).collect(),
        None => format!("The server answered {} without saying why.", status.as_u16()),
    }
}

async fn get(http: &Client, a: &Account, path: &str, query: &[(&str, &str)]) -> Result<Value, String> {
    let mut url = tauri::Url::parse(&format!("{}{path}", a.base_url)).map_err(|e| e.to_string())?;
    if !query.is_empty() {
        url.query_pairs_mut().extend_pairs(query);
    }
    let res = http
        .get(url.as_str())
        .header(header::AUTHORIZATION, auth(&a.api_key)?)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("Could not reach the server: {}", e.without_url()))?;
    let status = res.status();
    let v: Value = serde_json::from_str(&res.text().await.unwrap_or_default()).unwrap_or(Value::Null);
    if !status.is_success() || v["success"] != json!(true) {
        return Err(server_words(status, &v));
    }
    Ok(v)
}

/// Profile names only. The answer also holds the account's email, which the page has no use for.
async fn profiles(http: &Client, a: &Account) -> Result<Vec<String>, String> {
    let v = get(http, a, "/api/uploadposts/me", &[]).await?;
    Ok(v["profiles"].as_array().map(|l| l.iter().filter_map(|p| p.as_str().map(String::from)).collect()).unwrap_or_default())
}

/// SocialPost strips one double quote from each end of a text field, so give it one to strip.
fn keep_quotes(s: &str) -> String {
    if s.starts_with('"') || s.ends_with('"') {
        format!("\"{s}\"")
    } else {
        s.to_string()
    }
}

fn check_request(r: &PublishRequest) -> Result<(), String> {
    let title = r.title.trim();
    if title.is_empty() || title.chars().count() > 100 {
        return Err("The title needs 1 to 100 characters.".into());
    }
    if r.profile.trim().is_empty() {
        return Err("Choose a profile.".into());
    }
    if r.networks.is_empty() || r.networks.iter().any(|n| !NETWORKS.contains(&n.as_str())) {
        return Err("Choose YouTube, Instagram or TikTok.".into());
    }
    if r.key.len() < 16 {
        return Err("This post has no safety key, so it was not sent.".into());
    }
    if !r.path.to_lowercase().ends_with(".mp4") {
        return Err("Only an exported MP4 can be posted.".into());
    }
    Ok(())
}

/// What the page needs to say what happened. `outcome` is:
/// - "answered": the server told us, see `body`;
/// - "refused": the server turned it down before posting anything, see `error`;
/// - "unknown": the connection broke or the gateway gave up, so it may or may not be posted.
fn outcome(kind: &str, error: Option<String>, body: Value) -> Value {
    json!({ "outcome": kind, "error": error, "body": body })
}

fn read_answer(status: StatusCode, text: &str) -> Value {
    let v: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    // 422 means every network refused it, and says why for each one.
    if v["request_id"].is_string() && (status.is_success() || status == StatusCode::UNPROCESSABLE_ENTITY) {
        return outcome("answered", None, v);
    }
    if status.is_client_error() && status != StatusCode::REQUEST_TIMEOUT {
        let words = if status == StatusCode::PAYLOAD_TOO_LARGE { "The server says the video is too large. Export it at 1080p or 720p.".into() } else { server_words(status, &v) };
        return outcome("refused", Some(words), Value::Null);
    }
    if status.is_redirection() {
        return outcome("refused", Some(server_words(status, &v)), Value::Null);
    }
    outcome("unknown", Some(format!("The server stopped answering ({}).", status.as_u16())), Value::Null)
}

async fn publish(http: &Client, a: &Account, r: &PublishRequest, progress: impl Fn(f64) + Send + Sync + 'static, cancel: Arc<AtomicBool>) -> Result<Value, String> {
    check_request(r)?;
    let file = fs::File::open(&r.path).map_err(|e| format!("Could not open the exported video: {e}"))?;
    let total = file.metadata().map_err(|e| e.to_string())?.len();
    if total == 0 {
        return Err("The exported video is empty.".into());
    }
    // Set only when we stop before the last byte, so the server cannot have a whole video to post.
    let aborted = Arc::new(AtomicBool::new(false));
    let gave_up = aborted.clone();
    let body = stream::try_unfold((file, 0u64), move |(mut file, sent)| {
        let step = (|| {
            if sent < total && cancel.load(Ordering::SeqCst) {
                gave_up.store(true, Ordering::SeqCst);
                return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "cancelled"));
            }
            let mut buf = vec![0u8; CHUNK];
            let n = file.read(&mut buf)?;
            buf.truncate(n);
            Ok(buf)
        })();
        let next = step.map(|buf| {
            if buf.is_empty() {
                return None;
            }
            let sent = sent + buf.len() as u64;
            progress(sent as f64 / total as f64);
            Some((buf, (file, sent)))
        });
        async move { next }
    });
    let name = Path::new(&r.path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "video.mp4".into());
    let part = multipart::Part::stream_with_length(Body::wrap_stream(body), total).file_name(name).mime_str("video/mp4").map_err(|e| e.to_string())?;
    let mut form = multipart::Form::new()
        .text("user", r.profile.clone())
        .text("title", keep_quotes(r.title.trim()))
        .text("description", keep_quotes(r.description.trim()));
    for n in &r.networks {
        form = form.text("platform[]", n.clone());
    }
    if let Some(when) = r.scheduled.as_deref().filter(|s| !s.is_empty()) {
        form = form.text("scheduled_date", when.to_string());
    }
    let sent = http
        .post(format!("{}/api/upload", a.base_url))
        .header(header::AUTHORIZATION, auth(&a.api_key)?)
        .header("Idempotency-Key", &r.key)
        .multipart(form.part("video", part))
        .timeout(POST_TIMEOUT)
        .send()
        .await;
    match sent {
        Ok(res) => {
            let status = res.status();
            Ok(match res.text().await {
                Ok(text) => read_answer(status, &text),
                Err(_) => outcome("unknown", Some("The connection broke while the server was answering.".into()), Value::Null),
            })
        }
        Err(_) if aborted.load(Ordering::SeqCst) => Ok(outcome("refused", Some("Cancelled. Nothing was posted.".into()), Value::Null)),
        Err(e) if e.is_connect() => Ok(outcome("refused", Some(format!("Could not reach the server: {}", e.without_url())), Value::Null)),
        Err(e) => Ok(outcome("unknown", Some(format!("The connection broke: {}", e.without_url())), Value::Null)),
    }
}

fn ready(app: &AppHandle) -> Result<Account, String> {
    let mut a = load_from(&account_file(app)?)?;
    if a.api_key.is_empty() {
        return Err("Add your key in Settings first.".into());
    }
    // Checked again on the way out, in case the file was edited by hand.
    a.base_url = check_base(&a.base_url)?;
    Ok(a)
}

#[tauri::command]
pub fn socialpost_status(app: AppHandle) -> Result<Value, String> {
    Ok(status_of(&load_from(&account_file(&app)?)?))
}

/// Check the address and key with the server, then save them. An empty key keeps the saved one, but
/// only for the same address: a saved key is never sent to a new place.
#[tauri::command]
pub async fn socialpost_configure(app: AppHandle, base_url: String, api_key: String) -> Result<Value, String> {
    let file = account_file(&app)?;
    let account = next_account(&load_from(&file)?, &base_url, &api_key)?;
    let list = profiles(&client()?, &account).await?;
    save_to(&file, &account)?;
    let mut v = status_of(&account);
    v["profiles"] = json!(list);
    Ok(v)
}

fn next_account(old: &Account, base_url: &str, api_key: &str) -> Result<Account, String> {
    let base_url = check_base(base_url)?;
    let api_key = match api_key.trim() {
        "" if old.api_key.is_empty() => return Err("Paste your key first.".into()),
        "" if check_base(&old.base_url)? != base_url => return Err("Paste the key for the new address. The saved one belongs to the old address.".into()),
        "" => old.api_key.clone(),
        k => k.to_string(),
    };
    Ok(Account { base_url, api_key })
}

#[tauri::command]
pub fn socialpost_forget(app: AppHandle) -> Result<Value, String> {
    let file = account_file(&app)?;
    let mut account = load_from(&file).unwrap_or_default();
    account.api_key.clear();
    save_to(&file, &account)?;
    Ok(status_of(&account))
}

#[tauri::command]
pub async fn socialpost_profiles(app: AppHandle) -> Result<Vec<String>, String> {
    profiles(&client()?, &ready(&app)?).await
}

/// How an earlier post is doing.
#[tauri::command]
pub async fn socialpost_result(app: AppHandle, request_id: String) -> Result<Value, String> {
    get(&client()?, &ready(&app)?, "/api/uploadposts/status", &[("request_id", &request_id)]).await
}

#[tauri::command]
pub fn socialpost_cancel(state: State<'_, SocialpostState>) {
    state.cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn socialpost_publish(app: AppHandle, state: State<'_, SocialpostState>, request: PublishRequest) -> Result<Value, String> {
    if state.busy.swap(true, Ordering::SeqCst) {
        return Err("Another video is still being sent.".into());
    }
    let _busy = Busy(&state.busy);
    state.cancel.store(false, Ordering::SeqCst);
    let account = ready(&app)?;
    let window = app.clone();
    publish(
        &client()?,
        &account,
        &request,
        move |f| {
            let _ = window.emit("socialpost-progress", f);
        },
        state.cancel.clone(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct Seen {
        method: String,
        url: String,
        auth: String,
        key: String,
        body: Vec<u8>,
    }

    /// A stand-in for SocialPost. Each request gets the next (status, body).
    fn server(answers: Vec<(u16, &'static str)>) -> (String, Arc<Mutex<Vec<Seen>>>) {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr().to_ip().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for ((status, text), mut req) in answers.into_iter().zip(server.incoming_requests()) {
                let mut body = Vec::new();
                let _ = req.as_reader().read_to_end(&mut body);
                let head = |name: &'static str| req.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.to_string()).unwrap_or_default();
                log.lock().unwrap().push(Seen { method: req.method().to_string(), url: req.url().into(), auth: head("Authorization"), key: head("Idempotency-Key"), body });
                let mut res = tiny_http::Response::from_string(text).with_status_code(status);
                if status == 302 {
                    res = res.with_header(tiny_http::Header::from_bytes(&b"Location"[..], &b"http://127.0.0.1:9/elsewhere"[..]).unwrap());
                }
                let _ = req.respond(res);
            }
        });
        (base, seen)
    }

    fn account(base: &str) -> Account {
        Account { base_url: base.into(), api_key: "up_test_not_a_real_key".into() }
    }

    fn video(name: &str, bytes: &[u8]) -> String {
        let path = std::env::temp_dir().join(format!("lahlah-sp-{}-{name}.mp4", std::process::id()));
        fs::write(&path, bytes).unwrap();
        path.to_string_lossy().into_owned()
    }

    fn request(path: String) -> PublishRequest {
        PublishRequest {
            path,
            title: "The Last Cup, Episode 1".into(),
            description: "\"Kindness. Cute.\" #microdrama".into(),
            profile: "demo".into(),
            networks: vec!["youtube".into(), "instagram".into(), "tiktok".into()],
            scheduled: None,
            key: "lahlah-0123456789abcdef".into(),
        }
    }

    fn send(base: &str, r: &PublishRequest, cancel: bool) -> (Result<Value, String>, f64) {
        let last = Arc::new(Mutex::new(0.0));
        let p = last.clone();
        let out = tauri::async_runtime::block_on(publish(&client().unwrap(), &account(base), r, move |f| *p.lock().unwrap() = f, Arc::new(AtomicBool::new(cancel))));
        let f = *last.lock().unwrap();
        (out, f)
    }

    #[test]
    fn key_only_travels_over_https_or_on_this_computer() {
        assert_eq!(check_base(" https://post.example.com/ ").unwrap(), "https://post.example.com");
        assert_eq!(check_base("https://example.com/social/").unwrap(), "https://example.com/social");
        assert_eq!(check_base("").unwrap(), default_url());
        assert!(check_base("http://localhost:3000").is_ok());
        assert!(check_base("http://127.0.0.1:3000").is_ok());
        for bad in ["http://post.example.com", "http://localhost.example.com", "http://192.168.1.4", "ftp://localhost", "post.example.com", "https://me:pw@example.com", "https://example.com/?a=1"] {
            assert!(check_base(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn saved_key_stays_private_and_with_its_own_address() {
        let old = account("https://post.example.com");
        assert_eq!(next_account(&old, "https://post.example.com/", "").unwrap().api_key, old.api_key);
        assert!(next_account(&old, "https://other.example.com", "").is_err());
        assert_eq!(next_account(&old, "https://other.example.com", " new ").unwrap().api_key, "new");
        assert!(next_account(&Account::default(), "", "").is_err());

        let shown = status_of(&old).to_string();
        assert!(!shown.contains(&old.api_key), "{shown}");
        assert!(!format!("{:?}", auth(&old.api_key).unwrap()).contains(&old.api_key));

        let file = std::env::temp_dir().join(format!("lahlah-sp-{}.json", std::process::id()));
        save_to(&file, &old).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(load_from(&file).unwrap().api_key, old.api_key);
        fs::write(&file, "{\"apiKey\":\"up_test_not_a_real_key\"").unwrap();
        assert!(!load_from(&file).err().unwrap().contains("up_test"));
        let _ = fs::remove_file(&file);
    }

    #[test]
    fn lists_profiles_and_drops_the_email() {
        let (base, seen) = server(vec![(200, r#"{"success":true,"email":"a@example.com","profiles":["demo","second"]}"#), (401, r#"{"success":false,"error":"Invalid"}"#), (302, "")]);
        let http = client().unwrap();
        let ask = || tauri::async_runtime::block_on(profiles(&http, &account(&base)));
        assert_eq!(ask().unwrap(), ["demo", "second"]);
        assert!(ask().unwrap_err().contains("key was not accepted"));
        assert!(ask().unwrap_err().contains("somewhere else"));
        let seen = seen.lock().unwrap();
        assert_eq!((seen[0].method.as_str(), seen[0].url.as_str(), seen[0].auth.as_str()), ("GET", "/api/uploadposts/me", "Apikey up_test_not_a_real_key"));
    }

    #[test]
    fn posts_the_file_and_every_field() {
        let (base, seen) = server(vec![(200, r#"{"success":true,"request_id":"r1","status":"partial","results":{"youtube":{"success":true,"url":"https://youtu.be/x"},"tiktok":{"success":false,"error":"No TikTok account connected"}}}"#)]);
        let bytes: Vec<u8> = (0..700_000u32).map(|i| i as u8).collect();
        let mut r = request(video("full", &bytes));
        r.scheduled = Some("2027-01-02T09:00:00.000Z".into());
        let (out, progress) = send(&base, &r, false);
        let _ = fs::remove_file(&r.path);
        let out = out.unwrap();
        assert_eq!(out["outcome"], "answered");
        assert_eq!(out["body"]["results"]["youtube"]["url"], "https://youtu.be/x");
        assert_eq!(progress, 1.0);

        let seen = seen.lock().unwrap();
        assert_eq!((seen[0].method.as_str(), seen[0].url.as_str(), seen[0].key.as_str()), ("POST", "/api/upload", "lahlah-0123456789abcdef"));
        assert!(seen[0].body.windows(bytes.len()).any(|w| w == bytes.as_slice()), "the video arrives whole");
        let text = String::from_utf8_lossy(&seen[0].body).into_owned();
        for part in ["name=\"user\"\r\n\r\ndemo", "name=\"title\"\r\n\r\nThe Last Cup, Episode 1", "name=\"description\"\r\n\r\n\"\"Kindness. Cute.\" #microdrama\"", "name=\"scheduled_date\"\r\n\r\n2027-01-02T09:00:00.000Z", "name=\"video\"; filename=\"lahlah-sp-"] {
            assert!(text.contains(part), "{part}");
        }
        assert_eq!(text.matches("name=\"platform[]\"").count(), 3);
        assert!(!text.contains("up_test"), "the key is a header, never a field");
    }

    #[test]
    fn says_whether_anything_can_have_been_posted() {
        let (base, _) = server(vec![
            (422, r#"{"success":false,"request_id":"r2","status":"failed","results":{"youtube":{"success":false,"error":"x"}}}"#),
            (404, r#"{"success":false,"error":"Profile \"demo\" not found."}"#),
            (429, r#"{"success":false,"error":"Monthly upload quota reached"}"#),
            (413, "<html>"),
            (504, "<html>gateway timeout</html>"),
            (200, "<html>not our server</html>"),
        ]);
        let r = request(video("small", b"0123456789"));
        let kinds: Vec<(String, String)> = (0..6)
            .map(|_| {
                let v = send(&base, &r, false).0.unwrap();
                (v["outcome"].as_str().unwrap().to_string(), v["error"].as_str().unwrap_or("").to_string())
            })
            .collect();
        assert_eq!(kinds.iter().map(|k| k.0.as_str()).collect::<Vec<_>>(), ["answered", "refused", "refused", "refused", "unknown", "unknown"]);
        assert!(kinds[1].1.contains("not found"));
        assert!(kinds[3].1.contains("too large"));

        // Cancelled before the video had left, and nobody home.
        let (idle, seen) = server(vec![(200, "{}")]);
        let v = send(&idle, &r, true).0.unwrap();
        assert_eq!((v["outcome"].as_str(), v["error"].as_str()), (Some("refused"), Some("Cancelled. Nothing was posted.")));
        assert!(seen.lock().unwrap().iter().all(|s| !String::from_utf8_lossy(&s.body).contains("0123456789")));
        assert_eq!(send("http://127.0.0.1:9", &r, false).0.unwrap()["outcome"], "refused");
        let _ = fs::remove_file(&r.path);
    }

    #[test]
    fn refuses_a_bad_request_before_sending() {
        let path = video("bad", b"x");
        let ok = request(path.clone());
        assert!(check_request(&ok).is_ok());
        for bad in [
            PublishRequest { title: " ".into(), ..ok.clone() },
            PublishRequest { title: "x".repeat(101), ..ok.clone() },
            PublishRequest { profile: "".into(), ..ok.clone() },
            PublishRequest { networks: vec![], ..ok.clone() },
            PublishRequest { networks: vec!["facebook".into()], ..ok.clone() },
            PublishRequest { key: "".into(), ..ok.clone() },
            PublishRequest { path: "/etc/hosts".into(), ..ok.clone() },
        ] {
            assert!(check_request(&bad).is_err());
        }
        let _ = fs::remove_file(path);
    }

    #[test]
    fn quotes_survive() {
        assert_eq!(keep_quotes("Kopi"), "Kopi");
        assert_eq!(keep_quotes("\"Kopi\" now"), "\"\"Kopi\" now\"");
    }
}
