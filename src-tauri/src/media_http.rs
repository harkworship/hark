//! Serves media files to the webviews over loopback HTTP, on Linux only.
//!
//! The Linux webview plays `<video>` through `GStreamer`, which has no source
//! for the `asset:` scheme, so a clip from `convertFileSrc` never loads. This
//! server hands out the same files on 127.0.0.1 instead, and the frontend's
//! `playable()` points each `<video>` at it.
//!
//! It lets through no more than `asset:` does: every path must pass the same
//! asset scope check, and `..` is refused. A random token in every URL keeps
//! other local programs and web pages from reading through it.
//!
//! Like `asset:`, it lets Hark's own pages read the pixels of what it sends
//! (CORS), which Pick from slide needs to read a video's colour.

use std::io::{ErrorKind, SeekFrom};
use std::net::{Ipv4Addr, TcpListener as StdListener};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderValue, Method, Response, StatusCode};
use axum::Router;
use percent_encoding::percent_decode_str;
use tauri::plugin::TauriPlugin;
use tauri::{Manager, Runtime};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

/// Whether a decoded file path may be served.
type Allowed = Arc<dyn Fn(&Path) -> bool + Send + Sync>;

struct Shared {
    /// `/<token>/`, the prefix every request path must start with.
    prefix: String,
    allowed: Allowed,
}

/// How much of a clip is read at a time. The usual 4 KB costs a trip to the
/// disk threads for every piece.
const READ_BYTES: usize = 64 * 1024;

/// `WebKitGTK` reads this to cap its download buffer by time. 0 caps it by size
/// only.
const BUFFER_TIME_VAR: &str = "WPE_SHELL_MEDIA_DISK_CACHE_SIZE_NSEC";

/// Keep a clip from stalling for good partway through. Run before any thread
/// starts, since it sets an environment variable, and the web process inherits it.
///
/// A clip that doesn't loop plays through `GStreamer`'s download buffer, and
/// `WebKitGTK` waits for that buffer to read 100% full. With a time cap set,
/// `GStreamer` raises the buffer's size once it learns the bitrate. From
/// loopback the whole file has arrived by then, nothing more comes in to
/// update the fill level, and it stays at a few percent: the clip pauses to
/// buffer and never resumes. With no time cap the size stays put and the full
/// download reads as full. A value the user has set is left alone.
pub fn tune_download_buffer() {
    if std::env::var_os(BUFFER_TIME_VAR).is_none() {
        std::env::set_var(BUFFER_TIME_VAR, "0");
    }
}

/// Bind the loopback port now and return a plugin that starts serving on it
/// and tells every webview the address. Binding before the app builds means
/// the address is known in time for the init script. If the port can't be
/// bound, the plugin only logs why, once logging is up, and videos fall back
/// to `asset:`.
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    let builder = tauri::plugin::Builder::new("media-http");
    let (listener, port) = match bind() {
        Ok(bound) => bound,
        Err(e) => {
            return builder
                .setup(move |_, _| {
                    log::error!("media server could not start, videos won't play: {e}");
                    Ok(())
                })
                .build();
        }
    };
    let token = uuid::Uuid::new_v4().simple().to_string();
    let base = format!("http://127.0.0.1:{port}/{token}");
    let script = format!(
        "window.__HARK_MEDIA__ = {};",
        serde_json::to_string(&base).unwrap_or_default()
    );

    builder
        .js_init_script(script)
        .setup(move |app, _api| {
            let scope = app.asset_protocol_scope();
            let allowed: Allowed = Arc::new(move |path| scope.is_allowed(path));
            tauri::async_runtime::spawn(async move {
                if let Err(e) = serve(listener, token, allowed).await {
                    log::error!("media server stopped, videos won't play: {e}");
                }
            });
            Ok(())
        })
        .build()
}

fn bind() -> std::io::Result<(StdListener, u16)> {
    let listener = StdListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    Ok((listener, port))
}

async fn serve(listener: StdListener, token: String, allowed: Allowed) -> std::io::Result<()> {
    let listener = tokio::net::TcpListener::from_std(listener)?;
    axum::serve(listener, router(&token, allowed)).await
}

fn router(token: &str, allowed: Allowed) -> Router {
    let shared = Arc::new(Shared {
        prefix: format!("/{token}/"),
        allowed,
    });
    Router::new().fallback(handle).with_state(shared)
}

