use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc,
};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_tungstenite::accept_async;

use super::*;

const QUICK: Pace = Pace { waits: 100, beat: 1 };
/// A heartbeat every 200 ms. Any faster and Nagle's wait for an ACK on loopback looks like silence.
const BEATING: Pace = Pace { waits: 100, beat: 20 };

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
fn only_a_bad_key_no_credit_or_a_refusal_end_the_session() {
    let of = |status| Trouble::of(&SttError::Http(status));
    assert_eq!(of(401), Trouble::Key);
    assert_eq!(of(403), Trouble::Key);
    assert_eq!(of(402), Trouble::Credit);
    assert_eq!(of(429), Trouble::RateLimited);
    assert_eq!(of(503), Trouble::Unwell);
    assert_eq!(of(400), Trouble::Refused);
    assert_eq!(of(404), Trouble::Refused);
    assert_eq!(of(408), Trouble::Unwell);
    assert_eq!(
        Trouble::of(&SttError::ConnectionFailed("dns".into())),
        Trouble::Offline
    );
    assert!(Trouble::Key.fatal() && Trouble::Credit.fatal() && Trouble::Refused.fatal());
    assert!(!Trouble::RateLimited.fatal() && !Trouble::Offline.fatal());
}

#[test]
fn held_speech_stays_inside_its_bound() {
    let mut held = Held::new();
    for _ in 0..HELD_FRAMES {
        assert!(!held.push(frame(0.1)));
    }
    assert!(held.push(frame(0.1)));
    assert_eq!(held.len(), HELD_FRAMES);
}

#[test]
fn a_final_frees_only_the_speech_it_covers() {
    let mut held = Held::new();
    for _ in 0..100 {
        held.push(frame(0.1));
    }
    held.restart();
    held.take_unsent(30);
    // 0.2 s is 10 frames.
    held.finalized(0.2);
    assert_eq!((held.len(), held.sent), (90, 20));
    // Already freed, so 0.3 s frees 5 more.
    held.finalized(0.3);
    assert_eq!((held.len(), held.sent), (85, 15));
    // Nothing unsent is ever freed.
    held.finalized(f64::INFINITY);
    assert_eq!((held.len(), held.sent), (70, 0));
}

#[tokio::test]
async fn rest_reports_a_request_that_never_answers_and_a_refusal() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hold = tokio::spawn(async move { listener.accept().await.unwrap().0 });
    let rest = rest_at(addr, Duration::from_millis(200));
    assert!(matches!(
        rest.transcribe(vec![0; 640]).await,
        Err(SttError::ConnectionFailed(_))
    ));
    drop(hold.await.unwrap());

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { answer_all(listener, 402).await });
    let rest = rest_at(addr, Duration::from_secs(5));
    assert!(matches!(
        rest.transcribe(vec![0; 640]).await,
        Err(SttError::Http(402))
    ));
}

