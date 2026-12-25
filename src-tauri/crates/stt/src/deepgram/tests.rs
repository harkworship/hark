use std::collections::VecDeque;
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc,
};

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
#[cfg(target_os = "linux")]
use tokio::net::TcpSocket;
use tokio_tungstenite::accept_async;
use tokio_tungstenite::tungstenite::Message;

use super::held::HELD_FRAMES;
use super::link::{DROPPED, LATE, LATE_REFUSED};
use super::quiet::LOST_FLOOR;
use super::*;
use crate::rest::REQUEST_LIMIT;

const QUICK: Pace = Pace { waits: 100, beat: 1, io: 1 };
/// A heartbeat every 200 ms. Any faster and Nagle's wait for an ACK on loopback looks like silence.
const BEATING: Pace = Pace { waits: 100, beat: 20, io: 1 };
/// Quick, with a handshake limit of 100 ms, for a server that never answers one.
const IMPATIENT: Pace = Pace { waits: 100, beat: 1, io: 40 };

#[test]
fn a_key_that_no_request_can_carry_is_said_in_plain_words() {
    let config = SttConfig { api_key: "abc\ndef".into(), ..SttConfig::default() };
    assert_eq!(authorization(&config).unwrap_err().to_string(), BAD_KEY);
}

/// The settings a request asks for, and the words it asks Deepgram to listen for.
fn asked(config: &SttConfig, live: bool) -> (Vec<String>, Vec<String>) {
    let url = listen_url("wss://hark.test/listen", config, live).unwrap();
    let (terms, settings): (Vec<_>, Vec<_>) = url.query_pairs().partition(|(name, _)| name == "keyterm");
    let settings = settings.iter().map(|(name, value)| format!("{name}={value}")).collect();
    (settings, terms.into_iter().map(|(_, term)| term.into_owned()).collect())
}

#[test]
fn deepgram_is_asked_for_marked_up_words_and_live_guesses_only_when_live() {
    let config = SttConfig { model: "nova-3".into(), language: Some("en".into()), ..SttConfig::default() };
    let sound = ["model=nova-3", "encoding=linear16", "sample_rate=16000", "channels=1", "punctuate=true", "smart_format=true"];
    let live = ["interim_results=true", "endpointing=300", "utterance_end_ms=1000", "vad_events=true"];
    assert_eq!(asked(&config, true).0, [&sound[..], &live, &["language=en"]].concat());
    assert_eq!(asked(&config, false).0, [&sound[..], &["language=en"]].concat());
    let any = SttConfig { language: None, ..config };
    assert_eq!(asked(&any, false).0, sound, "no language is no guess at one");
}

#[test]
fn deepgram_listens_for_the_names_of_god_and_every_book_within_its_limit() {
    let (_, terms) = asked(&SttConfig::default(), true);
    assert_eq!(terms.len(), 100, "Deepgram refuses a request with more");
    assert_eq!(terms.iter().collect::<HashSet<_>>().len(), 100, "none is asked for twice");
    for term in ["Jesus", "Christ", "God", "Lord", "Holy Spirit", "Genesis", "Habakkuk", "Revelation"] {
        assert!(terms.iter().any(|t| t == term), "{term}");
    }
}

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
    let of = |status| Trouble::of(&SttError::Http(status), false);
    assert_eq!(of(401), Trouble::Key);
    assert_eq!(of(403), Trouble::Key);
    assert_eq!(of(402), Trouble::Credit);
    assert_eq!(of(429), Trouble::RateLimited);
    assert_eq!(of(503), Trouble::Unwell);
    assert_eq!(of(400), Trouble::Refused);
    assert_eq!(of(404), Trouble::Refused);
    assert_eq!(of(408), Trouble::Unwell);
    assert_eq!(
        Trouble::of(&SttError::ConnectionFailed("dns".into()), false),
        Trouble::Offline
    );
    // An answer Hark cannot read is Deepgram being unwell, not the network being gone.
    assert_eq!(
        Trouble::of(&SttError::ParseError("bad json".into()), false),
        Trouble::Unwell
    );
    assert!(Trouble::Key.fatal() && Trouble::Credit.fatal() && Trouble::Refused.fatal());
    assert!(!Trouble::RateLimited.fatal() && !Trouble::Offline.fatal());
}

#[test]
fn a_proxy_saying_no_mid_service_is_trouble_not_the_end() {
    let mid = |status| Trouble::of(&SttError::Http(status), true);
    assert_eq!(mid(403), Trouble::Blocked);
    assert_eq!(mid(407), Trouble::Blocked);
    assert_eq!(mid(401), Trouble::Key);
    assert_eq!(mid(402), Trouble::Credit);
    assert!(!Trouble::Blocked.fatal());
    // At the start a 403 is about the key, and a 407 is a refusal to fix.
    assert_eq!(Trouble::of(&SttError::Http(403), false), Trouble::Key);
    assert_eq!(Trouble::of(&SttError::Http(407), false), Trouble::Refused);
    assert!(Trouble::Blocked.message().contains("network"));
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
fn speech_let_go_at_the_bound_never_hides_speech_still_to_send() {
    let mut held = Held::new();
    for _ in 0..HELD_FRAMES {
        held.push(frame(0.1));
    }
    held.restart();
    held.take_unsent(100);
    for _ in 0..10 {
        held.push(frame(0.1));
    }
    // The ten oldest had been sent, so ten more are waiting now.
    assert_eq!((held.sent, held.unsent()), (90, HELD_FRAMES - 90));
    // 2 s covers the hundred frames that were sent, and none after them.
    held.finalized(2.0);
    assert_eq!((held.len(), held.sent), (HELD_FRAMES - 90, 0));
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
        Err(SttError::TimedOut)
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

    let _still = StillClock::new();
    let started = Instant::now();
    drop(audio);
    provider.await.unwrap().unwrap();
    assert_eq!(started.elapsed(), Duration::ZERO, "the stop waited for more after the last words");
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

    // A stopped clock jumps to the next limit once there is nothing left to run.
    time::pause();
    let started = Instant::now();
    drop(audio);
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
                            socket.send(Message::Text(r#"{"type":"UtteranceEnd"}"#.into())).await.unwrap();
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
        let mut quiet = crate::Quiet::default();
        let start = std::time::Instant::now();
        let mut seen = Vec::new();
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Disconnected)));
        quiet.note(&TranscriptEvent::Disconnected, start);
        feed(&audio, REST_FRAMES, 0.25).await;
        // The first batch is published by REST. The second is in flight, with 100
        // more frames queued behind it.
        feed(&audio, SECOND_BATCH, 0.5).await;
        second_started.await.unwrap();
        ready.store(true, Ordering::Relaxed);
        loop {
            let event = heard.recv().await.unwrap();
            quiet.note(&event, start);
            let done = matches!(event, TranscriptEvent::UtteranceEnd);
            seen.push(event);
            if done {
                break;
            }
        }
        // Each REST batch is counted, and closed after the final it brought. The one the
        // reconnect cancelled is closed too, or the room would never read quiet again.
        let counts: Vec<&str> = seen
            .iter()
            .filter_map(|event| match event {
                TranscriptEvent::Transcribing => Some("transcribing"),
                TranscriptEvent::Transcribed => Some("transcribed"),
                TranscriptEvent::Final { transcript, .. } if transcript == "rest speech" => {
                    Some("rest final")
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            counts,
            ["transcribing", "rest final", "transcribed", "transcribing", "transcribed"]
        );
        assert_eq!(finals(&seen), ["rest speech", "websocket speech"]);
        assert!(quiet.is_quiet(start + Duration::from_secs(5)));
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
    let seen = rest_calls.load(Ordering::Relaxed);
    reaches(&rest_calls, seen + 2).await;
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
        run(request, &dead_rest(), capture, &events, IMPATIENT),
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
    assert!(missed.iter().any(|message| message.contains("30 seconds")), "{missed:?}");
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
    let took = time::timeout(Duration::from_secs(10), async {
        assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
        feed(&audio, 600, 0.25).await;
        ready.store(true, Ordering::Relaxed);
        let mut said = Vec::new();
        while !matches!(said.last(), Some(TranscriptEvent::Connected)) {
            said.push(heard.recv().await.unwrap());
        }
        // The backlog is still going out. Stop now.
        let _still = StillClock::new();
        let stopped = Instant::now();
        drop(audio);
        provider.await.unwrap().unwrap();
        server.await.unwrap();
        stopped.elapsed()
    })
    .await
    .unwrap();
    assert_eq!(took, Duration::ZERO, "the stop waited for more after the last words");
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
    assert!(missed[0].contains("7 seconds"), "{}", missed[0]);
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
    let (pinged, mut pings) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut socket = accept_async(websocket.accept().await.unwrap().0).await.unwrap();
        while let Some(Ok(message)) = socket.next().await {
            if message.is_ping() {
                let _ = pinged.send(());
            }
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
    let six = async {
        for _ in 0..6 {
            pings.recv().await.expect("the socket stays up");
        }
    };
    time::timeout(Duration::from_secs(30), six).await.expect("six heartbeats");
    drop(audio);
    provider.await.unwrap().unwrap();
    let rest = collect(&mut heard);
    assert!(rest.is_empty(), "{rest:?}");
}

#[tokio::test]
async fn a_blocked_socket_does_not_end_the_start_while_rest_carries_the_words() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    let tries = Arc::new(AtomicUsize::new(0));
    let counted = tries.clone();
    // A network that lets HTTPS through and drops every WebSocket.
    tokio::spawn(async move {
        loop {
            drop(websocket.accept().await.unwrap());
            counted.fetch_add(1, Ordering::Relaxed);
        }
    });
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            read_http(&mut stream).await;
            respond(&mut stream, "200 OK", rest_answer("rest speech")).await;
        }
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    // The start's REST wait is 150 ms at this pace, so a batch is ready at once.
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let mut said = Vec::new();
    time::timeout(Duration::from_secs(10), async {
        let late = |said: &[TranscriptEvent]| {
            said.iter().any(|event| matches!(event, TranscriptEvent::Late(_)))
        };
        while finals(&said).len() < 2 || !late(&said) {
            said.push(heard.recv().await.unwrap());
        }
    })
    .await
    .unwrap();
    assert!(!provider.is_finished(), "the session ended though REST carried the words");
    feeder.abort();
    let _ = feeder.await;
    let late: Vec<_> =
        said.iter().filter(|event| matches!(event, TranscriptEvent::Late(_))).collect();
    assert_eq!(late.len(), 1, "{said:?}");
    assert!(matches!(late[0], TranscriptEvent::Late(message) if message == LATE));
    assert!(!said.iter().any(|event| matches!(event, TranscriptEvent::Connected)));
    // After the start's three tries the socket is tried slowly.
    assert!(tries.load(Ordering::Relaxed) <= 6, "{}", tries.load(Ordering::Relaxed));
    drop(audio);
    provider.await.unwrap().unwrap();
}

#[tokio::test]
async fn rest_failures_before_the_socket_connects_do_not_use_up_the_start_tries() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    let rest_calls = Arc::new(AtomicUsize::new(0));
    let counted = rest_calls.clone();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            counted.fetch_add(1, Ordering::Relaxed);
            read_http(&mut stream).await;
            respond(&mut stream, "503 Service Unavailable", String::new()).await;
        }
    });
    let seen = rest_calls.clone();
    tokio::spawn(async move {
        // Two tries fail. The third connects once REST has failed three times.
        for _ in 0..2 {
            drop(websocket.accept().await.unwrap());
        }
        let (stream, _) = websocket.accept().await.unwrap();
        while seen.load(Ordering::Relaxed) < 3 {
            time::sleep(Duration::from_millis(10)).await;
        }
        let mut socket = accept_async(stream).await.unwrap();
        while socket.next().await.is_some() {}
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    let feeder = trickle(&audio);
    time::timeout(Duration::from_secs(10), async {
        while !matches!(heard.recv().await, Some(TranscriptEvent::Connected)) {}
    })
    .await
    .expect("the start ended before the socket got its third try");
    assert!(rest_calls.load(Ordering::Relaxed) >= 3);
    feeder.abort();
    let _ = feeder.await;
    drop(audio);
    provider.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_start_ends_once_the_socket_and_rest_have_both_failed() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            drop(websocket.accept().await.unwrap());
        }
    });
    tokio::spawn(async move { answer_all(http, 503).await });

    let (audio, capture) = mpsc::channel(REST_FRAMES + 64);
    let (events, mut heard) = mpsc::channel(32);
    let rest = rest_at(rest_addr, Duration::from_secs(5));
    let provider = run(request, &rest, capture, &events, QUICK);
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let result = time::timeout(Duration::from_secs(10), provider).await.expect("the start hung");
    feeder.abort();
    let Err(SttError::Refused(message)) = result else {
        panic!("expected the start to fail, got {result:?}")
    };
    assert_eq!(message, Trouble::Unwell.start_message());
    assert!(!collect(&mut heard).iter().any(|event| matches!(event, TranscriptEvent::Late(_))));
}

