//! Manual benchmark for choosing the embedding model and device. It needs
//! local model files.
//!
//! ```powershell
//! $env:HARK_BENCH_MODEL_DIR = "C:\path\to\models\embedding"
//! cargo test --manifest-path src-tauri/Cargo.toml -p hark-detection `
//!   --features directml --test embed_bench -- --ignored --nocapture
//! ```
//! Set `HARK_BENCH_MODEL` to time a different ONNX file in that folder, such
//! as FP32 against INT8.

#![cfg(feature = "onnx")]

use std::path::{Path, PathBuf};
use std::time::Instant;

use hark_detection::semantic::embedder::TextEmbedder;
use hark_detection::semantic::profile::{find_model_file, EmbeddingProfile};
use hark_detection::{Acceleration, OnnxEmbedder};

const SAMPLE: &str =
    "for God so loved the world that he gave his only begotten son that \
     whosoever believeth in him should not perish but have everlasting life";

fn bench(label: &str, accel: Acceleration, dir: &Path, model: &Path) {
    let profile = EmbeddingProfile::load(dir).expect("read hark-embedding.json");
    let tokenizer = dir.join("tokenizer.json");
    let embedder = match OnnxEmbedder::load_with_acceleration(model, &tokenizer, profile, accel) {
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
    let dir = PathBuf::from(
        std::env::var("HARK_BENCH_MODEL_DIR").expect("set HARK_BENCH_MODEL_DIR"),
    );
    let model = std::env::var("HARK_BENCH_MODEL").map_or_else(
        |_| find_model_file(&dir).expect("no ONNX file in HARK_BENCH_MODEL_DIR"),
        PathBuf::from,
    );
    bench("cpu", Acceleration::Cpu, &dir, &model);
    bench("auto(gpu)", Acceleration::Auto, &dir, &model);
}
