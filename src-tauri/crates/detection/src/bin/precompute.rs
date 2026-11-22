//! Precomputes verse embeddings with the ONNX model.
//!
//!   cargo run -p hark-detection --features precompute-bin --release --bin precompute -- \
//!     --model-dir models/embedding \
//!     --verses data/verses-for-embedding.json \
//!     --output-embeddings embeddings/verses.bin \
//!     --output-ids embeddings/verses-ids.bin
//!
//! The model folder holds `hark-embedding.json`, `tokenizer.json` and the
//! ONNX file. Pass `--model` to pick a different ONNX file in it, such as the
//! FP32 build for the most accurate verse vectors.

use std::path::PathBuf;

/// One row of `verses-for-embedding.json`. Its `ref` field is not needed.
#[derive(serde::Deserialize)]
struct VerseEntry {
    id: i64,
    text: String,
}

fn main() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    let args: Vec<String> = std::env::args().collect();

    let model_dir = PathBuf::from(
        get_arg(&args, "--model-dir").unwrap_or_else(|| "models/embedding".to_string()),
    );
    let model_path = get_arg(&args, "--model").map_or_else(
        || hark_detection::semantic::profile::find_model_file(&model_dir)
            .expect("No ONNX model in the model folder"),
        PathBuf::from,
    );
    let tokenizer_path = model_dir.join("tokenizer.json");
    let verses_path = get_arg(&args, "--verses")
        .unwrap_or_else(|| "data/verses-for-embedding.json".to_string());
    let output_embeddings = get_arg(&args, "--output-embeddings")
        .unwrap_or_else(|| "embeddings/verses.bin".to_string());
    let output_ids = get_arg(&args, "--output-ids")
        .unwrap_or_else(|| "embeddings/verses-ids.bin".to_string());

    log::info!("=== Hark Verse Embedding Pre-computation ===");
    log::info!("Model: {}", model_path.display());
    log::info!("Verses: {verses_path}");
    log::info!("Output embeddings: {output_embeddings}");
    log::info!("Output IDs: {output_ids}");

    if let Some(parent) = PathBuf::from(&output_embeddings).parent() {
        std::fs::create_dir_all(parent).expect("Failed to create output directory");
    }

    let profile = hark_detection::semantic::profile::EmbeddingProfile::load(&model_dir)
        .expect("Failed to read the embedding profile");
    log::info!("Profile: {profile:?}");

    log::info!("Loading ONNX model...");
    let embedder = hark_detection::OnnxEmbedder::load(&model_path, &tokenizer_path, profile)
        .expect("Failed to load ONNX model");

    log::info!(
        "Model loaded. Embedding dimension: {}",
        hark_detection::semantic::embedder::TextEmbedder::dimension(&embedder)
    );

    log::info!("Reading verses from {verses_path}...");
    let verses_json = std::fs::read_to_string(&verses_path).expect("Failed to read verses JSON");

    let entries: Vec<VerseEntry> =
        serde_json::from_str(&verses_json).expect("Failed to parse verses JSON");

    log::info!("Loaded {} verses", entries.len());

    let verses: Vec<(i64, String)> = entries.into_iter().map(|e| (e.id, e.text)).collect();

    hark_detection::semantic::precompute::precompute_embeddings(
        &embedder,
        &verses,
        &PathBuf::from(&output_embeddings),
        &PathBuf::from(&output_ids),
    )
    .expect("Pre-computation failed");

    log::info!("=== Done! ===");
}

fn get_arg(args: &[String], flag: &str) -> Option<String> {
    args.iter()
        .position(|a| a == flag)
        .and_then(|i| args.get(i + 1))
        .cloned()
}