#[tokio::test]
async fn a_proxy_refusing_mid_service_is_told_once_and_waited_out() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    tokio::spawn(async move {
        let (first, _) = websocket.accept().await.unwrap();
        accept_async(first).await.unwrap().close(None).await.unwrap();
        for status in ["407 Proxy Authentication Required", "403 Forbidden", "403 Forbidden"] {
            let (mut stream, _) = websocket.accept().await.unwrap();
            read_http(&mut stream).await;
            respond(&mut stream, status, String::new()).await;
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
    assert_eq!(errors(&said), [Trouble::Blocked.message()]);
    drop(audio);
    provider.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_message_hark_cannot_read_does_not_cost_the_socket() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    tokio::spawn(async move {
        let mut socket = accept_async(websocket.accept().await.unwrap().0).await.unwrap();
        socket.send(Message::Text("not json".into())).await.unwrap();
        let error = serde_json::json!({ "type": "Error", "description": "bad frame" });
        socket.send(Message::Text(error.to_string().into())).await.unwrap();
        socket.send(final_words("still here", 0.0, 1.0)).await.unwrap();
        while let Some(Ok(message)) = socket.next().await {
            if matches!(&message, Message::Text(text) if text.contains("CloseStream")) {
                break;
            }
        }
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        run(request, &dead_rest(), capture, &events, QUICK).await
    });
    let said = time::timeout(Duration::from_secs(10), async {
        let mut said = Vec::new();
        while finals(&said).is_empty() {
            said.push(heard.recv().await.unwrap());
        }
        said
    })
    .await
    .expect("the words after the unreadable messages never arrived");
    drop(audio);
    provider.await.unwrap().unwrap();
    let rest = collect(&mut heard);
    for event in said.iter().chain(&rest) {
        assert!(!matches!(event, TranscriptEvent::Disconnected), "{event:?}");
    }
}

#[tokio::test]
async fn a_socket_that_drops_at_once_does_not_tell_the_operator_again() {
    let (events, mut heard) = mpsc::channel(32);
    let mut link = Link::new(&events);
    link.up().await.unwrap();
    for _ in 0..2 {
        link.failed(Trouble::Offline, true).await.unwrap();
    }
    // It connects and drops at once, then the outage goes on.
    link.up().await.unwrap();
    link.down().await.unwrap();
    for _ in 0..2 {
        link.failed(Trouble::Offline, true).await.unwrap();
    }
    assert_eq!(errors(&collect(&mut heard)), [Trouble::Offline.message()]);
    // A socket that stayed up and caught up ends the outage, so the next one is told.
    link.settled();
    for _ in 0..2 {
        link.failed(Trouble::Offline, true).await.unwrap();
    }
    assert_eq!(errors(&collect(&mut heard)), [Trouble::Offline.message()]);
}

#[tokio::test]
async fn a_new_kind_of_trouble_still_says_words_arrive_through_the_backup() {
    let (events, mut heard) = mpsc::channel(32);
    let mut link = Link::new(&events);
    link.up().await.unwrap();
    for _ in 0..2 {
        link.failed(Trouble::Offline, true).await.unwrap();
    }
    link.backup_works().await.unwrap();
    link.failed(Trouble::RateLimited, true).await.unwrap();
    assert_eq!(
        errors(&collect(&mut heard)),
        [
            Trouble::Offline.message(),
            Trouble::Offline.message_with_backup(),
            Trouble::RateLimited.message_with_backup(),
        ]
    );
    // In the next outage the backup has carried nothing yet.
    link.settled();
    for _ in 0..2 {
        link.failed(Trouble::Offline, true).await.unwrap();
    }
    assert_eq!(errors(&collect(&mut heard)), [Trouble::Offline.message()]);
}

#[test]
fn published_speech_never_leaves_more_sent_than_held() {
    let mut held = Held::new();
    for _ in 0..100 {
        held.push(frame(0.1));
    }
    held.restart();
    held.take_unsent(60);
    // REST published everything while the socket was down.
    held.published(100);
    assert_eq!((held.len(), held.sent, held.unsent()), (0, 0, 0));
    held.push(frame(0.1));
    assert_eq!(held.unsent(), 1);
}

#[tokio::test]
async fn a_stop_retries_the_last_rest_call_once() {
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
            read_http(&mut stream).await;
            if counted.fetch_add(1, Ordering::Relaxed) == 0 {
                respond(&mut stream, "503 Service Unavailable", String::new()).await;
            } else {
                respond(&mut stream, "200 OK", rest_answer("the last words")).await;
            }
        }
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    assert!(matches!(heard.recv().await, Some(TranscriptEvent::Connected)));
    assert!(matches!(heard.recv().await, Some(TranscriptEvent::Disconnected)));
    // Less than a REST batch, so only the stop calls REST.
    feed(&audio, 50, 0.25).await;
    drop(audio);
    time::timeout(Duration::from_secs(8), provider).await.unwrap().unwrap().unwrap();
    let said = collect(&mut heard);
    assert_eq!(finals(&said), ["the last words"]);
    assert!(!said.iter().any(|event| matches!(event, TranscriptEvent::Missed(_))), "{said:?}");
    assert_eq!(rest_calls.load(Ordering::Relaxed), 2);
}

/// With 30 s held the oldest speech goes, and while a batch is out that is the batch's own.
/// Its answer then frees that much less, or the speech behind it would go unheard.
#[tokio::test]
async fn speech_dropped_while_a_batch_is_out_takes_none_from_behind_it() {
    const SPOKEN: usize = HELD_FRAMES + 100;
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    blocked_socket(websocket);
    let (answer, hold) = tokio::sync::oneshot::channel::<()>();
    let batches = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sent = batches.clone();
    tokio::spawn(async move {
        let mut hold = Some(hold);
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            let (_, body) = read_http(&mut stream).await;
            let first = usize::from(u16::from_le_bytes([body[0], body[1]]));
            sent.lock().unwrap().push((first, body.len() / (FRAME_SAMPLES * 2)));
            if let Some(hold) = hold.take() {
                hold.await.unwrap();
            }
            respond(&mut stream, "200 OK", rest_answer("rest speech")).await;
        }
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(64);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(20));
        run(request, &rest, capture, &events, QUICK).await
    });
    for speech in speechy(SPOKEN) {
        audio.send(speech).await.unwrap();
    }
    let dropped = |said: &[TranscriptEvent]| {
        said.iter().any(|event| matches!(event, TranscriptEvent::Missed(message) if message == DROPPED))
    };
    until(&mut heard, &mut Vec::new(), dropped).await;
    answer.send(()).unwrap();
    drop(audio);
    time::timeout(Duration::from_secs(10), provider).await.unwrap().unwrap().unwrap();

    let batches = batches.lock().unwrap();
    let mut next = 0;
    for &(first, frames) in batches.iter() {
        assert_eq!(first, next, "{batches:?}");
        next += frames;
    }
    assert_eq!(next, SPOKEN);
}

/// A REST server that fails with `status` while `up` is false and answers while it is true.
fn switched_rest(
    http: TcpListener,
    up: Arc<AtomicBool>,
    status: &'static str,
    answered: Arc<AtomicUsize>,
) {
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            read_http(&mut stream).await;
            if up.load(Ordering::Relaxed) {
                answered.fetch_add(1, Ordering::Relaxed);
                respond(&mut stream, "200 OK", rest_answer("rest speech")).await;
            } else {
                respond(&mut stream, status, String::new()).await;
            }
        }
    });
}

