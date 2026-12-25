//! A thin client for the one request Hark makes: ask for a design plan as
//! JSON and stream it back. It builds the body, posts it, reads the stream
//! and returns typed errors, like `hark-notes` does for summaries.
//!
//! The key is built into the app, masked (see `build.rs`). It lives in a
//! local `String` only while a request is built, and it is never logged, put
//! in an error or sent to the webview.

mod body;
mod error;
mod images;
mod key;
mod notes;
mod sse;

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use reqwest::header::{HeaderValue, CONTENT_TYPE, RETRY_AFTER};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::time::timeout;

pub use body::{Effort, MODEL, URL};
pub use error::{from_event_type, from_status, DesignError};
pub use images::{Picture, PictureRef, MAX_PICTURES};
pub use key::{has_key, unmask};
pub use notes::{Notes, NotesFormat, MAX_DOCX_BYTES, MAX_PDF_BYTES, MAX_TEXT_CHARS};
pub use sse::{SseParser, Throttle, Usage};

/// What the webview asks for.
#[derive(Debug, Clone, Deserialize)]
pub struct DesignRequest {
    /// The system prompt.
    pub system: String,
    /// The operator's text and the content list.
    pub user: String,
    /// The JSON schema the reply must match.
    pub schema: Value,
    /// Pictures the model should see.
    #[serde(default)]
    pub pictures: Vec<PictureRef>,
    /// The operator's notes file, by path. Hark Builder only.
    #[serde(default)]
    pub notes: Option<PathBuf>,
    /// Thinking effort for this request. Defaults to `Medium`.
    #[serde(default)]
    pub effort: Effort,
}

/// What the webview hears while a job runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DesignEvent {
    /// Slides started in the reply so far.
    Progress { slides: usize },
    /// Tokens used, sent once when the reply is complete.
    Usage {
        input_tokens: u64,
        output_tokens: u64,
    },
}

/// How long each stage may take.
#[derive(Debug, Clone, Copy)]
pub struct Timeouts {
    /// Opening the connection.
    pub connect: Duration,
    /// Waiting for the reply to start, or for the next bytes of it.
    pub idle: Duration,
    /// The whole job.
    pub total: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            connect: Duration::from_secs(10),
            idle: Duration::from_secs(60),
            total: Duration::from_secs(240),
        }
    }
}

/// The reply, as the command returns it.
#[derive(Debug, Clone)]
pub struct DesignOutput {
    /// The JSON text of the plan.
    pub text: String,
    pub usage: Usage,
}

/// Run a design job against the real service. Blocking work (reading the
/// notes file, shrinking pictures) happens on a blocking thread.
pub async fn design(
    req: DesignRequest,
    data_dir: &Path,
    on_event: impl FnMut(DesignEvent),
) -> Result<DesignOutput, DesignError> {
    let key = key::key().ok_or(DesignError::NoKey)?;
    let (body, pdf) = request_body(req, data_dir).await?;
    run(URL, &key, &body, &Timeouts::default(), on_event)
        .await
        .map_err(|e| blame_pdf(e, pdf))
}

/// A 400 is blamed on the PDF when one went with the request, since it is the
/// one thing in the body the operator chose. Without one it stays a
/// `BadRequest`: waiting won't fix it (an empty credit balance answers 400 too),
/// so it must not read as a passing outage.
fn blame_pdf(e: DesignError, pdf: Option<String>) -> DesignError {
    match (e, pdf) {
        (DesignError::BadRequest, Some(name)) => DesignError::NotesRejected { name },
        (e, _) => e,
    }
}

/// The service's own reason for a failed request, for the log. The body is
/// the service's error JSON, which never holds the key.
async fn failure_reason(resp: &mut reqwest::Response) -> String {
    let mut raw = Vec::new();
    while raw.len() < 4096 {
        match timeout(Duration::from_secs(2), resp.chunk()).await {
            Ok(Ok(Some(c))) => raw.extend_from_slice(&c),
            _ => break,
        }
    }
    let Ok(v) = serde_json::from_slice::<Value>(&raw) else {
        return "no readable reason".into();
    };
    let kind = v["error"]["type"].as_str().unwrap_or("unknown");
    let message: String = v["error"]["message"]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(300)
        .collect();
    format!("{kind}: {message}")
}

/// Build the JSON body: read the notes file and shrink pictures first. The
/// second value is the PDF's file name when one is in the body.
async fn request_body(
    req: DesignRequest,
    data_dir: &Path,
) -> Result<(Value, Option<String>), DesignError> {
    let dir = data_dir.to_path_buf();
    let DesignRequest {
        system,
        user,
        schema,
        pictures,
        notes,
        effort,
    } = req;
    tokio::task::spawn_blocking(move || {
        let notes = notes.map(|p| notes::read(&p)).transpose()?;
        let pics = images::prepare(&dir, &pictures);
        let pdf = match &notes {
            Some(Notes::Pdf { name, .. }) => Some(name.clone()),
            _ => None,
        };
        let content = body::content_blocks(&user, &pics, notes.as_ref());
        Ok((body::build_body(&system, &content, &schema, effort), pdf))
    })
    .await
    .map_err(|_| DesignError::Unavailable)?
}

