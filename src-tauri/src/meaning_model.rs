//! Loading the model behind meaning search as Hark starts, with the vectors of
//! every verse. Without them Hark still hears spoken references.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use hark_detection::semantic::embedder::TextEmbedder;
use hark_detection::semantic::index::VectorIndex;
use hark_detection::semantic::profile::{find_model_file, EmbeddingProfile, IndexManifest};
use hark_detection::{
    Acceleration, DetectionError, DetectionPipeline, HnswVectorIndex, OnnxEmbedder,
    SemanticDetector,
};
use tauri::{AppHandle, Manager};

use crate::commands::saved_data::read_saved_value;
use crate::state::{lock_or_recover, AppState};

/// What meaning search is loaded from.
struct Files {
    model: PathBuf,
    tokenizer: PathBuf,
    /// How this model pools and prompts.
    profile: Result<EmbeddingProfile, DetectionError>,
    verses: Option<Verses>,
}

/// The verse vectors, and the verse each one belongs to.
struct Verses {
    vectors: PathBuf,
    ids: PathBuf,
}

/// Find the model and load it off the main thread. Tauri has already made the
/// windows and none of them can paint until setup returns, so loading here held
/// a blank window for as long as the model took (seconds on `DirectML` or an old
/// CPU). Until it lands, detection uses the direct matcher and meaning search
/// reports it can't run.
pub fn load(app: &AppHandle) {
    let acceleration = saved_acceleration(app);
    let Some(files) = find_files(app) else {
        log::info!("Embedding model not found in models/embedding (needs the ONNX file, tokenizer.json and hark-embedding.json). Semantic search disabled. Run 'bun run download:model' to download.");
        return;
    };
    let handle = app.clone();
    let spawned = std::thread::Builder::new()
        .name("embedding-load".into())
        .spawn(move || load_files(&handle, files, acceleration));
    if let Err(e) = spawned {
        log::warn!("Could not start loading the embedding model: {e}");
    }
}

/// The AI acceleration choice in Settings, kept in `AppState` too, so it is right
/// there even when the model is missing.
///
/// The frontend hydrates settings after setup runs, so this reads the saved
/// file. It is read straight from disk, not through the store plugin: the plugin
/// would open an unreadable file as an empty store, keep it registered, and write
/// it over the file at exit. The frontend's `check_saved_file` then reports the
/// file and keeps a copy.
fn saved_acceleration(app: &AppHandle) -> Acceleration {
    let choice = read_saved_value(app, "settings.json", "aiAcceleration")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_else(|| "auto".to_string());
    log::info!("[AI] acceleration preference at boot: {choice}");
    let acceleration = if choice == "cpu" {
        Acceleration::Cpu
    } else {
        Acceleration::Auto
    };
    lock_or_recover(&app.state::<Mutex<AppState>>()).ai_acceleration = choice;
    acceleration
}

/// `models/embedding` holds the ONNX file (4-bit first, see `MODEL_FILES`),
/// `tokenizer.json` and `hark-embedding.json`.
fn find_files(app: &AppHandle) -> Option<Files> {
    let installed = app.path().resource_dir().ok();
    let find = |name: &str| find_resource(installed.as_deref(), name);

    let dir = find("models/embedding")?;
    let tokenizer = dir.join("tokenizer.json");
    Some(Files {
        model: find_model_file(&dir)?,
        tokenizer: tokenizer.exists().then_some(tokenizer)?,
        profile: EmbeddingProfile::load(&dir),
        verses: find("embeddings/verses.bin")
            .zip(find("embeddings/verses-ids.bin"))
            .map(|(vectors, ids)| Verses { vectors, ids }),
    })
}

/// A file among the installed ones, or in the source tree for a dev build.
fn find_resource(installed: Option<&Path>, name: &str) -> Option<PathBuf> {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut places = installed.into_iter().chain([source.as_path()]);
    places.find_map(|dir| Some(dir.join(name)).filter(|path| path.exists()))
}

/// Load the model and the verse vectors, then hand them to the detection
/// pipeline. The pipeline is only locked to swap them in, so detection keeps
/// running while the files load.
fn load_files(app: &AppHandle, files: Files, acceleration: Acceleration) {
    log::info!("Embedding model file: {}", files.model.display());
    let embedder = match files.profile.and_then(|profile| {
        OnnxEmbedder::load_with_acceleration(&files.model, &files.tokenizer, profile, acceleration)
    }) {
        Ok(embedder) => embedder,
        Err(e) => {
            log::warn!("Failed to load ONNX model: {e}");
            return;
        }
    };
    log::info!("ONNX embedding model loaded on {}", embedder.device_label());
    lock_or_recover(&app.state::<Mutex<AppState>>()).embedder_device =
        embedder.device_label().to_string();

    let Some(verses) = files.verses else {
        log::info!("No pre-computed verse embeddings found. Run 'bun run export:verses' then the precompute binary.");
        return;
    };
    match load_verses(&verses, &embedder) {
        Ok(index) => {
            log::info!("Verse embeddings loaded ({} vectors)", index.len());
            let detector = SemanticDetector::new(Box::new(embedder), Box::new(index));
            lock_or_recover(&app.state::<Mutex<DetectionPipeline>>()).set_semantic(detector);
        }
        Err(e) => log::warn!("Failed to load verse embeddings: {e}"),
    }
}

/// Load the verse vectors if this model made them. Vectors from another model,
/// pooling or size would load fine and then match the wrong verses.
fn load_verses(
    verses: &Verses,
    embedder: &OnnxEmbedder,
) -> Result<HnswVectorIndex, DetectionError> {
    let dim = embedder.dimension();
    let made = IndexManifest::load(&verses.vectors)?;
    if !made.profile.same_space(embedder.profile()) || made.dimension != dim {
        return Err(DetectionError::Internal(format!(
            "verse vectors were built with {:?} at {} dims, the model is {:?} at {dim} dims. Run 'bun run precompute:embeddings' again",
            made.profile.model,
            made.dimension,
            embedder.profile().model
        )));
    }
    HnswVectorIndex::load(&verses.vectors, &verses.ids, dim, made.format)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// This crate's own folder stands in for the installed files. It has a
    /// `Cargo.toml`, and the source tree above it has a `package.json`.
    fn installed() -> &'static Path {
        Path::new(env!("CARGO_MANIFEST_DIR"))
    }

    #[test]
    fn an_installed_file_comes_before_the_source_tree() {
        // Both have a .gitignore.
        let found = find_resource(Some(installed()), ".gitignore");

        assert_eq!(found, Some(installed().join(".gitignore")));
    }

    #[test]
    fn a_dev_build_finds_files_in_the_source_tree() {
        for installed in [Some(installed()), None] {
            let found = find_resource(installed, "package.json");

            assert_eq!(
                found,
                Some(
                    Path::new(env!("CARGO_MANIFEST_DIR"))
                        .join("..")
                        .join("package.json")
                )
            );
        }
    }

    #[test]
    fn a_file_in_neither_place_is_not_found() {
        assert_eq!(
            find_resource(Some(installed()), "models/no-such-model"),
            None
        );
    }
}