/// A socket server that drops every connection, as a blocked network does.
fn blocked_socket(websocket: TcpListener) {
    tokio::spawn(async move {
        loop {
            drop(websocket.accept().await.unwrap());
        }
    });
}

/// What the operator is told, in order: late, error, connected. Words are left out.
fn story(events: &[TranscriptEvent]) -> Vec<&'static str> {
    events
        .iter()
        .filter_map(|event| match event {
            TranscriptEvent::Late(_) => Some("late"),
            TranscriptEvent::Error(_) => Some("error"),
            TranscriptEvent::Connected => Some("connected"),
            TranscriptEvent::Missed(_) => Some("missed"),
            _ => None,
        })
        .collect()
}

/// Waits until a server has counted `least` calls.
async fn reaches(calls: &AtomicUsize, least: usize) {
    time::timeout(Duration::from_secs(30), async {
        while calls.load(Ordering::Relaxed) < least {
            time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("{} calls came, not {least}", calls.load(Ordering::Relaxed)));
}

async fn until(
    heard: &mut mpsc::Receiver<TranscriptEvent>,
    said: &mut Vec<TranscriptEvent>,
    done: impl Fn(&[TranscriptEvent]) -> bool,
) {
    time::timeout(Duration::from_secs(10), async {
        while !done(said) {
            let event = heard.recv().await;
            said.push(event.unwrap_or_else(|| panic!("the session ended after {said:?}")));
        }
    })
    .await
    .expect("the operator was never told");
}

#[tokio::test]
async fn rest_failing_twice_on_its_own_is_told_each_time_and_each_recovery_is_too() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    blocked_socket(websocket);
    let up = Arc::new(AtomicBool::new(true));
    switched_rest(http, up.clone(), "503 Service Unavailable", Arc::default());

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(64);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let mut said = Vec::new();
    let count = |said: &[TranscriptEvent], tag: &str| {
        story(said).iter().filter(|seen| **seen == tag).count()
    };
    until(&mut heard, &mut said, |said| count(said, "late") >= 1).await;
    for round in 1..=2 {
        up.store(false, Ordering::Relaxed);
        until(&mut heard, &mut said, |said| count(said, "error") >= round).await;
        up.store(true, Ordering::Relaxed);
        until(&mut heard, &mut said, |said| count(said, "late") > round).await;
    }
    assert!(!provider.is_finished());
    feeder.abort();
    let _ = feeder.await;
    drop(audio);
    provider.await.unwrap().unwrap();
    said.extend(collect(&mut heard));
    assert_eq!(&story(&said)[..5], ["late", "error", "late", "error", "late"], "{said:?}");
    // REST is what failed, so the notice does not say the backup carries the words.
    let words = errors(&said);
    assert_eq!(words[0], Trouble::Unwell.message());
    assert!(words.iter().all(|message| !message.contains("backup")), "{words:?}");
    assert!(!said.iter().any(|event| matches!(event, TranscriptEvent::Connected)));
}

#[tokio::test]
async fn rest_falling_over_30_seconds_behind_twice_is_told_both_times() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    blocked_socket(websocket);
    let up = Arc::new(AtomicBool::new(true));
    let answered = Arc::new(AtomicUsize::new(0));
    switched_rest(http, up.clone(), "503 Service Unavailable", answered.clone());

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(64);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let mut said = Vec::new();
    until(&mut heard, &mut said, |said| story(said).contains(&"late")).await;
    feeder.abort();
    let _ = feeder.await;
    let mut lost = 0;
    for round in 1..=2 {
        up.store(false, Ordering::Relaxed);
        feed(&audio, HELD_FRAMES + 100, 0.25).await;
        until(&mut heard, &mut said, |said| {
            said.iter().filter(|event| matches!(event, TranscriptEvent::Missed(_))).count() >= round
        })
        .await;
        lost = round;
        // REST comes back and drains what was held, so the next fall is a new loss.
        let before = answered.load(Ordering::Relaxed);
        up.store(true, Ordering::Relaxed);
        reaches(&answered, before + 5).await;
    }
    assert_eq!(lost, 2);
    drop(audio);
    provider.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_403_on_the_first_handshake_is_a_proxy_when_rest_works() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    tokio::spawn(async move { answer_all(websocket, 403).await });
    switched_rest(http, Arc::new(AtomicBool::new(true)), "503 Unavailable", Arc::default());

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let mut said = Vec::new();
    until(&mut heard, &mut said, |said| story(said).contains(&"late")).await;
    assert!(!provider.is_finished(), "the session ended though REST works");
    feeder.abort();
    let _ = feeder.await;
    drop(audio);
    provider.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_403_on_the_handshake_and_a_401_from_rest_is_the_key() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    tokio::spawn(async move { answer_all(websocket, 403).await });
    tokio::spawn(async move { answer_all(http, 401).await });

    let (audio, capture) = mpsc::channel(REST_FRAMES + 64);
    let (events, _heard) = mpsc::channel(32);
    let rest = rest_at(rest_addr, Duration::from_secs(5));
    let provider = run(request, &rest, capture, &events, QUICK);
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let result = time::timeout(Duration::from_secs(10), provider).await.expect("the start hung");
    feeder.abort();
    let Err(SttError::Refused(message)) = result else {
        panic!("expected the key to be refused, got {result:?}")
    };
    assert_eq!(message, Trouble::Key.message());
}

#[tokio::test]
async fn a_403_from_rest_after_rest_worked_is_the_network_not_the_key() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    blocked_socket(websocket);
    let up = Arc::new(AtomicBool::new(true));
    switched_rest(http, up.clone(), "403 Forbidden", Arc::default());

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(64);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let mut said = Vec::new();
    until(&mut heard, &mut said, |said| story(said).contains(&"late")).await;
    up.store(false, Ordering::Relaxed);
    until(&mut heard, &mut said, |said| story(said).contains(&"error")).await;
    assert!(!provider.is_finished(), "a 403 from REST ended a session that was working");
    assert_eq!(errors(&said), [Trouble::Blocked.message()]);
    feeder.abort();
    let _ = feeder.await;
    drop(audio);
    provider.await.unwrap().unwrap();
}

#[tokio::test]
async fn one_rest_failure_during_the_start_does_not_end_it() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    blocked_socket(websocket);
    tokio::spawn(async move {
        let (mut stream, _) = http.accept().await.unwrap();
        read_http(&mut stream).await;
        respond(&mut stream, "503 Service Unavailable", String::new()).await;
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            read_http(&mut stream).await;
            respond(&mut stream, "200 OK", rest_answer("rest speech")).await;
        }
    });

    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let mut said = Vec::new();
    until(&mut heard, &mut said, |said| story(said).contains(&"late")).await;
    assert!(!provider.is_finished());
    feeder.abort();
    let _ = feeder.await;
    drop(audio);
    provider.await.unwrap().unwrap();
}

#[test]
fn a_rest_batch_ends_in_the_middle_of_the_quietest_pause_of_the_last_second() {
    let mut frames: VecDeque<AudioFrame> = (0..REST_FRAMES + 20).map(|_| frame(0.2)).collect();
    // A pause of six frames, 400 ms before the 5 s mark.
    let pause = REST_FRAMES - 20;
    for quiet in &mut frames.make_contiguous()[pause..pause + 6] {
        *quiet = frame(0.0);
    }
    let cut = quiet_cut(&frames);
    assert!((pause + 2..=pause + 4).contains(&cut), "cut at {cut}, pause {pause}");
    // Steady speech gives whole 5 s batches.
    let steady: VecDeque<AudioFrame> = (0..REST_FRAMES).map(|_| frame(0.2)).collect();
    assert_eq!(quiet_cut(&steady), REST_FRAMES);
}

#[test]
fn a_gap_of_one_frame_inside_a_word_is_not_a_place_to_cut() {
    let mut frames: VecDeque<AudioFrame> = (0..REST_FRAMES + 20).map(|_| frame(0.2)).collect();
    // A stop consonant, one silent frame. A real pause, 200 ms of quiet speech, is earlier.
    frames[REST_FRAMES - 5] = frame(0.0);
    for quiet in &mut frames.make_contiguous()[REST_FRAMES - 40..REST_FRAMES - 30] {
        *quiet = frame(0.02);
    }
    let cut = quiet_cut(&frames);
    assert!((REST_FRAMES - 38..=REST_FRAMES - 32).contains(&cut), "cut at {cut}");
}

#[tokio::test]
async fn slow_socket_retries_while_blocked_do_not_count_as_an_outage() {
    let (events, mut heard) = mpsc::channel(32);
    let mut link = Link::new(&events);
    for _ in 0..10 {
        link.failed(Trouble::Offline, true).await.unwrap();
        link.next_attempt();
    }
    assert_eq!((link.failures, link.attempt), (START_TRIES, 10));
    link.up().await.unwrap();
    assert_eq!((link.failures, link.attempt), (0, 0));
    // A drop soon after is still the same outage, one after a good spell is a new one.
    for (open, attempt) in [(STABLE_LINK.mul_f32(0.9), 1), (STABLE_LINK, 0)] {
        link.next_attempt();
        link.closed_after(open);
        assert_eq!(link.attempt, attempt, "{open:?}");
    }
    // The first drop after connecting is not told at once.
    link.down().await.unwrap();
    link.failed(Trouble::Offline, true).await.unwrap();
    assert_eq!(errors(&collect(&mut heard)), Vec::<&str>::new());
}

#[test]
fn no_message_that_ends_a_start_says_hark_keeps_trying() {
    let all = [
        Trouble::Key,
        Trouble::Credit,
        Trouble::RateLimited,
        Trouble::Unwell,
        Trouble::Offline,
        Trouble::Refused,
        Trouble::Blocked,
    ];
    for trouble in all {
        assert!(!trouble.start_message().contains("keeps trying"), "{trouble:?}");
        if trouble.fatal() {
            assert!(!trouble.message().contains("keeps trying"), "{trouble:?}");
        }
    }
}

