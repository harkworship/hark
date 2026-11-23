use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_tungstenite::accept_async;

use super::*;

#[test]
fn backoff_grows_then_stays_jittered_under_30_seconds() {
    let nominal = [500, 1_000, 2_000, 4_000, 8_000, 16_000, 24_000, 24_000];
    for (attempt, millis) in (0..).zip(nominal) {
        assert_eq!(
            reconnect_delay(attempt, 75),
            Duration::from_millis(millis * 3 / 4)
        );
        assert_eq!(reconnect_delay(attempt, 100), Duration::from_millis(millis));
        assert_eq!(
            reconnect_delay(attempt, 125),
            Duration::from_millis(millis * 5 / 4)
        );
    }
    assert_eq!(reconnect_delay(u32::MAX, 125), Duration::from_secs(30));
}

#[test]
fn rest_fallback_reports_loss_and_recovery() {
    assert!(matches!(
        rest_link_event(false, true),
        Some(TranscriptEvent::Connected)
    ));
    assert!(rest_link_event(true, true).is_none());
    assert!(matches!(
        rest_link_event(true, false),
        Some(TranscriptEvent::Disconnected)
    ));
    assert!(rest_link_event(false, false).is_none());
}

#[tokio::test]
async fn rest_fallback_reports_a_request_that_never_answers() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hold = tokio::spawn(async move { listener.accept().await.unwrap().0 });
    let rest = DeepgramRestClient::with(
        &SttConfig::default(),
        &format!("http://{addr}/v1/listen"),
        Duration::from_millis(200),
    )
    .unwrap();
    let (events, mut heard) = mpsc::channel(8);

    let result = rest.transcribe(vec![0; 640]).await;
    assert!(!publish_rest(result, &events, true).await.unwrap());
    assert!(matches!(
        heard.try_recv(),
        Ok(TranscriptEvent::Disconnected)
    ));
    assert!(heard.try_recv().is_err());
    drop(hold.await.unwrap());
}

#[tokio::test]
async fn websocket_recovers_even_while_a_rest_batch_is_waiting_for_an_answer() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = format!("ws://{}/v1/listen", websocket.local_addr().unwrap())
        .into_client_request()
        .unwrap();
    let rest_url = format!("http://{}/v1/listen", http.local_addr().unwrap());
    let ready = Arc::new(AtomicBool::new(false));
    let accept_recovery = ready.clone();
    let (second_request, second_started) = tokio::sync::oneshot::channel();
    let (hold_request, keep_waiting) = tokio::sync::oneshot::channel::<()>();

    tokio::spawn(async move {
        let (first, _) = websocket.accept().await.unwrap();
        accept_async(first)
            .await
            .unwrap()
            .close(None)
            .await
            .unwrap();
        loop {
            let (stream, _) = websocket.accept().await.unwrap();
            if !accept_recovery.load(Ordering::Relaxed) {
                continue;
            }
            let mut socket = accept_async(stream).await.unwrap();
            let Message::Binary(audio) = socket.next().await.unwrap().unwrap() else {
                panic!("expected resumed audio")
            };
            assert_eq!(&audio[..2], &[0, 32]);
            socket.send(Message::Text(r#"{"type":"Results","is_final":true,"speech_final":true,"channel":{"alternatives":[{"transcript":"websocket speech"}]}}"#.into())).await.unwrap();
            while socket.next().await.is_some() {}
            break;
        }
    });

    tokio::spawn(async move {
        let (mut first, _) = http.accept().await.unwrap();
        read_pcm_request(&mut first).await;
        let json = r#"{"results":{"channels":[{"alternatives":[{"transcript":"rest speech"}]}]}}"#;
        first
            .write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
                    json.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let (mut second, _) = http.accept().await.unwrap();
        read_pcm_request(&mut second).await;
        second_request.send(()).unwrap();
        let _ = keep_waiting.await;
        drop(second);
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(16);
    let provider = tokio::spawn(async move {
        let rest =
            DeepgramRestClient::with(&SttConfig::default(), &rest_url, Duration::from_secs(30))
                .unwrap();
        run(request, &rest, capture, &events).await
    });

    time::timeout(Duration::from_secs(12), async {
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Disconnected)));
        for frame in 0..REST_FRAMES {
            audio.send(AudioFrame { timestamp_ms: frame as u64 * FRAME_MS, samples: [0.25; FRAME_SAMPLES] }).await.unwrap();
        }
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Final { transcript, .. }) if transcript == "rest speech"));

        for frame in REST_FRAMES..2 * REST_FRAMES {
            audio.send(AudioFrame { timestamp_ms: frame as u64 * FRAME_MS, samples: [0.25; FRAME_SAMPLES] }).await.unwrap();
        }
        second_started.await.unwrap();
        ready.store(true, Ordering::Relaxed);
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Final { transcript, .. }) if transcript == "websocket speech"));
        hold_request.send(()).unwrap();
        drop(audio);
        provider.await.unwrap().unwrap();
    }).await.unwrap();
}

async fn read_pcm_request(socket: &mut TcpStream) {
    let mut request = Vec::new();
    let end = loop {
        assert_ne!(socket.read_buf(&mut request).await.unwrap(), 0);
        if let Some(end) = request.windows(4).position(|window| window == b"\r\n\r\n") {
            break end;
        }
    };
    let header = std::str::from_utf8(&request[..end])
        .unwrap()
        .to_ascii_lowercase();
    assert!(header.contains("keyterm=genesis"));
    let body_bytes: usize = header
        .lines()
        .find_map(|line| line.strip_prefix("content-length: "))
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(body_bytes, 160_000);
    while request.len() < end + 4 + body_bytes {
        assert_ne!(socket.read_buf(&mut request).await.unwrap(), 0);
    }
    assert_eq!(&request[end + 4..end + 6], &[0, 32]);
}
