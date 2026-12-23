use super::*;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// One canned HTTP exchange: the status line and headers, then body
/// chunks, with a pause after each when `gap` is set.
struct Stub {
    head: String,
    chunks: Vec<String>,
    gap: Duration,
    /// Keep the connection open and silent after the chunks.
    hang: bool,
}

/// Serve one request and return the URL, and a handle that gives the
/// request head the stub received.
async fn serve(stub: Stub) -> (String, Arc<Mutex<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1/messages", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(String::new()));
    let seen2 = Arc::clone(&seen);
    tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        let mut buf = vec![0u8; 64 * 1024];
        let n = sock.read(&mut buf).await.unwrap();
        *seen2.lock().unwrap() = String::from_utf8_lossy(&buf[..n]).into_owned();
        sock.write_all(stub.head.as_bytes()).await.unwrap();
        for c in &stub.chunks {
            tokio::time::sleep(stub.gap).await;
            let framed = format!("{:x}\r\n{c}\r\n", c.len());
            if sock.write_all(framed.as_bytes()).await.is_err() {
                return;
            }
            sock.flush().await.ok();
        }
        if stub.hang {
            tokio::time::sleep(Duration::from_secs(30)).await;
        } else {
            sock.write_all(b"0\r\n\r\n").await.ok();
        }
    });
    (url, seen)
}

const SSE_HEAD: &str = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\nrequest-id: req_test\r\n\r\n";

fn delta(text: &str) -> String {
    let v = serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": text } });
    format!("event: content_block_delta\ndata: {v}\n\n")
}

fn full_reply() -> Vec<String> {
    vec![
        "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":10,\"output_tokens\":1}}}\n\n".into(),
        delta("{\"slides\":[{\"layout\":\"title\"},"),
        delta("{\"layout\":\"bullets\"}]}"),
        "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":7}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n".into(),
    ]
}

/// For a test that waits for a limit to pass. The stub still has to answer within
/// `idle`, so it leaves room for a busy machine. Every other test uses the app's own.
fn quick() -> Timeouts {
    Timeouts {
        idle: Duration::from_secs(3),
        ..Timeouts::default()
    }
}

fn body() -> Value {
    body::build_body(
        "sys",
        &body::content_blocks("hi", &[], None),
        &serde_json::json!({}),
        Effort::Medium,
    )
}

#[tokio::test]
async fn a_good_stream_gives_the_text_progress_and_usage() {
    let (url, seen) = serve(Stub {
        head: SSE_HEAD.into(),
        chunks: full_reply(),
        gap: Duration::from_millis(0),
        hang: false,
    })
    .await;
    let events = Mutex::new(Vec::new());
    let out = run(&url, "k-test", &body(), &Timeouts::default(), |e| {
        events.lock().unwrap().push(e);
    })
    .await
    .unwrap();
    assert_eq!(
        out.text,
        "{\"slides\":[{\"layout\":\"title\"},{\"layout\":\"bullets\"}]}"
    );
    assert_eq!(
        out.usage,
        Usage {
            input_tokens: 10,
            output_tokens: 7
        }
    );
    let events = events.into_inner().unwrap();
    assert_eq!(
        events.last(),
        Some(&DesignEvent::Usage {
            input_tokens: 10,
            output_tokens: 7
        })
    );
    assert!(
        events.contains(&DesignEvent::Progress { slides: 2 }),
        "{events:?}"
    );

    let head = seen.lock().unwrap().to_lowercase();
    assert!(head.starts_with("post /v1/messages"), "{head}");
    assert!(head.contains("x-api-key: k-test"));
    assert!(head.contains("anthropic-version: 2026-10-21"));
}

#[tokio::test]
async fn a_429_carries_retry_after() {
    let head = "HTTP/1.1 429 Too Many Requests\r\nretry-after: 90\r\ncontent-length: 0\r\n\r\n";
    let (url, _) = serve(Stub {
        head: head.into(),
        chunks: vec![],
        gap: Duration::ZERO,
        hang: false,
    })
    .await;
    let err = run(&url, "k", &body(), &Timeouts::default(), |_| {})
        .await
        .unwrap_err();
    assert_eq!(
        err,
        DesignError::RateLimited {
            retry_after: Some(90)
        }
    );
}