#[test]
fn a_rest_call_is_sized_to_its_batch_and_the_stop_keeps_its_own_limit() {
    // 5 s of speech is 160 KB. The first no-answer is told, so this is the wait.
    assert!(REQUEST_LIMIT <= Duration::from_secs(10), "{REQUEST_LIMIT:?}");
    assert!(STOP_REST_WAIT >= REQUEST_LIMIT, "a call could not use its own limit");
}

/// REST answers the first two calls, then fails every other one while `flapping` is set.
fn flapping_rest(http: TcpListener, flapping: Arc<AtomicBool>, calls: Arc<AtomicUsize>) {
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            read_http(&mut stream).await;
            let n = calls.fetch_add(1, Ordering::Relaxed);
            if flapping.load(Ordering::Relaxed) && n >= 2 && n.is_multiple_of(2) {
                respond(&mut stream, "503 Service Unavailable", String::new()).await;
            } else {
                respond(&mut stream, "200 OK", rest_answer("rest speech")).await;
            }
        }
    });
}

#[tokio::test]
async fn rest_failing_every_other_call_is_one_error_and_one_late_per_real_outage() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    blocked_socket(websocket);
    let flapping = Arc::new(AtomicBool::new(true));
    let calls = Arc::new(AtomicUsize::new(0));
    flapping_rest(http, flapping.clone(), calls.clone());
    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(256);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let mut said = Vec::new();
    until(&mut heard, &mut said, |said| story(said).contains(&"error")).await;
    // Plenty more calls, half of them failing.
    let seen = calls.load(Ordering::Relaxed);
    reaches(&calls, seen + 10).await;
    said.extend(collect(&mut heard));
    assert_eq!(story(&said), ["late", "error"], "{said:?}");
    // REST then stays good, which is the one recovery.
    flapping.store(false, Ordering::Relaxed);
    until(&mut heard, &mut said, |said| story(said).iter().filter(|s| **s == "late").count() >= 2)
        .await;
    let seen = calls.load(Ordering::Relaxed);
    reaches(&calls, seen + 5).await;
    said.extend(collect(&mut heard));
    assert_eq!(story(&said), ["late", "error", "late"], "{said:?}");
    feeder.abort();
    let _ = feeder.await;
    drop(audio);
    provider.await.unwrap().unwrap();
}

/// REST answers, except that every `period`th call from the third on fails: with a status
/// when `status` is set, with no answer at all (a dropped connection) when it is not.
fn failing_every(
    http: TcpListener,
    period: usize,
    status: Option<&'static str>,
    calls: Arc<AtomicUsize>,
) {
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            read_http(&mut stream).await;
            let n = calls.fetch_add(1, Ordering::Relaxed);
            match status {
                Some(status) if n >= 2 && n.is_multiple_of(period) => {
                    respond(&mut stream, status, String::new()).await;
                }
                None if n >= 2 && n.is_multiple_of(period) => drop(stream),
                _ => respond(&mut stream, "200 OK", rest_answer("rest speech")).await,
            }
        }
    });
}