/// The page origins allowed to read what the server sends: Hark's own
/// windows, and the dev server in a debug build.
fn readable_by(origin: &str) -> bool {
    origin == "tauri://localhost" || (cfg!(debug_assertions) && origin == "http://localhost:3000")
}

async fn handle(State(shared): State<Arc<Shared>>, req: Request) -> Response<Body> {
    let origin = req
        .headers()
        .get(header::ORIGIN)
        .filter(|o| o.to_str().is_ok_and(readable_by))
        .cloned();
    let mut res = respond(&shared, req).await;
    res.headers_mut()
        .insert(header::VARY, HeaderValue::from_static("Origin"));
    if let Some(origin) = origin {
        res.headers_mut()
            .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    res
}

async fn respond(shared: &Shared, req: Request) -> Response<Body> {
    let method = req.method().clone();
    if method != Method::GET && method != Method::HEAD {
        return status(StatusCode::METHOD_NOT_ALLOWED);
    }
    let Some(path) = file_path(req.uri().path(), &shared.prefix) else {
        return status(StatusCode::NOT_FOUND);
    };
    if !(shared.allowed)(&path) {
        log::warn!(
            "media server refused a path outside the asset scope: {}",
            path.display()
        );
        return status(StatusCode::FORBIDDEN);
    }

    let mut file = match tokio::fs::File::open(&path).await {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return status(StatusCode::NOT_FOUND),
        Err(e) => {
            log::warn!("media server can't open {}: {e}", path.display());
            return status(StatusCode::FORBIDDEN);
        }
    };
    let len = match file.metadata().await {
        Ok(meta) if meta.is_file() => meta.len(),
        _ => return status(StatusCode::NOT_FOUND),
    };

    let range = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());
    let (code, start, end) = match parse_range(range, len) {
        Span::Whole => (StatusCode::OK, 0, len),
        Span::Part(start, end) => (StatusCode::PARTIAL_CONTENT, start, end + 1),
        Span::Unsatisfiable => {
            let mut res = status(StatusCode::RANGE_NOT_SATISFIABLE);
            if let Ok(v) = HeaderValue::from_str(&format!("bytes */{len}")) {
                res.headers_mut().insert(header::CONTENT_RANGE, v);
            }
            return res;
        }
    };

    let mut res = Response::builder()
        .status(code)
        .header(header::CONTENT_TYPE, mime_of(&path))
        .header(header::CONTENT_LENGTH, end - start)
        .header(header::ACCEPT_RANGES, "bytes");
    if code == StatusCode::PARTIAL_CONTENT {
        res = res.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{}/{len}", end - 1),
        );
    }

    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        if start > 0 {
            if let Err(e) = file.seek(SeekFrom::Start(start)).await {
                log::warn!("media server can't seek {}: {e}", path.display());
                return status(StatusCode::INTERNAL_SERVER_ERROR);
            }
        }
        Body::from_stream(ReaderStream::with_capacity(file.take(end - start), READ_BYTES))
    };
    res.body(body)
        .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR))
}

fn status(code: StatusCode) -> Response<Body> {
    let mut res = Response::new(Body::empty());
    *res.status_mut() = code;
    res
}

/// The file a request path names, or `None` when the token is wrong or the
/// path isn't an absolute one without `..`. The rest of the path is the
/// file's absolute path, percent-encoded as `convertFileSrc` writes it.
fn file_path(raw: &str, prefix: &str) -> Option<PathBuf> {
    let encoded = raw.strip_prefix(prefix)?;
    let decoded = percent_decode_str(encoded).decode_utf8().ok()?;
    let path = PathBuf::from(decoded.as_ref());
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return None;
    }
    Some(path)
}

/// Which bytes a `Range` header asks for, both ends inclusive.
#[derive(Debug, PartialEq, Eq)]
enum Span {
    Whole,
    Part(u64, u64),
    Unsatisfiable,
}