/// Extra time for the request to go up before the reply can start: one second
/// for every 64 kB, a 512 kbit/s uplink. A 10 MB notes PDF is about 13 MB
/// sent, so it gets about three and a half minutes more.
fn upload_time(bytes: usize) -> Duration {
    Duration::from_secs((bytes / 65_536) as u64)
}

/// The client in `kept`, made now if there is none yet. One that couldn't be made is not
/// kept, so the next build tries again.
fn kept_client(
    kept: &OnceLock<reqwest::Client>,
    make: impl FnOnce() -> reqwest::Result<reqwest::Client>,
) -> Result<reqwest::Client, DesignError> {
    if let Some(client) = kept.get() {
        return Ok(client.clone());
    }
    let client = make().map_err(|e| {
        log::error!("couldn't start a secure connection: {e}");
        DesignError::Failed
    })?;
    Ok(kept.get_or_init(|| client).clone())
}

/// One client for every job, so its TLS and HTTP/2 connections stay pooled across
/// consecutive builds and retries.
fn shared_client(connect: Duration) -> Result<reqwest::Client, DesignError> {
    static DEFAULT_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    let own = OnceLock::new();
    let kept = if connect == Timeouts::default().connect {
        &DEFAULT_CLIENT
    } else {
        &own
    };
    kept_client(kept, || {
        reqwest::Client::builder()
            .connect_timeout(connect)
            .pool_idle_timeout(Duration::from_secs(90))
            .build()
    })
}

/// The URL is a parameter so a test can point it at a local stub.
async fn run(
    url: &str,
    key: &str,
    body: &Value,
    t: &Timeouts,
    mut on_event: impl FnMut(DesignEvent),
) -> Result<DesignOutput, DesignError> {
    let payload = serde_json::to_vec(body).map_err(|_| DesignError::BadRequest)?;
    let upload = upload_time(payload.len());
    let started = Instant::now();
    let left = || (t.total + upload).saturating_sub(started.elapsed());

    let client = shared_client(t.connect)?;
    let mut key_value = HeaderValue::from_str(key).map_err(|_| DesignError::Auth)?;
    // Keeps the key out of any Debug output of the request.
    key_value.set_sensitive(true);

    let send = client
        .post(url)
        .header("x-api-key", key_value)
        .header("anthropic-version", body::VERSION)
        .header(CONTENT_TYPE, "application/json")
        .body(payload)
        .send();
    // Nothing back before the stream starts is the connection's fault, once
    // the request has had time to go up.
    let Ok(Ok(mut resp)) = timeout((t.idle + upload).min(left()), send).await else {
        return Err(DesignError::Offline);
    };

    let status = resp.status();
    let request_id = resp
        .headers()
        .get("request-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("none")
        .to_string();
    if !status.is_success() {
        let retry_after = resp
            .headers()
            .get(RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<u64>().ok());
        let reason = failure_reason(&mut resp).await;
        log::warn!(
            "design request failed: status {} request-id {request_id}: {reason}",
            status.as_u16()
        );
        return Err(from_status(status.as_u16(), retry_after));
    }

    let mut parser = SseParser::default();
    let mut throttle = Throttle::new();
    loop {
        let wait = t.idle.min(left());
        if wait.is_zero() {
            log::warn!("design request ran past its limit: request-id {request_id}");
            return Err(DesignError::TimedOut);
        }
        match timeout(wait, resp.chunk()).await {
            Ok(Ok(Some(bytes))) => parser.feed(&bytes),
            Ok(Ok(None)) => break,
            // A stall, or a connection that dropped partway through the reply.
            Ok(Err(_)) | Err(_) => {
                log::warn!("design reply stalled: request-id {request_id}");
                return Err(DesignError::TimedOut);
            }
        }
        if let Some(e) = parser.error() {
            log::warn!("design stream error {e}: request-id {request_id}");
            return Err(e.clone());
        }
        let slides = parser.slides();
        if throttle.offer(Instant::now(), slides) {
            on_event(DesignEvent::Progress { slides });
        }
        if parser.done() {
            break;
        }
    }

    if throttle.flush(parser.slides()) {
        on_event(DesignEvent::Progress {
            slides: parser.slides(),
        });
    }
    let (text, usage) = parser.finish().inspect_err(|e| {
        log::warn!("design reply not usable ({e}): request-id {request_id}");
    })?;
    log::info!(
        "design reply: {} in, {} out tokens, request-id {request_id}",
        usage.input_tokens,
        usage.output_tokens
    );
    on_event(DesignEvent::Usage {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
    });
    Ok(DesignOutput { text, usage })
}

#[cfg(test)]
mod tests;