/// REST alone fails every third call. The operator hears the outage once and no recovery,
/// since REST is never steady, and it takes four answers in a row to end it.
async fn rest_failing_every_third_call(status: Option<&'static str>) -> Vec<&'static str> {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    blocked_socket(websocket);
    let calls = Arc::new(AtomicUsize::new(0));
    failing_every(http, 3, status, calls.clone());
    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(256);
    let provider = tokio::spawn(async move {
        let rest = rest_at(rest_addr, Duration::from_secs(5));
        run(request, &rest, capture, &events, QUICK).await
    });
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let mut said = Vec::new();
    until(&mut heard, &mut said, |said| story(said).contains(&"error")).await;
    // Plenty more calls, a third of them failing.
    let seen = calls.load(Ordering::Relaxed);
    time::timeout(Duration::from_secs(15), async {
        while calls.load(Ordering::Relaxed) < seen + 12 {
            time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("REST was not called again");
    feeder.abort();
    let _ = feeder.await;
    drop(audio);
    provider.await.unwrap().unwrap();
    said.extend(collect(&mut heard));
    story(&said)
}

#[tokio::test]
async fn rest_with_no_answer_every_third_call_is_one_error_and_no_late() {
    assert_eq!(rest_failing_every_third_call(None).await, ["late", "error"]);
}

#[tokio::test]
async fn rest_with_a_5xx_every_third_call_is_told_once_not_reset_away() {
    let story = rest_failing_every_third_call(Some("503 Service Unavailable")).await;
    assert_eq!(story, ["late", "error"]);
    let story = rest_failing_every_third_call(Some("429 Too Many Requests")).await;
    assert_eq!(story, ["late", "error"]);
}

#[tokio::test]
async fn a_403_upgrade_and_a_rest_call_still_out_at_the_window_end_wait_for_rest() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    tokio::spawn(async move { answer_all(websocket, 403).await });
    tokio::spawn(async move {
        let mut held = Vec::new();
        loop {
            held.push(http.accept().await.unwrap().0); // never answers
        }
    });
    let (audio, capture) = mpsc::channel(REST_FRAMES + 64);
    let (events, _heard) = mpsc::channel(64);
    // The window is 150 ms at this pace and the call times out at 600 ms.
    let rest = rest_at(rest_addr, Duration::from_millis(600));
    let provider = run(request, &rest, capture, &events, QUICK);
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let started = Instant::now();
    let result = time::timeout(Duration::from_secs(10), provider).await.expect("the start hung");
    feeder.abort();
    let Err(SttError::Refused(message)) = result else { panic!("{result:?}") };
    // A slow computer only makes this longer, so it cannot fail there.
    assert!(started.elapsed() >= Duration::from_millis(550), "judged before REST gave up");
    assert!(!message.contains("keeps trying"), "{message}");
    assert_eq!(message, Trouble::Offline.start_message());
}

#[tokio::test]
async fn another_4xx_on_the_first_handshake_runs_on_rest_when_rest_works() {
    for status in [400, 405, 426] {
        let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let request = ws_request(&websocket);
        let rest_addr = http.local_addr().unwrap();
        tokio::spawn(async move { answer_all(websocket, status).await });
        switched_rest(http, Arc::new(AtomicBool::new(true)), "503 Unavailable", Arc::default());
        let (audio, capture) = mpsc::channel(64);
        let (events, mut heard) = mpsc::channel(32);
        let provider = tokio::spawn(async move {
            let rest = rest_at(rest_addr, Duration::from_secs(5));
            run(request, &rest, capture, &events, QUICK).await
        });
        feed(&audio, REST_FRAMES, 0.25).await;
        let feeder = trickle(&audio);
        let mut said = Vec::new();
        until(&mut heard, &mut said, |said| story(said).contains(&"late")).await;
        assert!(!provider.is_finished(), "{status} ended a start REST could carry");
        feeder.abort();
        let _ = feeder.await;
        drop(audio);
        provider.await.unwrap().unwrap();
    }
}

#[tokio::test]
async fn another_4xx_on_the_first_handshake_and_from_rest_ends_with_rests_message() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    tokio::spawn(async move { answer_all(websocket, 400).await });
    tokio::spawn(async move { answer_all(http, 400).await });
    let (audio, capture) = mpsc::channel(REST_FRAMES + 64);
    let (events, _heard) = mpsc::channel(32);
    let rest = rest_at(rest_addr, Duration::from_secs(5));
    let provider = run(request, &rest, capture, &events, QUICK);
    feed(&audio, REST_FRAMES, 0.25).await;
    let feeder = trickle(&audio);
    let result = time::timeout(Duration::from_secs(10), provider).await.expect("the start hung");
    feeder.abort();
    let Err(SttError::Refused(message)) = result else { panic!("{result:?}") };
    assert_eq!(message, Trouble::Refused.message());
}

#[tokio::test]
async fn a_401_or_402_on_the_first_handshake_still_ends_the_start_at_once() {
    for (status, trouble) in [(401, Trouble::Key), (402, Trouble::Credit)] {
        let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let request = ws_request(&websocket);
        tokio::spawn(async move { answer_all(websocket, status).await });
        let (_audio, capture) = mpsc::channel(64);
        let (events, _heard) = mpsc::channel(16);
        let result = run(request, &dead_rest(), capture, &events, QUICK).await;
        assert!(matches!(result, Err(SttError::Refused(message)) if message == trouble.message()));
    }
}

#[tokio::test]
async fn rest_alone_with_no_answer_at_all_is_told_on_the_first_failure() {
    let (events, mut heard) = mpsc::channel(32);
    let mut link = Link::new(&events);
    link.late_told = true;
    // A call that only fails with a status can pass, so it waits for a second one.
    link.failed(Trouble::Unwell, false).await.unwrap();
    assert_eq!(errors(&collect(&mut heard)), Vec::<&str>::new());
    // A call that got no answer at all is a dead link.
    let mut link = Link::new(&events);
    link.late_told = true;
    link.failed(Trouble::Offline, false).await.unwrap();
    assert_eq!(errors(&collect(&mut heard)), [Trouble::Offline.message()]);
}

fn frame(level: f32) -> AudioFrame {
    AudioFrame { timestamp_ms: 0, samples: [level; FRAME_SAMPLES] }
}

async fn feed(audio: &mpsc::Sender<AudioFrame>, count: usize, level: f32) {
    for _ in 0..count {
        audio.send(frame(level)).await.unwrap();
    }
}

/// Speech at ten times real time, until the returned task is aborted. REST only looks
/// at the held speech when a frame arrives, as it does with a live mic. Windows wakes a
/// sleeper only every 15 ms or so, and the interval then sends the frames it missed.
fn trickle(audio: &mpsc::Sender<AudioFrame>) -> tokio::task::JoinHandle<()> {
    let audio = audio.clone();
    tokio::spawn(async move {
        let mut beat = time::interval(Duration::from_millis(2));
        while audio.send(frame(0.25)).await.is_ok() {
            beat.tick().await;
        }
    })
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

/// Connects until the server's accept queue is full and the next connect hangs. Fails loudly
/// where it can't, rather than passing without testing anything. Keep the guard alive.
#[cfg(target_os = "linux")]
async fn fill_accept_queue(addr: std::net::SocketAddr) -> Vec<TcpStream> {
    let mut queued = Vec::new();
    for _ in 0..16 {
        match time::timeout(Duration::from_millis(200), TcpStream::connect(addr)).await {
            Ok(connected) => queued.push(connected.unwrap()),
            Err(_) => return queued,
        }
    }
    panic!("the accept queue did not fill, so this test would not test a dead link");
}

/// A server a connect to never reaches, as on Wi-Fi with no internet: its accept queue is
/// full, so Linux drops further SYNs and the connect hangs. Windows answers a full queue with
/// a reset, so the tests that use this are Linux only.
#[cfg(target_os = "linux")]
async fn black_hole() -> (TcpListener, Vec<TcpStream>) {
    let socket = TcpSocket::new_v4().unwrap();
    socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let listener = socket.listen(1).unwrap();
    let queued = fill_accept_queue(listener.local_addr().unwrap()).await;
    (listener, queued)
}

/// A REST client for tests that must never need it.
fn dead_rest() -> DeepgramRestClient {
    rest_at("127.0.0.1:9".parse().unwrap(), Duration::from_secs(1))
}

/// Keeps the clock stopped, so no limit runs out however busy the computer is. One that
/// something does wait for still comes, after 10 real seconds, and `elapsed` shows it.
struct StillClock {
    _release: std::sync::mpsc::Sender<()>,
}

impl StillClock {
    fn new() -> Self {
        let (release, held) = std::sync::mpsc::channel();
        time::pause();
        // Tokio doesn't move a stopped clock on while blocking work is out.
        tokio::task::spawn_blocking(move || held.recv_timeout(Duration::from_secs(10)));
        Self { _release: release }
    }
}

impl Drop for StillClock {
    fn drop(&mut self) {
        time::resume();
    }
}

/// Lets `wait` pass on the clock in no real time: a stopped clock jumps to the next thing due
/// once there is nothing left to run. It runs on afterwards, because what a server sends next
/// takes real time to arrive. Two at once panic.
async fn pass(wait: Duration) {
    time::pause();
    time::sleep(wait).await;
    time::resume();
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

#[tokio::test]
async fn a_stop_during_a_start_that_never_connected_says_it_could_not_reach_deepgram() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let dropped = Arc::new(AtomicUsize::new(0));
    let counted = dropped.clone();
    tokio::spawn(async move {
        while websocket.accept().await.is_ok() {
            counted.fetch_add(1, Ordering::Relaxed);
        }
    });
    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        run(request, &dead_rest(), capture, &events, QUICK).await
    });
    feed(&audio, 50, 0.25).await;
    // The second try means the first is known to have failed.
    reaches(&dropped, 2).await;
    drop(audio);
    time::timeout(Duration::from_secs(8), provider).await.unwrap().unwrap().unwrap();
    let said = collect(&mut heard);
    let missed: Vec<_> = said
        .iter()
        .filter_map(|event| match event {
            TranscriptEvent::Missed(message) => Some(message.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(missed.len(), 1, "{said:?}");
    // REST was refused too, so the network is the reason, not the speed of an answer.
    assert!(missed[0].contains("couldn't reach Deepgram"), "{missed:?}");
    assert!(!missed[0].contains("did not finish"), "{missed:?}");
}

#[tokio::test]
async fn a_400_from_the_live_socket_alone_says_the_settings_were_refused() {
    for (status, refused) in [(400, true), (405, false)] {
        let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let request = ws_request(&websocket);
        let rest_addr = http.local_addr().unwrap();
        tokio::spawn(async move { answer_all(websocket, status).await });
        switched_rest(http, Arc::new(AtomicBool::new(true)), "503 Unavailable", Arc::default());
        let (audio, capture) = mpsc::channel(64);
        let (events, mut heard) = mpsc::channel(32);
        let provider = tokio::spawn(async move {
            let rest = rest_at(rest_addr, Duration::from_secs(5));
            run(request, &rest, capture, &events, QUICK).await
        });
        feed(&audio, REST_FRAMES, 0.25).await;
        let feeder = trickle(&audio);
        let mut said = Vec::new();
        until(&mut heard, &mut said, |said| story(said).contains(&"late")).await;
        feeder.abort();
        let _ = feeder.await;
        drop(audio);
        provider.await.unwrap().unwrap();
        said.extend(collect(&mut heard));
        let late = said.iter().find_map(|event| match event {
            TranscriptEvent::Late(message) => Some(message.as_str()),
            _ => None,
        });
        assert_eq!(late, Some(if refused { LATE_REFUSED } else { LATE }), "{status}");
    }
}

#[tokio::test]
async fn a_stop_with_a_long_hold_keeps_the_batches_that_finish_and_tells_the_rest() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest_addr = http.local_addr().unwrap();
    // The first call is answered. The others never are, as on an uplink that is too slow.
    let calls = Arc::new(AtomicUsize::new(0));
    let counted = calls.clone();
    tokio::spawn(async move {
        let mut hung = Vec::new();
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            read_http(&mut stream).await;
            if counted.fetch_add(1, Ordering::Relaxed) == 0 {
                respond(&mut stream, "200 OK", rest_answer("the oldest words")).await;
            } else {
                // Only the stop's own limit can come next, so let it come at once.
                time::pause();
                hung.push(stream);
            }
        }
    });
    let (events, mut heard) = mpsc::channel(32);
    let rest = rest_at(rest_addr, Duration::from_secs(20));
    let mut session = Session {
        request: &request,
        rest: &rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    drop(websocket);
    // 12 s of speech, as a stop finds it when REST has been failing for a while.
    for _ in 0..600 {
        session.held.push(frame(0.25));
    }
    let started = Instant::now();
    session.finish_on_rest(None).await;
    assert!(started.elapsed() < STOP_REST_WAIT + Duration::from_secs(1), "the stop ran long");
    let said = collect(&mut heard);
    assert_eq!(finals(&said), ["the oldest words"]);
    // 600 frames, 250 of them carried: 350 frames are 7 s.
    let missed = said.iter().find_map(|event| match event {
        TranscriptEvent::Missed(message) => Some(message.as_str()),
        _ => None,
    });
    // REST answered the first batch, so Deepgram did connect over REST, and the lost part is
    // not claimed to be the last.
    let ok = missed.is_some_and(|message| message.contains("7 seconds"));
    assert!(ok, "{said:?}");
    let message = missed.unwrap();
    assert!(!message.contains("never connected") && !message.contains("last"), "{message}");
}

/// Speech-like frames: words with a one-frame gap inside, and a pause of 260 ms between.
/// Each frame's first sample is its index, so a REST body says which frames it carries.
fn speechy(count: usize) -> Vec<AudioFrame> {
    (0..count)
        .map(|index| {
            let level = match index % 37 {
                14 => 0.0,
                0..=23 => 0.2,
                _ => 0.01,
            };
            let mut speech = frame(level);
            speech.samples[0] = f32::from(u16::try_from(index).unwrap()) / 32_768.0;
            speech
        })
        .collect()
}

/// A REST server that answers each call with the index of its first frame after `delay` on
/// the clock, except the second call to arrive when `hang_second`, which is never answered.
/// Returns what it saw as (calls still out when it came, first frame, frames), and its address.
async fn slow_rest(
    delay: Duration,
    hang_second: bool,
) -> (std::net::SocketAddr, Arc<std::sync::Mutex<Vec<(usize, usize, usize)>>>) {
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = http.local_addr().unwrap();
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen_by_server = seen.clone();
    let out = Arc::new(AtomicUsize::new(0));
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            let (seen, out) = (seen_by_server.clone(), out.clone());
            tokio::spawn(async move {
                let (_, body) = read_http(&mut stream).await;
                let first = usize::from(u16::from_le_bytes([body[0], body[1]]));
                let frames = body.len() / (FRAME_SAMPLES * 2);
                let others = out.fetch_add(1, Ordering::Relaxed);
                let calls = {
                    let mut seen = seen.lock().unwrap();
                    seen.push((others, first, frames));
                    seen.len()
                };
                if hang_second && calls == 2 {
                    time::pause();
                    std::future::pending::<()>().await;
                }
                if others == 0 {
                    pass(delay).await;
                }
                out.fetch_sub(1, Ordering::Relaxed);
                respond(&mut stream, "200 OK", rest_answer(&first.to_string())).await;
            });
        }
    });
    (addr, seen)
}