#[tokio::test]
async fn a_401_is_auth_and_a_529_is_unavailable() {
    for (status, want) in [
        ("401 Unauthorized", DesignError::Auth),
        ("529 Overloaded", DesignError::Unavailable),
    ] {
        let head = format!("HTTP/1.1 {status}\r\ncontent-length: 0\r\n\r\n");
        let (url, _) = serve(Stub {
            head,
            chunks: vec![],
            gap: Duration::ZERO,
            hang: false,
        })
        .await;
        assert_eq!(
            run(&url, "k", &body(), &Timeouts::default(), |_| {})
                .await
                .unwrap_err(),
            want
        );
    }
}

#[test]
fn a_big_request_gets_time_to_go_up() {
    assert_eq!(upload_time(30_000), Duration::ZERO);
    assert_eq!(upload_time(14 * 1024 * 1024), Duration::from_secs(224));
}

#[tokio::test]
async fn no_listener_is_offline() {
    // Bind and drop to get a port nothing listens on.
    let port = TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let url = format!("http://127.0.0.1:{port}/v1/messages");
    assert_eq!(
        run(&url, "k", &body(), &Timeouts::default(), |_| {})
            .await
            .unwrap_err(),
        DesignError::Offline
    );
}

#[tokio::test]
async fn no_reply_before_the_stream_starts_is_offline() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1/messages", listener.local_addr().unwrap());
    let held = tokio::spawn(async move {
        let (sock, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_secs(30)).await;
        drop(sock);
    });
    let err = run(&url, "k", &body(), &quick(), |_| {}).await.unwrap_err();
    held.abort();
    assert_eq!(err, DesignError::Offline);
}

#[tokio::test]
async fn a_stream_that_goes_quiet_is_timed_out() {
    let mut chunks = full_reply();
    chunks.truncate(2);
    let (url, _) = serve(Stub {
        head: SSE_HEAD.into(),
        chunks,
        gap: Duration::ZERO,
        hang: true,
    })
    .await;
    let err = run(&url, "k", &body(), &quick(), |_| {}).await.unwrap_err();
    assert_eq!(err, DesignError::TimedOut);
}

#[tokio::test]
async fn a_reply_that_trickles_on_past_the_total_limit_is_timed_out() {
    // Bytes keep coming, so the idle limit never fires, but the job runs long.
    let chunks: Vec<String> = (0..200).map(|_| delta("x")).collect();
    let (url, _) = serve(Stub {
        head: SSE_HEAD.into(),
        chunks,
        gap: Duration::from_millis(50),
        hang: true,
    })
    .await;
    let t = Timeouts {
        total: Duration::from_secs(3),
        ..Timeouts::default()
    };
    assert_eq!(
        run(&url, "k", &body(), &t, |_| {}).await.unwrap_err(),
        DesignError::TimedOut
    );
}

#[tokio::test]
async fn dropping_the_job_stops_it() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1/messages", listener.local_addr().unwrap());
    let job =
        tokio::spawn(
            async move { run(&url, "k", &body(), &Timeouts::default(), |_| {}).await },
        );
    let (mut service, _) = listener.accept().await.unwrap();
    assert!(service.read(&mut [0; 1024]).await.unwrap() > 0);
    service.write_all(SSE_HEAD.as_bytes()).await.unwrap();
    job.abort();
    // The service sees Hark hang up, so it stops writing a deck nobody waits for.
    let hung_up = async { while matches!(service.read(&mut [0; 1024]).await, Ok(1..)) {} };
    tokio::time::timeout(Duration::from_secs(60), hung_up).await.expect("the call goes on");
    assert!(job.await.unwrap_err().is_cancelled());
}