/// Read a single `bytes=` range. A header this can't read, or one asking for
/// several ranges, gets the whole file, which HTTP allows.
fn parse_range(header: Option<&str>, len: u64) -> Span {
    let Some(spec) = header.and_then(|h| h.trim().strip_prefix("bytes=")) else {
        return Span::Whole;
    };
    if spec.contains(',') {
        return Span::Whole;
    }
    let Some((first, last)) = spec.trim().split_once('-') else {
        return Span::Whole;
    };
    let (first, last) = (first.trim(), last.trim());
    if first.is_empty() {
        // `-n` is the last n bytes.
        return match last.parse::<u64>() {
            Ok(0) => Span::Unsatisfiable,
            Ok(_) if len == 0 => Span::Unsatisfiable,
            Ok(n) => Span::Part(len.saturating_sub(n), len - 1),
            Err(_) => Span::Whole,
        };
    }
    let Ok(start) = first.parse::<u64>() else {
        return Span::Whole;
    };
    if start >= len {
        return Span::Unsatisfiable;
    }
    if last.is_empty() {
        return Span::Part(start, len - 1);
    }
    match last.parse::<u64>() {
        Ok(end) if end >= start => Span::Part(start, end.min(len - 1)),
        _ => Span::Whole,
    }
}

fn mime_of(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "wav" => "audio/wav",
        "ogg" | "oga" => "audio/ogg",
        "flac" => "audio/flac",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_off_the_buffer_time_cap_unless_set() {
        std::env::remove_var(BUFFER_TIME_VAR);
        tune_download_buffer();
        assert_eq!(std::env::var(BUFFER_TIME_VAR).as_deref(), Ok("0"));
        std::env::set_var(BUFFER_TIME_VAR, "5000000000");
        tune_download_buffer();
        assert_eq!(std::env::var(BUFFER_TIME_VAR).as_deref(), Ok("5000000000"));
        std::env::remove_var(BUFFER_TIME_VAR);
    }

    #[test]
    fn a_player_is_told_what_each_kind_of_file_is() {
        for (extensions, mime) in [
            ("mp4 m4v MP4", "video/mp4"),
            ("mov", "video/quicktime"),
            ("webm", "video/webm"),
            ("mkv", "video/x-matroska"),
            ("avi", "video/x-msvideo"),
            ("ogv", "video/ogg"),
            ("mp3", "audio/mpeg"),
            ("m4a", "audio/mp4"),
            ("aac", "audio/aac"),
            ("wav", "audio/wav"),
            ("ogg oga", "audio/ogg"),
            ("flac", "audio/flac"),
            ("txt", "application/octet-stream"),
        ] {
            for extension in extensions.split(' ') {
                assert_eq!(mime_of(&Path::new("clip").with_extension(extension)), mime, "{extension}");
            }
        }
        assert_eq!(mime_of(Path::new("clip")), "application/octet-stream");
    }

    #[test]
    fn reads_ranges() {
        assert_eq!(parse_range(None, 100), Span::Whole);
        assert_eq!(parse_range(Some("bytes=0-"), 100), Span::Part(0, 99));
        assert_eq!(parse_range(Some("bytes=10-19"), 100), Span::Part(10, 19));
        assert_eq!(parse_range(Some("bytes=90-500"), 100), Span::Part(90, 99));
        assert_eq!(parse_range(Some("bytes=-10"), 100), Span::Part(90, 99));
        assert_eq!(parse_range(Some("bytes=-500"), 100), Span::Part(0, 99));
        assert_eq!(parse_range(Some("bytes=100-"), 100), Span::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=-0"), 100), Span::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=0-"), 0), Span::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=0-1,5-6"), 100), Span::Whole);
        assert_eq!(parse_range(Some("bytes=9-3"), 100), Span::Whole);
        assert_eq!(parse_range(Some("items=0-1"), 100), Span::Whole);
    }

    #[test]
    fn takes_only_absolute_paths_behind_the_token() {
        let prefix = "/tok/";
        assert_eq!(
            file_path("/tok/%2Fhome%2Fop%2Fa%20b.mp4", prefix),
            Some(PathBuf::from("/home/op/a b.mp4"))
        );
        assert_eq!(file_path("/wrong/%2Fhome%2Fa.mp4", prefix), None);
        assert_eq!(file_path("/%2Fhome%2Fa.mp4", prefix), None);
        assert_eq!(file_path("/tok/home%2Fa.mp4", prefix), None);
        assert_eq!(file_path("/tok/%2Fhome%2F..%2Fetc%2Fpasswd", prefix), None);
        assert_eq!(file_path("/tok/%2Fhome%2F%FF.mp4", prefix), None);
    }

    /// Starts the router on a real loopback port, serving `dir` only.
    fn start(dir: PathBuf) -> String {
        let (listener, port) = bind().unwrap();
        let allowed: Allowed = Arc::new(move |p| p.starts_with(&dir));
        tokio::spawn(serve(listener, "tok".into(), allowed));
        format!("http://127.0.0.1:{port}/tok/")
    }

    fn url(base: &str, path: &Path) -> String {
        let encoded: String = percent_encoding::utf8_percent_encode(
            path.to_str().unwrap(),
            percent_encoding::NON_ALPHANUMERIC,
        )
        .collect();
        format!("{base}{encoded}")
    }

    #[tokio::test]
    async fn serves_ranges_and_refuses_files_outside_the_scope() {
        let root = std::env::temp_dir().join(format!("hark-media-http-{}", uuid::Uuid::new_v4()));
        let media = root.join("media");
        std::fs::create_dir_all(&media).unwrap();
        let clip = media.join("clip.mp4");
        let bytes: Vec<u8> = (0..=255u8).cycle().take(5000).collect();
        std::fs::write(&clip, &bytes).unwrap();
        let outside = root.join("secret.mp4");
        std::fs::write(&outside, b"nope").unwrap();

        let base = start(media.clone());
        let client = reqwest::Client::new();

        let whole = client.get(url(&base, &clip)).send().await.unwrap();
        assert_eq!(whole.status(), 200);
        assert_eq!(whole.headers()["content-type"], "video/mp4");
        assert_eq!(whole.headers()["accept-ranges"], "bytes");
        assert!(whole.headers().get("access-control-allow-origin").is_none());
        assert_eq!(whole.bytes().await.unwrap().as_ref(), &bytes[..]);

        // Hark's own window may read the pixels; another page may not.
        let ours = client
            .get(url(&base, &clip))
            .header("Origin", "tauri://localhost")
            .send()
            .await
            .unwrap();
        assert_eq!(
            ours.headers()["access-control-allow-origin"],
            "tauri://localhost"
        );
        assert_eq!(ours.headers()["vary"], "Origin");
        let theirs = client
            .get(url(&base, &clip))
            .header("Origin", "https://example.com")
            .send()
            .await
            .unwrap();
        assert!(theirs.headers().get("access-control-allow-origin").is_none());

        let part = client
            .get(url(&base, &clip))
            .header("Range", "bytes=1000-1099")
            .send()
            .await
            .unwrap();
        assert_eq!(part.status(), 206);
        assert_eq!(part.headers()["content-range"], "bytes 1000-1099/5000");
        assert_eq!(part.headers()["content-length"], "100");
        assert_eq!(part.bytes().await.unwrap().as_ref(), &bytes[1000..1100]);

        let tail = client
            .get(url(&base, &clip))
            .header("Range", "bytes=4990-")
            .send()
            .await
            .unwrap();
        assert_eq!(tail.status(), 206);
        assert_eq!(tail.bytes().await.unwrap().as_ref(), &bytes[4990..]);

        let beyond = client
            .get(url(&base, &clip))
            .header("Range", "bytes=5000-")
            .send()
            .await
            .unwrap();
        assert_eq!(beyond.status(), 416);
        assert_eq!(beyond.headers()["content-range"], "bytes */5000");

        let head = client.head(url(&base, &clip)).send().await.unwrap();
        assert_eq!(head.status(), 200);
        assert_eq!(head.headers()["content-length"], "5000");

        let refused = client.get(url(&base, &outside)).send().await.unwrap();
        assert_eq!(refused.status(), 403);

        let missing = client
            .get(url(&base, &media.join("gone.mp4")))
            .send()
            .await
            .unwrap();
        assert_eq!(missing.status(), 404);

        let no_token = base.replace("/tok/", "/other/");
        let wrong = client.get(url(&no_token, &clip)).send().await.unwrap();
        assert_eq!(wrong.status(), 404);

        let post = client.post(url(&base, &clip)).send().await.unwrap();
        assert_eq!(post.status(), 405);

        std::fs::remove_dir_all(&root).unwrap();
    }
}