#[tokio::test]
async fn stop_sends_the_tail_and_passes_on_the_last_words() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let server = tokio::spawn(async move {
        let mut socket = accept_async(websocket.accept().await.unwrap().0).await.unwrap();
        let mut audio = 0;
        while let Some(Ok(message)) = socket.next().await {
            match message {
                Message::Binary(bytes) => audio += bytes.len(),
                Message::Text(text) if text.contains("CloseStream") => {
                    socket.send(final_words("the last words", 0.0, 2.0)).await.unwrap();
                    socket.close(None).await.unwrap();
                    break;
                }
                _ => {}
            }
        }
        audio
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(16);
    let provider = tokio::spawn(async move {
        run(request, &dead_rest(), capture, &events, QUICK).await
    });
    assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
    // 2 s, long enough that speech left out would be told.
    feed(&audio, 100, 0.25).await;
    drop(audio);

    let started = Instant::now();
    provider.await.unwrap().unwrap();
    assert!(started.elapsed() < Duration::from_secs(1));
    let said = collect(&mut heard);
    assert_eq!(finals(&said), ["the last words"]);
    // The final covered all of it, so nothing is said to be lost.
    assert!(!said.iter().any(|event| matches!(event, TranscriptEvent::Missed(_))), "{said:?}");
    assert_eq!(server.await.unwrap(), 100 * FRAME_SAMPLES * 2);
}

#[tokio::test]
async fn stop_returns_even_when_deepgram_never_answers() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    tokio::spawn(async move {
        let mut socket = accept_async(websocket.accept().await.unwrap().0).await.unwrap();
        while socket.next().await.is_some() {}
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(16);
    let provider = tokio::spawn(async move {
        run(request, &dead_rest(), capture, &events, QUICK).await
    });
    assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
    feed(&audio, 10, 0.25).await;
    drop(audio);

    let started = Instant::now();
    time::timeout(Duration::from_secs(4), provider)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let waited = started.elapsed();
    assert!(waited >= STOP_SOCKET_WAIT && waited < STOP_SOCKET_WAIT + Duration::from_secs(1));
}

#[tokio::test]
async fn a_reconnect_with_rest_in_flight_loses_and_repeats_nothing() {
    const SECOND_BATCH: usize = REST_FRAMES + 100;
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    let ready = Arc::new(AtomicBool::new(false));
    let accept_recovery = ready.clone();
    let (second_request, second_started) = tokio::sync::oneshot::channel();
    let (hold_request, keep_waiting) = tokio::sync::oneshot::channel::<()>();

    let server = tokio::spawn(async move {
        let (first, _) = websocket.accept().await.unwrap();
        accept_async(first).await.unwrap().close(None).await.unwrap();
        loop {
            let (stream, _) = websocket.accept().await.unwrap();
            if !accept_recovery.load(Ordering::Relaxed) {
                continue;
            }
            let mut socket = accept_async(stream).await.unwrap();
            let mut audio = Vec::new();
            while let Some(Ok(message)) = socket.next().await {
                match message {
                    Message::Binary(bytes) => {
                        audio.extend_from_slice(&bytes);
                        if audio.len() == SECOND_BATCH * FRAME_SAMPLES * 2 {
                            let said = final_words("websocket speech", 0.0, 7.0);
                            socket.send(said).await.unwrap();
                        }
                    }
                    Message::Text(text) if text.contains("CloseStream") => break,
                    _ => {}
                }
            }
            return audio;
        }
    });

    tokio::spawn(async move {
        let (mut first, _) = http.accept().await.unwrap();
        read_pcm_request(&mut first, [0, 32]).await;
        respond(&mut first, "200 OK", rest_answer("rest speech")).await;
        let (mut second, _) = http.accept().await.unwrap();
        read_pcm_request(&mut second, [0, 64]).await;
        second_request.send(()).unwrap();
        let _ = keep_waiting.await;
        drop(second);
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(30));
        run(request, &rest, capture, &events, QUICK).await
    });

    time::timeout(Duration::from_secs(10), async {
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Disconnected)));
        feed(&audio, REST_FRAMES, 0.25).await;
        // The first batch is published by REST. The second is in flight, with 100
        // more frames queued behind it.
        feed(&audio, SECOND_BATCH, 0.5).await;
        second_started.await.unwrap();
        ready.store(true, Ordering::Relaxed);
        while !matches!(&heard.recv().await, Some(TranscriptEvent::Final { transcript, .. })
            if transcript == "websocket speech")
        {}
        hold_request.send(()).unwrap();
        drop(audio);
        provider.await.unwrap().unwrap();
        let socket_audio = server.await.unwrap();
        // All of the second batch and none of the first, which REST published.
        assert_eq!(socket_audio.len(), SECOND_BATCH * FRAME_SAMPLES * 2);
        assert!(socket_audio.chunks(2).all(|sample| sample == [0, 64]));
        let said = collect(&mut heard);
        assert_eq!(finals(&said), Vec::<String>::new());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn no_credit_ends_the_session_once_with_a_plain_message() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let tries = Arc::new(AtomicUsize::new(0));
    let counted = tries.clone();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = websocket.accept().await.unwrap();
            counted.fetch_add(1, Ordering::Relaxed);
            read_http(&mut stream).await;
            respond(&mut stream, "402 Payment Required", String::new()).await;
        }
    });

    let (_audio, capture) = mpsc::channel(64);
    let (events, _heard) = mpsc::channel(16);
    let result = run(request, &dead_rest(), capture, &events, QUICK).await;
    let Err(SttError::Refused(message)) = result else {
        panic!("expected the session to end, got {result:?}")
    };
    assert_eq!(
        message,
        "Deepgram has no credit left. Add credit at deepgram.com, or switch to Whisper in Settings."
    );
    time::sleep(Duration::from_millis(100)).await;
    assert_eq!(tries.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn rate_limiting_retries_tells_the_operator_once_and_recovers() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    tokio::spawn(async move {
        let (first, _) = websocket.accept().await.unwrap();
        accept_async(first).await.unwrap().close(None).await.unwrap();
        for _ in 0..4 {
            let (mut stream, _) = websocket.accept().await.unwrap();
            read_http(&mut stream).await;
            respond(&mut stream, "429 Too Many Requests", String::new()).await;
        }
        let mut socket = accept_async(websocket.accept().await.unwrap().0).await.unwrap();
        while socket.next().await.is_some() {}
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        run(request, &dead_rest(), capture, &events, QUICK).await
    });
    let said = time::timeout(Duration::from_secs(10), async {
        let mut said = Vec::new();
        while said.iter().filter(|event| matches!(event, TranscriptEvent::Connected)).count() < 2 {
            said.push(heard.recv().await.unwrap());
        }
        said
    })
    .await
    .unwrap();
    assert_eq!(errors(&said), [Trouble::RateLimited.message()]);
    // The error comes while the link is down, and the recovery after it.
    assert_eq!(said.len(), 4);
    assert!(matches!(said[1], TranscriptEvent::Disconnected));
    assert!(matches!(said[2], TranscriptEvent::Error(_)));
    drop(audio);
    provider.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_rest_failure_reaches_the_operator_without_a_second_notice() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    tokio::spawn(async move {
        let (first, _) = websocket.accept().await.unwrap();
        accept_async(first).await.unwrap().close(None).await.unwrap();
        // Later handshakes drop, so the socket cannot come back.
        while websocket.accept().await.is_ok() {}
    });
    let rest_calls = Arc::new(AtomicUsize::new(0));
    let counted = rest_calls.clone();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            counted.fetch_add(1, Ordering::Relaxed);
            read_http(&mut stream).await;
            respond(&mut stream, "429 Too Many Requests", String::new()).await;
        }
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    let mut said = Vec::new();
    let both = [Trouble::Offline.message(), Trouble::RateLimited.message()];
    time::timeout(Duration::from_secs(10), async {
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
        feed(&audio, REST_FRAMES, 0.25).await;
        while !both.iter().all(|message| errors(&said).contains(message)) {
            said.push(heard.recv().await.unwrap());
        }
    })
    .await
    .unwrap();
    // Let the REST retry run once more: the notice for it does not come again.
    time::sleep(Duration::from_millis(100)).await;
    drop(audio);
    provider.await.unwrap().unwrap();
    said.extend(collect(&mut heard));
    assert_eq!(errors(&said).len(), 2);
    assert!(rest_calls.load(Ordering::Relaxed) >= 2);
    assert!(!said.iter().any(|event| matches!(event, TranscriptEvent::Connected)));
}