fn request(notes: Option<PathBuf>) -> DesignRequest {
    DesignRequest {
        system: "sys".into(),
        user: "make a deck".into(),
        schema: serde_json::json!({}),
        pictures: vec![],
        notes,
        effort: Effort::default(),
    }
}

#[tokio::test]
async fn the_notes_file_goes_into_the_body_and_a_pdf_is_named() {
    let dir = std::env::temp_dir().join(format!("hark-claude-body-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let pdf = dir.join("Sermon.pdf");
    std::fs::write(&pdf, b"%PDF-1.7 body").unwrap();

    let (body, name) = request_body(request(Some(pdf)), &dir).await.unwrap();
    assert_eq!(name.as_deref(), Some("Sermon.pdf"));
    let c = body["messages"][0]["content"].as_array().unwrap();
    assert_eq!(c[0]["type"], "document");
    assert_eq!(c[0]["source"]["media_type"], "application/pdf");
    assert_eq!(c[1]["text"], "make a deck");

    for file in ["Notes.TXT", "outline.md", "Sunday.Markdown"] {
        let path = dir.join(file);
        std::fs::write(&path, "\u{feff}# Grâce\r\n\r\n- John 3:16\r\n  - Hope").unwrap();
        let (body, name) = request_body(request(Some(path)), &dir).await.unwrap();
        assert_eq!(name, None);
        let content = &body["messages"][0]["content"];
        assert_eq!(content[0]["type"], "text");
        assert_eq!(
            content[0]["text"],
            "The person's notes:\n\n# Grâce\r\n\r\n- John 3:16\r\n  - Hope"
        );
        assert_eq!(content[1]["text"], "make a deck");
    }

    let (body, name) = request_body(request(None), &dir).await.unwrap();
    assert_eq!(name, None);
    assert_eq!(body["messages"][0]["content"].as_array().unwrap().len(), 1);

    let gone = dir.join("Gone.docx");
    assert_eq!(
        request_body(request(Some(gone)), &dir).await.unwrap_err(),
        DesignError::NotesUnreadable {
            name: "Gone.docx".into()
        }
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test]
async fn the_service_refusing_the_request_blames_the_pdf_only_when_there_is_one() {
    for (pdf, want) in [
        (
            Some("Sermon.pdf".to_string()),
            DesignError::NotesRejected {
                name: "Sermon.pdf".into(),
            },
        ),
        (None, DesignError::BadRequest),
    ] {
        let head = "HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\n\r\n";
        let (url, _) = serve(Stub {
            head: head.into(),
            chunks: vec![],
            gap: Duration::ZERO,
            hang: false,
        })
        .await;
        let raw = run(&url, "k", &body(), &Timeouts::default(), |_| {})
            .await
            .unwrap_err();
        assert_eq!(raw, DesignError::BadRequest);
        assert_eq!(blame_pdf(raw, pdf), want);
    }
    // Other failures pass through, PDF or not.
    assert_eq!(
        blame_pdf(DesignError::Auth, Some("Sermon.pdf".into())),
        DesignError::Auth
    );
}

#[tokio::test]
async fn the_key_is_missing_in_a_build_without_one() {
    // Only checks the guard: with no key the job never touches the network.
    if has_key() {
        return;
    }
    let req = DesignRequest {
        system: "s".into(),
        user: "u".into(),
        schema: serde_json::json!({}),
        pictures: vec![],
        notes: None,
        effort: Effort::default(),
    };
    assert_eq!(
        design(req, Path::new("/nonexistent"), |_| {})
            .await
            .unwrap_err(),
        DesignError::NoKey
    );
}

/// One real call. Runs only when `HARK_CLAUDE_KEY` is in the environment:
/// `HARK_CLAUDE_KEY=... cargo test -p hark-claude live_design -- --ignored --nocapture`
#[tokio::test]
#[ignore = "makes a real, paid request"]
async fn live_design() {
    if std::env::var("HARK_CLAUDE_KEY")
        .unwrap_or_default()
        .trim()
        .is_empty()
    {
        eprintln!("HARK_CLAUDE_KEY is not set, skipping");
        return;
    }
    let schema = serde_json::json!({
        "type": "object",
        "properties": {
            "slides": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": { "layout": { "type": "string", "enum": ["title", "bullets"] }, "title": { "type": "string" } },
                    "required": ["layout", "title"],
                    "additionalProperties": false
                }
            }
        },
        "required": ["slides"],
        "additionalProperties": false
    });
    let req = DesignRequest {
        system: "You plan slide decks for a church. Reply with the JSON the schema asks for."
            .into(),
        user: "Plan a three slide deck about gratitude.".into(),
        schema,
        pictures: vec![],
        notes: None,
        effort: Effort::Low,
    };
    let started = Instant::now();
    let events = Mutex::new(Vec::new());
    let out = design(req, Path::new("."), |e| {
        events.lock().unwrap().push(e);
    })
    .await
        .expect("a live design call");
    let plan: Value = serde_json::from_str(&out.text).expect("the reply is JSON");
    assert!(plan["slides"].as_array().is_some_and(|s| !s.is_empty()));
    eprintln!(
        "live_design: {} slides, usage {:?}, {:.1}s",
        plan["slides"].as_array().map_or(0, Vec::len),
        out.usage,
        started.elapsed().as_secs_f32()
    );
}

/// One real call with a notes file. `HARK_NOTES_FILE` is the path of a small
/// notes file, and the reply has to use words only the notes contain:
/// `HARK_CLAUDE_KEY=... HARK_NOTES_FILE=/tmp/n.docx cargo test -p hark-claude live_notes -- --ignored --nocapture`
#[tokio::test]
#[ignore = "makes a real, paid request"]
async fn live_notes() {
    let has = |name: &str| !std::env::var(name).unwrap_or_default().trim().is_empty();
    if !has("HARK_CLAUDE_KEY") || !has("HARK_NOTES_FILE") {
        eprintln!("HARK_CLAUDE_KEY or HARK_NOTES_FILE is not set, skipping");
        return;
    }
    let notes = PathBuf::from(std::env::var("HARK_NOTES_FILE").unwrap());
    let schema = serde_json::json!({
        "type": "object",
        "properties": {
            "title": { "type": "string" },
            "points": { "type": "array", "items": { "type": "string" } }
        },
        "required": ["title", "points"],
        "additionalProperties": false
    });
    let req = DesignRequest {
        system: "You plan slide decks for a church from the notes the operator attached. Reply with the JSON the schema asks for.".into(),
        user: "Give the sermon's title and its main points, in the notes' own words.".into(),
        schema,
        pictures: vec![],
        notes: Some(notes.clone()),
        effort: Effort::Low,
    };
    let started = Instant::now();
    let events = Mutex::new(Vec::new());
    let out = design(req, Path::new("."), |e| {
        events.lock().unwrap().push(e);
    })
    .await
    .expect("a live design call with notes");
    let secs = started.elapsed().as_secs_f32();
    let plan: Value = serde_json::from_str(&out.text).expect("the reply is JSON");
    let said = plan.to_string().to_lowercase();
    assert!(
        said.contains("lantern"),
        "the reply doesn't use the notes: {said}"
    );
    eprintln!(
        "live_notes: {}: {} points, usage {:?}, {:.1}s",
        notes.extension().and_then(|e| e.to_str()).unwrap_or("?"),
        plan["points"].as_array().map_or(0, Vec::len),
        out.usage,
        secs
    );
}

#[test]
fn a_client_that_could_not_be_made_is_tried_again() {
    let kept = OnceLock::new();
    // A header that can't be sent fails the client as TLS would.
    let broken = kept_client(&kept, || {
        reqwest::Client::builder().user_agent("\n").build()
    });
    // The network was never tried, so it isn't blamed.
    assert_eq!(broken.err(), Some(DesignError::Failed));
    assert!(kept_client(&kept, || reqwest::Client::builder().build()).is_ok());
    // The one that worked is kept.
    assert!(kept_client(&kept, || unreachable!("made twice")).is_ok());
}
