//! Manual benchmark for choosing the embedding model and device. It needs
//! local model files.
//!
//! ```powershell
//! $env:HARK_BENCH_MODEL = "C:\path\to\model_quantized.onnx"
//! $env:HARK_BENCH_TOKENIZER = "C:\path\to\tokenizer.json"
//! cargo test --manifest-path src-tauri/Cargo.toml -p hark-detection `
//!   --features directml --test embed_bench -- --ignored --nocapture
//! ```
//! Run it once with the INT8 model and once with FP32, then compare the
//! latency it prints for each device.

#![cfg(feature = "onnx")]

use std::path::PathBuf;
use std::time::Instant;

use hark_detection::semantic::embedder::TextEmbedder;
use hark_detection::{Acceleration, OnnxEmbedder};

const SAMPLE: &str =
    "for God so loved the world that he gave his only begotten son that \
     whosoever believeth in him should not perish but have everlasting life";

fn bench(label: &str, accel: Acceleration, model: &PathBuf, tokenizer: &PathBuf) {
    let embedder = match OnnxEmbedder::load_with_acceleration(model, tokenizer, accel) {
        Ok(e) => e,
        Err(e) => {
            println!("{label}: load failed ({e}), skipped");
            return;
        }
    };
    // Warm up so session setup and GPU shader compilation aren't timed.
    for _ in 0..3 {
        let _ = embedder.embed(SAMPLE);
    }
    let runs: u32 = 20;
    let start = Instant::now();
    for _ in 0..runs {
        embedder.embed(SAMPLE).expect("embed");
    }
    let avg = start.elapsed() / runs;
    println!(
        "{label}: device={}, avg={avg:?} over {runs} runs",
        embedder.device_label()
    );
}

#[test]
#[ignore = "manual benchmark, needs local model files via HARK_BENCH_* env vars"]
fn embed_bench() {
    let model = PathBuf::from(
        std::env::var("HARK_BENCH_MODEL").expect("set HARK_BENCH_MODEL"),
    );
    let tokenizer = PathBuf::from(
        std::env::var("HARK_BENCH_TOKENIZER").expect("set HARK_BENCH_TOKENIZER"),
    );
    bench("cpu", Acceleration::Cpu, &model, &tokenizer);
    bench("auto(gpu)", Acceleration::Auto, &model, &tokenizer);
}
