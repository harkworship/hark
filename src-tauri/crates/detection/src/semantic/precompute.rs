//! Embeds every Bible verse and writes the binary files that
//! `HnswVectorIndex::load` reads. Needs the `onnx` feature.

#[cfg(feature = "onnx")]
use std::io::Write;
#[cfg(feature = "onnx")]
use std::path::Path;

#[cfg(feature = "onnx")]
use crate::error::DetectionError;
#[cfg(feature = "onnx")]
use super::embedder::TextEmbedder;
#[cfg(feature = "onnx")]
use super::onnx_embedder::OnnxEmbedder;

/// Embeds `(verse_id, verse_text)` pairs and writes two files.
///
/// Leave the embedder's prefix empty. Queries are embedded with none, and
/// the vectors only compare well when both sides match.
///
/// Both files use native byte order. `output_embeddings_path` gets a flat
/// `f32` array of `dim * num_verses` values. `output_ids_path` gets one `i64`
/// verse id per vector.
#[cfg(feature = "onnx")]
pub fn precompute_embeddings(
    embedder: &OnnxEmbedder,
    verses: &[(i64, String)],
    output_embeddings_path: &Path,
    output_ids_path: &Path,
) -> Result<(), DetectionError> {
    let total = verses.len();
    log::info!("Pre-computing embeddings for {total} verses ...");

    let mut emb_file = std::fs::File::create(output_embeddings_path).map_err(|e| {
        DetectionError::Internal(format!(
            "create {}: {e}",
            output_embeddings_path.display()
        ))
    })?;

    let mut ids_file = std::fs::File::create(output_ids_path).map_err(|e| {
        DetectionError::Internal(format!("create {}: {e}", output_ids_path.display()))
    })?;

    for (i, (verse_id, text)) in verses.iter().enumerate() {
        let embedding = embedder.embed(text)?;

        // SAFETY: f32 has no padding and a fixed layout, so viewing the
        // slice as bytes is sound.
        let emb_bytes: &[u8] = unsafe {
            std::slice::from_raw_parts(
                embedding.as_ptr().cast::<u8>(),
                embedding.len() * std::mem::size_of::<f32>(),
            )
        };
        emb_file.write_all(emb_bytes).map_err(|e| {
            DetectionError::Internal(format!("write embedding: {e}"))
        })?;

        let id_bytes = verse_id.to_ne_bytes();
        ids_file.write_all(&id_bytes).map_err(|e| {
            DetectionError::Internal(format!("write id: {e}"))
        })?;

        if (i + 1) % 1000 == 0 || i + 1 == total {
            log::info!("  embedded {}/{} verses", i + 1, total);
        }
    }

    log::info!("Pre-computation complete. Files written.");
    Ok(())
}
