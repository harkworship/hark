//! Feeds a recording to Whisper at realtime speed and prints when each final comes back.
//! Each line says how many ms it came after the last speech ended (negative means the
//! recording was still talking). Word times aren't used because Whisper's timestamps are
//! stretched when the encoder window is shortened.
//!
//! ```text
//! HARK_VOICE_MODEL=ggml-tiny.en.bin HARK_VOICE_PCM=jfk.pcm \
//!     cargo run --release -p hark-stt --features whisper --example voice_latency
//! ```
//!
//! The PCM is 16 kHz mono signed 16-bit little endian. Optional: `HARK_VOICE_TAIL_MS` is the
//! silence sent after the last speech before the audio closes (default 400), and
//! `HARK_VOICE_THREADS` is the Whisper thread count (default 2).

use std::time::Duration;

use hark_audio::{AudioFrame, FRAME_MS, FRAME_SAMPLES};
use hark_stt::{TranscriptEvent, WhisperProvider};
use tokio::sync::mpsc;
use tokio::time::{sleep_until, Instant};

/// Same loudness the chunker treats as speech.
const VOICE_RMS: f64 = 0.01;

fn env_number(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|value| value.parse().ok()).unwrap_or(default)
}

fn env_path(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("set {name}"))
}

fn is_voice(frame: &[i16; FRAME_SAMPLES]) -> bool {
    let energy: f64 = frame.iter().map(|&sample| (f64::from(sample) / 32_768.0).powi(2)).sum();
    (energy / f64::from(u16::try_from(FRAME_SAMPLES).unwrap_or(u16::MAX))).sqrt() > VOICE_RMS
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    let model = env_path("HARK_VOICE_MODEL");
    let bytes = std::fs::read(env_path("HARK_VOICE_PCM")).expect("could not read the PCM file");
    let mut input: Vec<i16> =
        bytes.as_chunks::<2>().0.iter().map(|&pair| i16::from_le_bytes(pair)).collect();
    let speech_end_ms = input
        .as_chunks::<FRAME_SAMPLES>()
        .0
        .iter()
        .rposition(is_voice)
        .map_or(0, |index| (index as u64 + 1) * FRAME_MS);
    let total_ms = speech_end_ms + env_number("HARK_VOICE_TAIL_MS", 400);
    let frames = usize::try_from(total_ms / FRAME_MS).unwrap_or(0);
    input.resize(frames * FRAME_SAMPLES, 0);

    let threads = i32::try_from(env_number("HARK_VOICE_THREADS", 2)).unwrap_or(2);
    let provider = WhisperProvider::new(model.into(), None, threads, false);
    let (events, mut heard) = mpsc::channel(64);
    let (audio, capture) = mpsc::channel(128);
    let session = tokio::spawn(provider.start(capture, events));
    loop {
        match heard.recv().await {
            Some(TranscriptEvent::Connected) => break,
            Some(TranscriptEvent::Error(error)) => panic!("could not start: {error}"),
            Some(_) => {}
            None => panic!("whisper stopped before it loaded: {:?}", session.await),
        }
    }

    let start = Instant::now();
    let feed = tokio::spawn(async move {
        let (slices, _) = input.as_chunks::<FRAME_SAMPLES>();
        for (index, slice) in slices.iter().enumerate() {
            let at = start + Duration::from_millis((index as u64 + 1) * FRAME_MS);
            sleep_until(at).await;
            let frame = AudioFrame {
                samples: std::array::from_fn(|i| f32::from(slice[i]) / 32_768.0),
                timestamp_ms: index as u64 * FRAME_MS,
            };
            audio.send(frame).await.expect("whisper stopped reading audio");
        }
        // Dropping the sender is the operator pressing stop.
    });
    println!("speech ends at {speech_end_ms} ms, audio closes at {total_ms} ms");

    let (mut words, mut errors) = (0, 0);
    while let Some(event) = heard.recv().await {
        let now = i128::try_from(start.elapsed().as_millis()).unwrap_or(0);
        match event {
            TranscriptEvent::Final { transcript, .. } => {
                words += transcript.split_whitespace().count();
                let after = now - i128::from(speech_end_ms);
                println!("final at {now:>6} ms ({after:>6} ms after speech): {transcript}");
            }
            TranscriptEvent::Error(error) | TranscriptEvent::Missed(error) => {
                errors += 1;
                println!("error at {now:>6} ms: {error}");
            }
            _ => {}
        }
    }
    feed.await.expect("feeder panicked");
    println!("words {words}, errors {errors}");
    println!("session: {:?}", session.await.expect("session panicked"));
}