#[tokio::test]
async fn a_start_that_never_connects_ends_with_a_message() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    // Takes every connection and never answers the handshake.
    tokio::spawn(async move {
        let mut held = Vec::new();
        loop {
            held.push(websocket.accept().await.unwrap().0);
        }
    });

    let (_audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(16);
    let result = time::timeout(
        Duration::from_secs(5),
        run(request, &dead_rest(), capture, &events, QUICK),
    )
    .await
    .expect("the start hung");
    let Err(SttError::Refused(message)) = result else {
        panic!("expected the start to fail, got {result:?}")
    };
    assert_eq!(message, Trouble::Offline.start_message());
    // The message comes with the end of the session, not as a status.
    assert_eq!(errors(&collect(&mut heard)), Vec::<&str>::new());
}

#[tokio::test]
async fn three_failed_tries_end_the_start_with_the_last_message() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let tries = Arc::new(AtomicUsize::new(0));
    let counted = tries.clone();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = websocket.accept().await.unwrap();
            counted.fetch_add(1, Ordering::Relaxed);
            read_http(&mut stream).await;
            respond(&mut stream, "503 Service Unavailable", String::new()).await;
        }
    });

    let (_audio, capture) = mpsc::channel(64);
    let (events, _heard) = mpsc::channel(16);
    let result = run(request, &dead_rest(), capture, &events, QUICK).await;
    let Err(SttError::Refused(message)) = result else {
        panic!("expected the start to fail, got {result:?}")
    };
    assert_eq!(message, Trouble::Unwell.start_message());
    assert_eq!(tries.load(Ordering::Relaxed), 3);
}