/// Holds `count` speech-like frames in a session whose socket never opened, and stops it.
/// Returns what REST saw, what the operator heard and how long the stop took.
async fn stop_with_tail(
    count: usize,
    delay: Duration,
    hang_second: bool,
) -> (Vec<(usize, usize, usize)>, Vec<TranscriptEvent>, Duration) {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let (addr, seen) = slow_rest(delay, hang_second).await;
    let (events, mut heard) = mpsc::channel(32);
    let rest = rest_at(addr, Duration::from_secs(20));
    let mut session = Session {
        request: &request,
        rest: &rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    drop(websocket);
    for speech in speechy(count) {
        session.held.push(speech);
    }
    let started = Instant::now();
    session.finish_on_rest(None).await;
    let took = started.elapsed();
    let mut seen = seen.lock().unwrap().clone();
    seen.sort_by_key(|call| call.1);
    (seen, collect(&mut heard), took)
}

#[tokio::test]
async fn a_stop_with_up_to_5_seconds_held_is_one_rest_call_and_one_round_trip() {
    // 1.2 s, 4 s, 5 s, and 5.2 s, where a short remainder must not become a sliver.
    for count in [60, 200, REST_FRAMES, REST_FRAMES + 10] {
        let (seen, said, _) = stop_with_tail(count, Duration::ZERO, false).await;
        let sizes: Vec<_> = seen.iter().map(|call| call.2).collect();
        assert_eq!(sizes, [count], "{count} frames went out as {sizes:?}");
        assert_eq!(finals(&said), ["0"]);
        assert!(!said.iter().any(|event| matches!(event, TranscriptEvent::Missed(_))));
    }
}

#[tokio::test]
async fn a_stop_with_a_long_hold_sends_pieces_of_about_5_seconds_one_at_a_time_in_order() {
    let delay = Duration::from_millis(400);
    for count in [600, 1_500] {
        let (seen, said, _) = stop_with_tail(count, delay, false).await;
        let sizes: Vec<_> = seen.iter().map(|call| call.2).collect();
        assert_eq!(sizes.iter().sum::<usize>(), count, "{sizes:?}");
        assert!(sizes.iter().all(|size| *size >= MIN_BATCH_FRAMES), "{sizes:?}");
        assert!(sizes.iter().all(|size| *size <= REST_FRAMES + MIN_BATCH_FRAMES), "{sizes:?}");
        if count == 600 {
            assert!((2..=3).contains(&sizes.len()), "{sizes:?}");
        }
        // The pieces follow one another with no gap and no overlap.
        let firsts: Vec<_> = seen.iter().map(|call| call.1).collect();
        let ends: Vec<_> = seen.iter().map(|call| call.1 + call.2).collect();
        assert_eq!(firsts[1..], ends[..ends.len() - 1]);
        // Each waited for the one before it to be answered, so a slow uplink is not shared.
        assert!(seen.iter().all(|call| call.0 == 0), "sent while another was out: {seen:?}");
        // Published oldest first.
        assert_eq!(finals(&said), firsts.iter().map(usize::to_string).collect::<Vec<_>>());
    }
}

#[tokio::test]
async fn a_stop_that_loses_a_piece_in_the_middle_does_not_say_it_was_the_last() {
    // The oldest piece is answered and the next never is. One limit covers them all, so
    // the rest are not even sent, and the notice counts them.
    let (seen, said, _) = stop_with_tail(600, Duration::ZERO, true).await;
    assert_eq!(seen.len(), 2, "a piece went out after one that never answered");
    let all = speechy(600);
    let lost = voiced(all.iter().skip(seen[0].2), speech_floor(&all.iter().cloned().collect()));
    let message = said.iter().find_map(|event| match event {
        TranscriptEvent::Missed(message) => Some(message.as_str()),
        _ => None,
    });
    let message = message.expect("a lost piece went untold");
    let seconds = (lost as u64 * FRAME_MS).div_ceil(1_000);
    let told = message.split(' ').next().unwrap().parse::<u64>().unwrap();
    assert!(told.abs_diff(seconds) <= 1, "{message}");
    assert!(!message.contains("last"), "{message}");
    assert!(message.contains("did not finish in time"), "{message}");
    // REST answered the oldest piece, so Deepgram was reachable.
    assert!(!message.contains("never connected"), "{message}");
    assert_eq!(finals(&said), ["0"]);
}

/// A REST server on an uplink of `rate` bytes a second, which answers a call `rtt` after its
/// body is in, both on the clock. It answers with the index of the call's first frame, and
/// notes how many frames it held. Calls sent together would share the uplink, so `pass`
/// refusing two at once is meant.
async fn uplink_rest(
    rate: f64,
    rtt: Duration,
) -> (std::net::SocketAddr, Arc<std::sync::Mutex<Vec<(usize, usize)>>>) {
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = http.local_addr().unwrap();
    let sizes = Arc::new(std::sync::Mutex::new(Vec::new()));
    let noted = sizes.clone();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = http.accept().await.unwrap();
            let noted = noted.clone();
            tokio::spawn(async move {
                let (_, body) = read_http(&mut stream).await;
                let first = usize::from(u16::from_le_bytes([body[0], body[1]]));
                let bytes = f64::from(u32::try_from(body.len()).unwrap());
                pass(Duration::from_secs_f64(bytes / rate) + rtt).await;
                noted.lock().unwrap().push((first, body.len() / (FRAME_SAMPLES * 2)));
                respond(&mut stream, "200 OK", rest_answer(&first.to_string())).await;
            });
        }
    });
    (addr, sizes)
}

/// Stops a session holding `hold_s` seconds of speech over a shared uplink of `kbps`, where
/// a call is answered `rtt_ms` after its body is in. Returns the frames whose words were
/// published, the stop's notice and how long it took.
async fn stop_on_uplink(
    kbps: f64,
    rtt_ms: u64,
    hold_s: usize,
) -> (usize, Option<String>, Duration) {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let (addr, sizes) = uplink_rest(kbps * 125.0, Duration::from_millis(rtt_ms)).await;
    let (events, mut heard) = mpsc::channel(64);
    let rest = rest_at(addr, Duration::from_secs(20));
    let mut session = Session {
        request: &request,
        rest: &rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    drop(websocket);
    for speech in speechy(hold_s * 50) {
        session.held.push(speech);
    }
    let started = Instant::now();
    session.finish_on_rest(None).await;
    let took = started.elapsed();
    let said = collect(&mut heard);
    let sizes = sizes.lock().unwrap().clone();
    let kept = finals(&said)
        .iter()
        .map(|first| sizes.iter().find(|call| call.0.to_string() == *first).map_or(0, |c| c.1))
        .sum();
    let missed = said.iter().find_map(|event| match event {
        TranscriptEvent::Missed(message) => Some(message.clone()),
        _ => None,
    });
    (kept, missed, took)
}

#[tokio::test]
async fn a_stop_on_a_slow_shared_uplink_keeps_the_oldest_batches() {
    // 30 s is 960 KB. At 384 kbit/s that is 20 s of upload, so batches sent together share
    // the link and all land after the limit. Sent one at a time, the oldest land.
    let (kept, missed, took) = stop_on_uplink(384.0, 300, 30).await;
    assert!(kept >= REST_FRAMES, "kept {kept} frames");
    assert!(kept < 30 * 50, "the whole hold cannot fit in 12 s");
    assert!(took < STOP_REST_WAIT + Duration::from_secs(1), "{took:?}");
    let message = missed.expect("the lost part went untold");
    assert!(message.contains("did not finish in time"), "{message}");
    assert!(!message.contains("never connected"), "{message}");
}

#[tokio::test]
async fn a_stop_keeps_a_30_second_hold_when_each_call_takes_800_ms_on_a_fast_link() {
    // Seven calls at 800 ms are 5.6 s, past the old 5 s limit, with a link that is not slow.
    let (kept, missed, took) = stop_on_uplink(20_000.0, 800, 30).await;
    assert_eq!(kept, 30 * 50, "kept {kept} frames");
    assert!(missed.is_none(), "{missed:?}");
    assert!(took < STOP_REST_WAIT, "{took:?}");
}

/// Holds `count` frames at `level` in a session whose REST answers `status`, and stops it.
async fn stop_with_rest_answering(status: u16, count: usize, level: f32) -> Vec<TranscriptEvent> {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let rest = rest_at(http.local_addr().unwrap(), Duration::from_secs(20));
    tokio::spawn(answer_all(http, status));
    let (events, mut heard) = mpsc::channel(8);
    let mut session = Session {
        request: &request,
        rest: &rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    // The socket was up earlier in the service, so "never connected" would be wrong too.
    session.link.ever_up = true;
    for _ in 0..count {
        session.held.push(frame(level));
    }
    session.finish_on_rest(None).await;
    collect(&mut heard)
}

#[tokio::test]
async fn a_stop_whose_rest_calls_get_errors_says_so_not_that_it_ran_out_of_time() {
    let said = stop_with_rest_answering(503, 150, 0.25).await;
    let message = said.iter().find_map(|event| match event {
        TranscriptEvent::Missed(message) => Some(message.as_str()),
        _ => None,
    });
    let message = message.expect("the lost speech went untold");
    assert!(message.starts_with("3 seconds"), "{message}");
    assert!(message.contains("answered with an error"), "{message}");
    assert!(!message.contains("in time") && !message.contains("never connected"), "{message}");
}

/// A stop whose REST endpoint cannot be connected to, after the socket had been up. The notice
/// the operator gets for `count` frames at `level`, if any.
async fn stop_with_rest_refusing(count: usize, level: f32) -> Option<String> {
    stop_refused_holding((0..count).map(|_| frame(level)).collect()).await
}

async fn stop_refused_holding(frames: Vec<AudioFrame>) -> Option<String> {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    // Port 0 fails at once everywhere. Windows spends about 2 s on a port that is only closed.
    let rest = rest_at("127.0.0.1:0".parse().unwrap(), Duration::from_secs(20));
    let (events, mut heard) = mpsc::channel(8);
    let mut session = Session {
        request: &request,
        rest: &rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    session.link.ever_up = true;
    for frame in frames {
        session.held.push(frame);
    }
    let _still = StillClock::new();
    let started = Instant::now();
    session.finish_on_rest(None).await;
    assert_eq!(started.elapsed(), Duration::ZERO, "a refused call is not a wait");
    collect(&mut heard).into_iter().find_map(|event| match event {
        TranscriptEvent::Missed(message) => Some(message),
        _ => None,
    })
}

#[tokio::test]
async fn a_stop_that_cannot_reach_deepgram_says_so_not_that_it_ran_out_of_time() {
    let message = stop_with_rest_refusing(150, 0.25).await.expect("the lost speech went untold");
    assert!(message.starts_with("3 seconds"), "{message}");
    assert!(message.contains("couldn't reach Deepgram"), "{message}");
    assert!(message.contains("internet connection"), "{message}");
    assert!(!message.contains("in time") && !message.contains("never connected"), "{message}");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_stop_whose_connect_never_finishes_says_it_could_not_reach_deepgram() {
    // Wi-Fi up with no internet: the packets are dropped, so the connect hangs.
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let (hole, _queued) = black_hole().await;
    let rest = rest_at(hole.local_addr().unwrap(), Duration::from_millis(800));
    let (events, mut heard) = mpsc::channel(8);
    let mut session = Session {
        request: &request,
        rest: &rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    session.link.ever_up = true;
    for _ in 0..150 {
        session.held.push(frame(0.25));
    }
    session.finish_on_rest(None).await;
    let said = collect(&mut heard);
    let message = said.iter().find_map(|event| match event {
        TranscriptEvent::Missed(message) => Some(message.as_str()),
        _ => None,
    });
    let message = message.expect("the lost speech went untold");
    assert!(message.contains("couldn't reach Deepgram"), "{message}");
    assert!(!message.contains("in time"), "{message}");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_long_hold_on_a_link_with_no_internet_blames_the_link_not_the_clock() {
    // The first batch spends 8 s failing to connect, and the stop's 12 s limit cuts off the
    // rest. None of it was slow answers, so the reason is the connection.
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let (hole, _queued) = black_hole().await;
    let rest = rest_at(hole.local_addr().unwrap(), REQUEST_LIMIT);
    let (events, mut heard) = mpsc::channel(8);
    let mut session = Session {
        request: &request,
        rest: &rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    session.link.ever_up = true;
    for _ in 0..1_500 {
        session.held.push(frame(0.25));
    }
    // Nothing ever arrives here, so the clock can go from one limit to the next.
    time::pause();
    let started = Instant::now();
    session.finish_on_rest(None).await;
    let took = started.elapsed();
    assert!(took < STOP_REST_WAIT + Duration::from_secs(1), "{took:?}");
    let said = collect(&mut heard);
    let message = said.iter().find_map(|event| match event {
        TranscriptEvent::Missed(message) => Some(message.as_str()),
        _ => None,
    });
    let message = message.expect("the lost speech went untold");
    assert!(message.starts_with("30 seconds"), "{message}");
    assert!(message.contains("couldn't reach Deepgram"), "{message}");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_link_that_drops_after_rest_worked_is_blamed_on_the_link_not_the_clock() {
    // REST answered once, so its connection is pooled. Then the link dies: the pooled
    // connection swallows the next call, and a new connect gets no answer. The limit is
    // over 8 s, so a stop that reused the pooled connection would spend all of it there
    // and have its retry's connect cut off, and would blame the clock.
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let socket = TcpSocket::new_v4().unwrap();
    socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let listener = socket.listen(1).unwrap();
    let addr = listener.local_addr().unwrap();
    let rest = rest_at(addr, Duration::from_millis(8_500));
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        read_http(&mut stream).await;
        let body = rest_answer("in the beginning");
        let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}", body.len());
        stream.write_all(head.as_bytes()).await.unwrap();
        // Later calls on this connection are read and never answered. The listener stays
        // open, never accepted from again, even once the client drops the connection.
        let mut sink = [0; 1024];
        while stream.read(&mut sink).await.unwrap_or(0) > 0 {}
        std::future::pending::<()>().await;
    });
    rest.transcribe(vec![0; 3_200]).await.unwrap();
    let _queued = fill_accept_queue(addr).await;
    let (events, mut heard) = mpsc::channel(8);
    let mut session = Session {
        request: &request,
        rest: &rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    session.link.ever_up = true;
    for _ in 0..150 {
        session.held.push(frame(0.25));
    }
    session.finish_on_rest(None).await;
    let said = collect(&mut heard);
    let message = said.iter().find_map(|event| match event {
        TranscriptEvent::Missed(message) => Some(message.as_str()),
        _ => None,
    });
    let message = message.expect("the lost speech went untold");
    assert!(message.contains("couldn't reach Deepgram"), "{message}");
    assert!(!message.contains("in time"), "{message}");
}

#[tokio::test]
async fn a_call_that_connects_and_is_cut_off_after_a_failed_connect_is_blamed_on_the_clock() {
    // The first batch's two tries are dropped at once, which is a failed connect. Every
    // later call connects and hears nothing until the stop's limit cuts it off, so the
    // reason is the latest thing seen, a slow answer, and not the earlier failure.
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let rest = rest_at(http.local_addr().unwrap(), Duration::from_secs(20));
    tokio::spawn(async move {
        let mut hung = Vec::new();
        let mut turn = 0;
        loop {
            let (stream, _) = http.accept().await.unwrap();
            turn += 1;
            if turn > 2 {
                hung.push(stream);
            }
        }
    });
    let (events, mut heard) = mpsc::channel(8);
    let mut session = Session {
        request: &request,
        rest: &rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    session.link.ever_up = true;
    for _ in 0..750 {
        session.held.push(frame(0.25));
    }
    session.finish_on_rest(None).await;
    let said = collect(&mut heard);
    let message = said.iter().find_map(|event| match event {
        TranscriptEvent::Missed(message) => Some(message.as_str()),
        _ => None,
    });
    let message = message.expect("the lost speech went untold");
    assert!(message.contains("did not finish in time"), "{message}");
}

/// Stops a session holding `frames` while it is on REST. The notice the operator gets.
async fn missed_after_stop(rest: &DeepgramRestClient, frames: Vec<AudioFrame>) -> String {
    missed_after_stop_with(rest, frames, None).await
}

async fn missed_after_stop_with(
    rest: &DeepgramRestClient,
    frames: Vec<AudioFrame>,
    in_flight: Option<(BoxFuture<'_, RestResult>, usize)>,
) -> String {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let (events, mut heard) = mpsc::channel(8);
    let mut session = Session {
        request: &request,
        rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    session.link.ever_up = true;
    for frame in frames {
        session.held.push(frame);
    }
    session.finish_on_rest(in_flight).await;
    collect(&mut heard)
        .into_iter()
        .find_map(|event| match event {
            TranscriptEvent::Missed(message) => Some(message),
            _ => None,
        })
        .expect("the lost speech went untold")
}

/// After `wait`, takes every connection and never answers it.
#[cfg(target_os = "linux")]
fn accept_and_hang_after(wait: Duration, hole: TcpListener) {
    tokio::spawn(async move {
        time::sleep(wait).await;
        let mut hung = Vec::new();
        loop {
            hung.push(hole.accept().await.unwrap());
        }
    });
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_retry_that_connects_and_stalls_in_the_last_seconds_is_not_a_dead_link() {
    // The first try never connects, which takes its 8.5 s connect limit. The queue then
    // clears, the retry connects and hears nothing, and the stop's 12 s cuts it off less
    // than 8.5 s in. A cut-off call cannot show it failed to connect.
    let (hole, _queued) = black_hole().await;
    let rest = rest_at(hole.local_addr().unwrap(), Duration::from_secs(17));
    accept_and_hang_after(Duration::from_millis(9_000), hole);
    let message = missed_after_stop(&rest, (0..150).map(|_| frame(0.25)).collect()).await;
    assert!(message.contains("did not finish in time"), "{message}");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_batch_that_connects_after_a_dead_one_is_not_called_unreachable() {
    // The first batch fails to connect twice, which uses 9 s. The queue then clears and the
    // second batch connects, but the stop's limit cuts it off 3 s in. The first batch is
    // silence, so only the second one's speech is counted.
    let (hole, _queued) = black_hole().await;
    let rest = rest_at(hole.local_addr().unwrap(), Duration::from_secs(9));
    accept_and_hang_after(Duration::from_millis(9_200), hole);
    let frames = (0..400).map(|at| frame(if at < 250 { 0.0 } else { 0.25 })).collect();
    let message = missed_after_stop(&rest, frames).await;
    assert!(message.starts_with("3 seconds"), "{message}");
    assert!(message.contains("did not finish in time"), "{message}");
}

#[tokio::test]
async fn a_retry_that_cannot_connect_after_a_reset_is_a_dead_link() {
    // The first try connects and is reset, then the link goes: the retry's connect is
    // refused. The latest try decides, so it is the link and not the clock.
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let rest = rest_at(http.local_addr().unwrap(), Duration::from_secs(20));
    tokio::spawn(async move {
        let (first, _) = http.accept().await.unwrap();
        drop(http);
        drop(first);
    });
    let message = missed_after_stop(&rest, (0..150).map(|_| frame(0.25)).collect()).await;
    assert!(message.contains("couldn't reach Deepgram"), "{message}");
    assert!(!message.contains("in time"), "{message}");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_call_out_that_timed_out_does_not_clear_a_dead_link() {
    // The call out at the stop timed out on its pooled connection. The fresh calls never
    // connect, and the stop's limit cuts the retry off while it is still connecting.
    let (hole, _queued) = black_hole().await;
    let rest = rest_at(hole.local_addr().unwrap(), Duration::from_secs(17));
    let out: BoxFuture<'_, RestResult> = Box::pin(async { Err(SttError::TimedOut) });
    let frames = (0..150).map(|_| frame(0.25)).collect();
    let message = missed_after_stop_with(&rest, frames, Some((out, 0))).await;
    assert!(message.contains("couldn't reach Deepgram"), "{message}");
    assert!(!message.contains("in time"), "{message}");
}

#[tokio::test]
async fn a_connection_reset_after_it_was_made_is_not_a_dead_link() {
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let rest = rest_at(http.local_addr().unwrap(), Duration::from_secs(20));
    tokio::spawn(async move {
        loop {
            // Connects, then closes without an answer.
            drop(http.accept().await.unwrap());
        }
    });
    let message = missed_after_stop(&rest, (0..150).map(|_| frame(0.25)).collect()).await;
    assert!(message.contains("the connection to Deepgram dropped"), "{message}");
    assert!(!message.contains("couldn't reach") && !message.contains("in time"), "{message}");
}

#[tokio::test]
async fn a_stop_whose_calls_hear_nothing_back_says_it_ran_out_of_time() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    // The server takes the call and never answers, so the client's own limit ends it.
    let rest = rest_at(http.local_addr().unwrap(), Duration::from_millis(200));
    tokio::spawn(async move {
        let mut hung = Vec::new();
        loop {
            hung.push(http.accept().await.unwrap());
        }
    });
    let (events, mut heard) = mpsc::channel(8);
    let mut session = Session {
        request: &request,
        rest: &rest,
        events: &events,
        pace: QUICK,
        held: Held::new(),
        link: Link::new(&events),
    };
    session.link.ever_up = true;
    for _ in 0..150 {
        session.held.push(frame(0.25));
    }
    session.finish_on_rest(None).await;
    let said = collect(&mut heard);
    let message = said.iter().find_map(|event| match event {
        TranscriptEvent::Missed(message) => Some(message.as_str()),
        _ => None,
    });
    let message = message.expect("the lost speech went untold");
    assert!(message.contains("did not finish in time"), "{message}");
}

#[tokio::test]
async fn a_stop_waits_for_the_call_already_out_and_does_not_send_its_speech_again() {
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = ws_request(&websocket);
    // The server holds each reply for 1.5 s on the clock, so the first call is still out at
    // the stop.
    let (addr, seen) = slow_rest(Duration::from_millis(1_500), false).await;
    blocked_socket(websocket);
    let (audio, capture) = mpsc::channel(64);
    let (events, mut heard) = mpsc::channel(32);
    let provider = tokio::spawn(async move {
        let rest = rest_at(addr, Duration::from_secs(20));
        run(request, &rest, capture, &events, QUICK).await
    });
    // The call for the first 5 s goes out, and the stop comes while it is out.
    feed(&audio, REST_FRAMES, 0.25).await;
    time::timeout(Duration::from_secs(10), async {
        while seen.lock().unwrap().is_empty() {
            time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the first call never went out");
    feed(&audio, 50, 0.25).await;
    assert!(finals(&collect(&mut heard)).is_empty(), "the reply came before the stop");
    drop(audio);
    time::timeout(Duration::from_secs(8), provider).await.unwrap().unwrap().unwrap();
    let sizes: Vec<_> = seen.lock().unwrap().iter().map(|call| call.2).collect();
    assert_eq!(sizes.iter().sum::<usize>(), REST_FRAMES + 50, "sent twice: {sizes:?}");
    assert_eq!(finals(&collect(&mut heard)).len(), sizes.len());
}

#[test]
fn a_stop_names_the_reason_that_lost_the_most_speech() {
    assert_eq!(main_reason([0, 0, 0, 0]), None);
    assert_eq!(main_reason([100, 0, 0, 400]), Some(SLOW_STOP));
    assert_eq!(main_reason([400, 0, 0, 100]), Some(ERRORED_STOP));
    assert_eq!(main_reason([0, 300, 0, 100]), Some(UNREACHABLE_STOP));
    assert_eq!(main_reason([0, 100, 300, 100]), Some(DROPPED_STOP));
    assert_eq!(main_reason([100, 100, 100, 100]), Some(ERRORED_STOP));
}

/// `count` frames of `level` with every third frame a pause at `pause`.
fn talk(count: usize, level: f32, pause: f32) -> Vec<AudioFrame> {
    (0..count).map(|index| frame(if index % 3 == 2 { pause } else { level })).collect()
}

#[tokio::test]
async fn a_stop_that_loses_quiet_speech_tells_it_and_one_that_loses_silence_does_not() {
    // RMS 0.004 is a far or quiet voice, under Whisper's gate but audible to Deepgram.
    // The pauses between words are the hold's own quiet level.
    let quiet = stop_refused_holding(talk(500, 0.004, 0.0003)).await;
    let quiet = quiet.expect("quiet speech went untold");
    assert!(quiet.starts_with("7 seconds"), "{quiet}");
    // A muted mic is zeros, and an unplugged one is noise far below that.
    assert!(stop_with_rest_refusing(500, 0.0).await.is_none());
    assert!(stop_with_rest_refusing(500, 0.0003).await.is_none());
}

#[tokio::test]
async fn a_stop_that_held_only_room_tone_says_nothing_and_one_with_a_voice_over_it_does() {
    for room in [0.003, 0.008] {
        assert!(stop_with_rest_refusing(500, room).await.is_none(), "room tone {room}");
    }
    // Quiet speech over room tone: the room alone is not counted, the voice is.
    for (room, voice) in [(0.003, 0.006), (0.008, 0.02)] {
        let said = stop_refused_holding(talk(500, voice, room)).await;
        let said = said.unwrap_or_else(|| panic!("a voice {voice} over {room} went untold"));
        assert!(said.starts_with("7 seconds"), "{said}");
    }
}

#[tokio::test]
async fn a_stop_that_loses_only_silence_says_nothing() {
    let said = stop_with_rest_answering(503, 150, 0.0).await;
    assert!(!said.iter().any(|event| matches!(event, TranscriptEvent::Missed(_))), "{said:?}");
}

#[test]
fn silence_in_the_hold_is_not_counted_as_lost_speech() {
    let frames: Vec<_> = (0..100).map(|index| frame(if index < 40 { 0.25 } else { 0.0 })).collect();
    assert_eq!(voiced(frames.iter(), LOST_FLOOR), 40);
}

/// Prints the uplink table: seconds kept for each uplink, round trip and hold. Run by hand.
#[tokio::test]
#[ignore = "prints a table"]
async fn shared_uplink_table() {
    for rtt_ms in [300, 800] {
        for kbps in [384.0, 512.0, 768.0, 1_024.0, 2_048.0, 20_000.0] {
            for hold_s in [7, 10, 30] {
                let (kept, missed, took) = stop_on_uplink(kbps, rtt_ms, hold_s).await;
                println!(
                    "UPLINK {kbps:>5} kbit/s call {rtt_ms:>3} ms hold {hold_s:>2} s: kept {:.1} s \
                     stop {took:.2?} told {}",
                    f64::from(u32::try_from(kept).unwrap()) / 50.0,
                    missed.is_some()
                );
            }
        }
    }
}

/// Prints calls and stop time for each tail held at a 600 ms round trip. Run by hand.
#[tokio::test]
#[ignore = "prints a table"]
async fn stop_tail_table() {
    for tenths in [12, 20, 30, 40, 120, 300] {
        let count = tenths * 5;
        let (seen, said, took) = stop_with_tail(count, Duration::from_millis(600), false).await;
        let (calls, words) = (seen.len(), finals(&said).len());
        println!("TAIL {tenths:>3} tenths: {calls} calls, stop {took:.2?}, {words} finals");
    }
}

#[tokio::test]
async fn a_body_cut_short_is_a_drop_and_a_stalled_body_is_a_timeout() {
    // The headers promise 1000 bytes. The first server closes after 1, the second stalls.
    let cut = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let stalled = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (cut_at, stalled_at) = (cut.local_addr().unwrap(), stalled.local_addr().unwrap());
    for (listener, hold) in [(cut, false), (stalled, true)] {
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            read_http(&mut stream).await;
            let head = "HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n{";
            stream.write_all(head.as_bytes()).await.unwrap();
            if hold {
                std::future::pending::<()>().await;
            }
        });
    }
    let dropped = rest_at(cut_at, Duration::from_secs(5)).transcribe(vec![0; 3_200]).await;
    assert!(matches!(dropped, Err(SttError::Dropped(_))), "{dropped:?}");
    let slow = rest_at(stalled_at, Duration::from_millis(400)).transcribe(vec![0; 3_200]).await;
    assert!(matches!(slow, Err(SttError::TimedOut)), "{slow:?}");
}

/// A session on REST alone, its socket blocked. REST gives `answers` in turn, each once it is
/// let go, and nothing after them.
struct OnRest {
    audio: mpsc::Sender<AudioFrame>,
    heard: mpsc::Receiver<TranscriptEvent>,
    answer: mpsc::Sender<()>,
    said: Vec<TranscriptEvent>,
    quiet: crate::Quiet,
    start: std::time::Instant,
}

impl OnRest {
    async fn answering(answers: &'static [&'static str]) -> Self {
        let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let request = ws_request(&websocket);
        let rest_addr = http.local_addr().unwrap();
        blocked_socket(websocket);
        let (answer, mut let_go) = mpsc::channel(8);
        tokio::spawn(async move {
            for words in answers {
                let (mut stream, _) = http.accept().await.unwrap();
                read_http(&mut stream).await;
                let_go.recv().await;
                respond(&mut stream, "200 OK", rest_answer(words)).await;
            }
            std::future::pending::<()>().await;
        });
        // One frame at a time, so a frame has been taken in once the next one is.
        let (audio, capture) = mpsc::channel(1);
        let (events, heard) = mpsc::channel(256);
        tokio::spawn(async move {
            let rest = rest_at(rest_addr, Duration::from_secs(30));
            run(request, &rest, capture, &events, QUICK).await
        });
        Self {
            audio,
            heard,
            answer,
            said: Vec::new(),
            quiet: crate::Quiet::default(),
            start: std::time::Instant::now(),
        }
    }

    /// Lets the next answer go and reads on to the end of it.
    async fn answered(&mut self) {
        self.answer.send(()).await.unwrap();
        self.hear(|event| matches!(event, TranscriptEvent::Transcribed)).await;
    }

    async fn hear(&mut self, last: impl Fn(&TranscriptEvent) -> bool) {
        until(&mut self.heard, &mut self.said, |said| said.last().is_some_and(&last)).await;
        for event in self.said.drain(..) {
            self.quiet.note(&event, self.start);
        }
    }

    /// Whether the room would read quiet if nothing more were heard for `secs` seconds.
    fn quiet_after(&self, secs: u64) -> bool {
        self.quiet.is_quiet(self.start + Duration::from_secs(secs))
    }
}

#[tokio::test]
async fn a_pause_on_rest_alone_reads_as_a_quiet_room() {
    let mut session = OnRest::answering(&["Turn to John 3:16, church,", "", "", "Now"]).await;
    feed(&session.audio, REST_FRAMES, 0.25).await;
    session.answered().await;
    assert!(!session.quiet_after(10), "the last batch had words in it");
    feed(&session.audio, REST_FRAMES, 0.0).await;
    session.answered().await;
    assert!(session.quiet_after(2));
    // A silent batch out for a while is no reason to think someone is speaking, once it is back.
    feed(&session.audio, REST_FRAMES, 0.0).await;
    session.answered().await;
    assert!(session.quiet_after(2));
    // The voice alone ends the quiet, seconds before its words are back.
    feed(&session.audio, 20, 0.25).await;
    session.hear(|event| matches!(event, TranscriptEvent::SpeechStarted)).await;
    assert!(!session.quiet_after(4));
}

#[tokio::test]
async fn speech_that_waits_for_rest_keeps_the_room_from_reading_quiet() {
    let mut session = OnRest::answering(&["Turn to John 3:16, church,", "", ""]).await;
    feed(&session.audio, REST_FRAMES, 0.25).await;
    session.answered().await;
    // "No, sorry" is said while the silence before it is still out.
    feed(&session.audio, REST_FRAMES, 0.0).await;
    feed(&session.audio, 20, 0.25).await;
    feed(&session.audio, 20, 0.0).await;
    session.answered().await;
    assert!(!session.quiet_after(4));
    // It was a cough: the batch it went out in had no words either.
    feed(&session.audio, REST_FRAMES, 0.0).await;
    session.answered().await;
    assert!(session.quiet_after(2));
}