#[tokio::test]
async fn a_refused_handshake_ends_the_session_even_after_it_was_up() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let tries = Arc::new(AtomicUsize::new(0));
    let counted = tries.clone();
    tokio::spawn(async move {
        let (first, _) = websocket.accept().await.unwrap();
        accept_async(first).await.unwrap().close(None).await.unwrap();
        loop {
            let (mut stream, _) = websocket.accept().await.unwrap();
            counted.fetch_add(1, Ordering::Relaxed);
            read_http(&mut stream).await;
            respond(&mut stream, "400 Bad Request", String::new()).await;
        }
    });

    let (_audio, capture) = mpsc::channel(64);
    let (events, _heard) = mpsc::channel(16);
    let result = run(request, &dead_rest(), capture, &events, QUICK).await;
    let Err(SttError::Refused(message)) = result else {
        panic!("expected the session to end, got {result:?}")
    };
    assert_eq!(message, "Deepgram refused the request. Check the Deepgram settings.");
    assert_eq!(tries.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn a_400_before_the_first_connection_ends_the_start_at_once() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let tries = Arc::new(AtomicUsize::new(0));
    let counted = tries.clone();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = websocket.accept().await.unwrap();
            counted.fetch_add(1, Ordering::Relaxed);
            read_http(&mut stream).await;
            respond(&mut stream, "400 Bad Request", String::new()).await;
        }
    });

    let (_audio, capture) = mpsc::channel(64);
    let (events, _heard) = mpsc::channel(16);
    let result = run(request, &dead_rest(), capture, &events, QUICK).await;
    assert!(matches!(result, Err(SttError::Refused(message)) if message.contains("refused")));
    time::sleep(Duration::from_millis(100)).await;
    assert_eq!(tries.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn overflowing_held_speech_is_told_once_per_outage_and_a_stop_says_what_is_left() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    tokio::spawn(async move {
        let (first, _) = websocket.accept().await.unwrap();
        accept_async(first).await.unwrap().close(None).await.unwrap();
        // Later handshakes drop, so the socket cannot come back.
        while websocket.accept().await.is_ok() {}
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(64);
    let provider = tokio::spawn(async move {
        run(request, &dead_rest(), capture, &events, QUICK).await
    });
    time::timeout(Duration::from_secs(10), async {
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
        feed(&audio, HELD_FRAMES + 200, 0.25).await;
        drop(audio);
        provider.await.unwrap().unwrap();
    })
    .await
    .unwrap();
    let said = collect(&mut heard);
    let missed: Vec<&str> = said
        .iter()
        .filter_map(|event| match event {
            TranscriptEvent::Missed(message) => Some(message.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(missed.iter().filter(|message| **message == DROPPED).count(), 1);
    // REST was down too, so a full 30 s was still held at the stop.
    assert!(missed.iter().any(|message| message.contains("last 30 seconds")), "{missed:?}");
    assert_eq!(missed.len(), 2);
}

#[tokio::test]
async fn a_stop_in_the_middle_of_catch_up_says_how_much_was_not_transcribed() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let ready = Arc::new(AtomicBool::new(false));
    let accept_recovery = ready.clone();
    let server = tokio::spawn(async move {
        let (first, _) = websocket.accept().await.unwrap();
        accept_async(first).await.unwrap().close(None).await.unwrap();
        loop {
            let (stream, _) = websocket.accept().await.unwrap();
            if !accept_recovery.load(Ordering::Relaxed) {
                continue;
            }
            let mut socket = accept_async(stream).await.unwrap();
            while let Some(Ok(message)) = socket.next().await {
                if matches!(&message, Message::Text(text) if text.contains("CloseStream")) {
                    // It only got through the first 5 s of the 12 s.
                    socket.send(final_words("five seconds", 0.0, 5.0)).await.unwrap();
                    socket.close(None).await.unwrap();
                    break;
                }
            }
            return;
        }
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(64);
    let provider = tokio::spawn(async move {
        run(request, &dead_rest(), capture, &events, QUICK).await
    });
    let started = time::timeout(Duration::from_secs(10), async {
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
        feed(&audio, 600, 0.25).await;
        ready.store(true, Ordering::Relaxed);
        let mut said = Vec::new();
        while !matches!(said.last(), Some(TranscriptEvent::Connected)) {
            said.push(heard.recv().await.unwrap());
        }
        // The backlog is still going out. Stop now.
        drop(audio);
        let stopped = Instant::now();
        provider.await.unwrap().unwrap();
        server.await.unwrap();
        stopped
    })
    .await
    .unwrap();
    assert!(started.elapsed() < STOP_SOCKET_WAIT);
    let said = collect(&mut heard);
    assert_eq!(finals(&said), ["five seconds"]);
    let missed: Vec<&String> = said
        .iter()
        .filter_map(|event| match event {
            TranscriptEvent::Missed(message) => Some(message),
            _ => None,
        })
        .collect();
    assert_eq!(missed.len(), 1, "{said:?}");
    assert!(missed[0].contains("last 7 seconds"), "{}", missed[0]);
}

#[tokio::test]
async fn a_socket_whose_peer_never_answers_pings_is_replaced() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    tokio::spawn(async move {
        // Takes the first socket and never reads it, so no ping is ever answered.
        let (first, _) = websocket.accept().await.unwrap();
        let _silent = accept_async(first).await.unwrap();
        let mut socket = accept_async(websocket.accept().await.unwrap().0).await.unwrap();
        while socket.next().await.is_some() {}
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(16);
    let provider = tokio::spawn(async move {
        run(request, &dead_rest(), capture, &events, BEATING).await
    });
    let said = time::timeout(Duration::from_secs(10), async {
        let mut said = Vec::new();
        while said.iter().filter(|event| matches!(event, TranscriptEvent::Connected)).count() < 2 {
            said.push(heard.recv().await.unwrap());
        }
        said
    })
    .await
    .unwrap();
    assert!(matches!(said[1], TranscriptEvent::Disconnected));
    drop(audio);
    provider.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_socket_whose_peer_answers_pings_stays_up() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    tokio::spawn(async move {
        let mut socket = accept_async(websocket.accept().await.unwrap().0).await.unwrap();
        while let Some(Ok(message)) = socket.next().await {
            if matches!(&message, Message::Text(text) if text.contains("CloseStream")) {
                break;
            }
        }
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(16);
    let provider = tokio::spawn(async move {
        run(request, &dead_rest(), capture, &events, BEATING).await
    });
    assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
    // Six heartbeats go by.
    time::sleep(Duration::from_millis(1_200)).await;
    drop(audio);
    provider.await.unwrap().unwrap();
    let rest = collect(&mut heard);
    assert!(rest.is_empty(), "{rest:?}");
}

fn frame(level: f32) -> AudioFrame {
    AudioFrame { timestamp_ms: 0, samples: [level; FRAME_SAMPLES] }
}

async fn feed(audio: &mpsc::Sender<AudioFrame>, count: usize, level: f32) {
    for _ in 0..count {
        audio.send(frame(level)).await.unwrap();
    }
}

fn ws_request(listener: &TcpListener) -> Request {
    format!("ws://{}/v1/listen", listener.local_addr().unwrap())
        .into_client_request()
        .unwrap()
}

fn rest_at(addr: std::net::SocketAddr, timeout: Duration) -> DeepgramRestClient {
    DeepgramRestClient::with(&SttConfig::default(), &format!("http://{addr}/v1/listen"), timeout)
        .unwrap()
}

/// A REST client for tests that must never need it.
fn dead_rest() -> DeepgramRestClient {
    rest_at("127.0.0.1:9".parse().unwrap(), Duration::from_secs(1))
}

fn final_words(text: &str, start: f64, duration: f64) -> Message {
    let json = serde_json::json!({
        "type": "Results", "is_final": true, "speech_final": true,
        "start": start, "duration": duration,
        "channel": { "alternatives": [{ "transcript": text }] },
    });
    Message::Text(json.to_string().into())
}

fn rest_answer(text: &str) -> String {
    serde_json::json!({
        "results": { "channels": [{ "alternatives": [{ "transcript": text }] }] }
    })
    .to_string()
}

fn collect(heard: &mut mpsc::Receiver<TranscriptEvent>) -> Vec<TranscriptEvent> {
    std::iter::from_fn(|| heard.try_recv().ok()).collect()
}

fn finals(events: &[TranscriptEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match event {
            TranscriptEvent::Final { transcript, .. } => Some(transcript.clone()),
            _ => None,
        })
        .collect()
}

fn errors(events: &[TranscriptEvent]) -> Vec<&str> {
    events
        .iter()
        .filter_map(|event| match event {
            TranscriptEvent::Error(message) => Some(message.as_str()),
            _ => None,
        })
        .collect()
}

async fn answer_all(listener: TcpListener, status: u16) {
    loop {
        let (mut stream, _) = listener.accept().await.unwrap();
        read_http(&mut stream).await;
        respond(&mut stream, &format!("{status} Refused"), String::new()).await;
    }
}

async fn respond(socket: &mut TcpStream, status: &str, body: String) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    socket.write_all(head.as_bytes()).await.unwrap();
    socket.write_all(body.as_bytes()).await.unwrap();
}

/// Reads one HTTP request. Returns its headers in lower case and its body.
async fn read_http(socket: &mut TcpStream) -> (String, Vec<u8>) {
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
    let body_bytes: usize = header
        .lines()
        .find_map(|line| line.strip_prefix("content-length: "))
        .map_or(0, |length| length.parse().unwrap());
    while request.len() < end + 4 + body_bytes {
        assert_ne!(socket.read_buf(&mut request).await.unwrap(), 0);
    }
    (header, request[end + 4..].to_vec())
}

async fn read_pcm_request(socket: &mut TcpStream, first_sample: [u8; 2]) {
    let (header, body) = read_http(socket).await;
    assert!(header.contains("keyterm=genesis"));
    assert_eq!(body.len(), REST_FRAMES * FRAME_SAMPLES * 2);
    assert_eq!(body[..2], first_sample);
}
