mod commands;
mod events;
#[cfg(target_os = "linux")]
mod media_http;
mod memstats;
mod quit;
mod state;

use std::sync::Mutex;

/// Send `set_active_translation` to its own handler and every other command to
/// `handler`. A Bible switch takes its number as the request arrives, because
/// an async command runs only once its task does, and a later switch's task
/// can run first.
fn route_bible_switch<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        if invoke.message.command() == "set_active_translation" {
            return commands::bible::set_active_translation(invoke);
        }
        handler(invoke)
    }
}

#[expect(clippy::too_many_lines, reason = "app setup is inherently complex")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = || tauri::generate_context!();
    // Opened from the download, Hark installs itself and nothing below loads.
    #[cfg(unix)]
    if let Some(setup) = hark_installer::opened_to_install() {
        return setup.run(context());
    }
    // Before anything else, while no other thread can read the environment.
    #[cfg(target_os = "linux")]
    media_http::tune_download_buffer();
    // Load src-tauri/.env first, then ../.env from the project root.
    dotenvy::dotenv().ok();
    dotenvy::from_filename("../.env").ok();
    // The log plugin goes first so later plugins' setup can log.
    let builder = tauri::Builder::default().plugin(
        tauri_plugin_log::Builder::new()
            .level(tauri_plugin_log::log::LevelFilter::Info)
            // ONNX Runtime logs about 170 lines per verse embedding at info.
            .level_for("ort", tauri_plugin_log::log::LevelFilter::Warn)
            .build(),
    );
    // Quit saves first, like closing the window (see quit.rs).
    #[cfg(target_os = "macos")]
    let builder = builder.menu(quit::menu);
    // WebKitGTK can't play video from asset:, so serve media on loopback.
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(media_http::plugin());
    builder
        .on_menu_event(quit::on_menu_event)
        // The main window starts hidden and shows once the loader page has
        // loaded. Shown at once, WebView2 flashed its own dark surface before
        // the page's first paint. The app's code loads after this point, so
        // it comes quickly. Setup shows it anyway after a few seconds.
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                show_main(&webview.window());
            }
        })
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(commands::saved_data::SaveOrder::default())
        .manage(commands::claude::DesignJobs::default())
        .manage(Mutex::new(state::AppState::new()))
        .manage(Mutex::new(hark_detection::DetectionPipeline::new()))
        .manage(Mutex::new(hark_broadcast::ndi::NdiRuntime::default()))
        .manage(Mutex::new(hark_detection::DirectDetector::new()))
        .manage(Mutex::new(hark_detection::DetectionMerger::new()))
        .manage(Mutex::new(hark_detection::ReadingMode::new()))
        .manage(Mutex::new(commands::song_detection::SessionSpotter::new()))
        .manage(Mutex::new(commands::song_detection::SongCooldown::new()))
        .manage(Mutex::new(commands::remote::OscRuntime::new()))
        .manage(Mutex::new(commands::remote::HttpRuntime::new()))
        .manage(Mutex::new(commands::live_output::LiveOutputState::default()))
        .manage(Mutex::new(commands::live_output::StageDataState::default()))
        .manage(commands::detection::MeaningSearch::new())
        .manage(commands::whisper_model::ModelJobs::default())
        .manage(commands::packs::Packs::default())
        .invoke_handler(route_bible_switch(tauri::generate_handler![
            commands::saved_data::check_saved_file,
            commands::saved_data::keep_saved_copy,
            commands::saved_data::set_saved_value,
            commands::saved_data::saved_order,
            commands::window_mode::remember_window_mode,
            commands::bible::list_translations,
            commands::bible::list_books,
            commands::bible::get_chapter,
            commands::bible::get_verse,
            commands::bible::search_verses,
            commands::bible::get_translation_verses_for_search,
            commands::bible::get_cross_references,
            commands::packs::pack_catalogue,
            commands::packs::add_bible,
            commands::packs::remove_bible,
            commands::packs::add_hymnal,
            commands::bible::get_active_translation,
            commands::songs::list_hymnals,
            commands::songs::list_songs,
            commands::songs::get_song,
            commands::songs::get_family_sibling,
            commands::songs::search_songs,
            commands::songs::find_songs,
            commands::hymnal_import::import_openlyrics,
            commands::hymnal_import::import_openlyrics_bytes,
            commands::hymnal_import::import_hark_hymnal,
            commands::hymnal_import::import_hark_hymnal_bytes,
            commands::hymnal_import::delete_hymnal,
            commands::hymnal_import::rename_hymnal,
            commands::detection::detect_verses,
            commands::detection::detection_status,
            commands::detection::semantic_search,
            commands::detection::toggle_paraphrase_detection,
            commands::detection::reading_mode_status,
            commands::detection::stop_reading_mode,
            commands::detection::set_ai_acceleration,
            commands::song_detection::set_number_hymnal,
            commands::song_detection::set_hymnals_off,
            commands::audio::get_audio_devices,
            commands::audio::set_mic_gain,
            commands::audio::start_mic_check,
            commands::audio::stop_mic_check,
            commands::keys::check_service_key,
            commands::keys::open_key_page,
            commands::stt::start_transcription,
            commands::stt::stop_transcription,
            commands::whisper_model::whisper_model_status,
            commands::whisper_model::download_whisper_model,
            commands::whisper_model::cancel_whisper_download,
            commands::whisper_model::delete_whisper_model,
            commands::whisper_model::check_whisper_speed,
            commands::claude::claude_design,
            commands::claude::claude_cancel,
            commands::claude::stash_notes,
            commands::cloud::cloud_status,
            commands::cloud::cloud_sign_in,
            commands::cloud::cloud_cancel_sign_in,
            commands::cloud::cloud_sign_out,
            commands::cloud::cloud_account,
            commands::cloud::cloud_switch_church,
            commands::cloud::cloud_accept_invite,
            commands::cloud::cloud_decline_invite,
            commands::cloud::cloud_summarize,
            commands::cloud::cloud_open_portal,
            commands::cloud::summary_folder_exists,
            commands::cloud::summary_write_file,
            commands::cloud::summary_open_file,
            commands::broadcast::list_monitors,
            commands::broadcast::start_ndi,
            commands::broadcast::stop_ndi,
            commands::broadcast::get_ndi_status,
            commands::broadcast::push_ndi_frame,
            commands::broadcast::repeat_ndi_frame,
            commands::broadcast::open_ndi_site,
            commands::display_names::display_labels,
            commands::live_output::set_live_output,
            commands::live_output::get_live_output,
            commands::live_output::show_live_output,
            commands::live_output::hide_live_output,
            commands::live_output::live_output_is_open,
            commands::live_output::live_output_shown_on,
            commands::live_output::live_output_follow,
            commands::live_output::set_stage_data,
            commands::live_output::get_stage_data,
            commands::live_output::show_stage_display,
            commands::live_output::hide_stage_display,
            commands::live_output::stage_display_is_open,
            commands::live_output::stage_display_shown_on,
            commands::live_output::stage_display_follow,
            commands::media::import_media,
            commands::media::import_media_bytes,
            commands::media::delete_media,
            commands::decks::media_root,
            commands::decks::decks_open,
            commands::decks::decks_write,
            commands::decks::media_from_data_urls,
            commands::decks::media_from_library,
            commands::decks::media_inline,
            commands::decks::media_sweep,
            commands::presentations::import_pptx,
            commands::presentations::import_pptx_bytes,
            commands::pptx::render_pptx,
            commands::pptx::render_pptx_bytes,
            commands::pptx::rerender_pptx,
            commands::pptx::open_in_powerpoint,
            commands::pptx::delete_pptx,
            commands::pptx::cleanup_pptx,
            commands::fonts::list_system_fonts,
            commands::harkpres::harkpres_export,
            commands::harkpres::harkpres_import,
            commands::harkpres::harkpres_import_bytes,
            commands::harkpres::deck_fonts,
            commands::remote::start_osc,
            commands::remote::stop_osc,
            commands::remote::get_osc_status,
            commands::remote::start_http,
            commands::remote::stop_http,
            commands::remote::get_http_status,
            commands::remote::update_remote_status,
            commands::remote::get_remote_address,
            commands::remote::new_remote_code,
            commands::remote::remote_disconnect_all,
            commands::remote::start_relay,
            commands::remote::stop_relay,
        ]))
        .setup(|app| {
            use tauri::Manager;

            commands::window_mode::paint_main_window(app.handle());
            if let Some(main) = app.get_webview_window("main") {
                let main = main.as_ref().window();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    show_main(&main);
                });
            }
            memstats::spawn();

            let cloud_dir = match app.path().app_local_data_dir() {
                Ok(dir) => dir.join("cloud"),
                Err(e) => {
                    log::warn!(
                        "No data folder for the Hark Cloud sign-in ({e}). \
                         It will not last past this run"
                    );
                    std::env::temp_dir().join("hark-cloud")
                }
            };
            app.manage(commands::cloud::CloudState::new(cloud_dir));

            // NDI ships with Hark under <resource dir>/ndi (see tauri.<os>.conf.json).
            if let Ok(dir) = app.path().resource_dir() {
                if let Ok(mut ndi) = app.state::<Mutex<hark_broadcast::ndi::NdiRuntime>>().lock() {
                    ndi.set_resource_ndi_dir(dir.join("ndi"));
                }
            }

            // Use the resource dir in production and fall back to the dev path.
            let db_path = app
                .path()
                .resource_dir()
                .map(|p| p.join("hark.db"))
                .ok()
                .filter(|p| p.exists())
                .unwrap_or_else(|| {
                    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                        .join("../data/hark.db")
                });

            if db_path.exists() {
                // Resolve the writable user hymnal DB path. If the local data
                // dir is unavailable or its parent can't be created, fall back
                // to plain open() with an in-memory user corpus so the app
                // still boots in restricted environments.
                let user_db_path = app
                    .path()
                    .app_local_data_dir()
                    .ok()
                    .map(|dir| dir.join("hymnals").join("user-hymnals.db"))
                    .and_then(|p| {
                        if let Some(parent) = p.parent() {
                            if let Err(e) = std::fs::create_dir_all(parent) {
                                log::warn!(
                                    "Could not create user-hymnal directory {}: {e}. \
                                     Hymn imports will not persist this session",
                                    parent.display()
                                );
                                return None;
                            }
                        }
                        Some(p)
                    });

                let bible_db = if let Some(ref user_path) = user_db_path {
                    match hark_bible::BibleDb::open_with_user_db(&db_path, user_path) {
                        Ok(db) => {
                            log::info!(
                                "Bible database loaded from {} (user DB: {})",
                                db_path.display(),
                                user_path.display()
                            );
                            db
                        }
                        Err(e) => {
                            log::warn!(
                                "Failed to open user-hymnal DB {}: {e}. \
                                 Falling back to an in-memory user corpus",
                                user_path.display()
                            );
                            hark_bible::BibleDb::open(&db_path)
                                .expect("Failed to open Bible database")
                        }
                    }
                } else {
                    log::info!("Bible database loaded from {}", db_path.display());
                    hark_bible::BibleDb::open(&db_path)
                        .expect("Failed to open Bible database")
                };

                let managed_state = app.state::<Mutex<state::AppState>>();
                let mut state = managed_state.lock().unwrap();
                bible_db.set_hymnals_off(&state.hymnals_off);
                state.bible_db = Some(std::sync::Arc::new(bible_db));
                drop(state);
            } else {
                log::warn!("Bible database not found at {}", db_path.display());
            }

            // AI acceleration preference. The frontend hydrates settings after
            // setup runs, so read the saved file here. It is read straight
            // from disk, not through the store plugin: the plugin would open
            // an unreadable file as an empty store, keep it registered, and
            // write it over the file at exit. The frontend's check_saved_file
            // then reports the file and keeps a copy.
            let accel_pref = commands::saved_data::read_saved_value(app.handle(), "settings.json", "aiAcceleration")
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_else(|| "auto".to_string());
            let accel = if accel_pref == "cpu" {
                hark_detection::Acceleration::Cpu
            } else {
                hark_detection::Acceleration::Auto
            };

            // Store the preference in AppState now so the field is right even
            // when the ONNX model is missing. embedder_device is set below once
            // the model loads.
            {
                let managed_state = app.state::<Mutex<state::AppState>>();
                let mut st = state::lock_or_recover(&managed_state);
                st.ai_acceleration.clone_from(&accel_pref);
            }
            log::info!("[AI] acceleration preference at boot: {accel_pref}");

            // Load the ONNX embedding model and the precomputed verse index.
            // Prefer the bundled resource dir first, matching hark.db above,
            // then fall back to the repo tree for development runs.
            let resource_dir = app.path().resource_dir().ok();
            let resolve_resource = |rel: &str| -> Option<std::path::PathBuf> {
                if let Some(bundled) = resource_dir
                    .as_ref()
                    .map(|dir| dir.join(rel))
                    .filter(|p| p.exists())
                {
                    return Some(bundled);
                }
                let dev = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("..")
                    .join(rel);
                dev.exists().then_some(dev)
            };

            // models/embedding holds the ONNX file (4-bit first, see
            // MODEL_FILES), tokenizer.json and hark-embedding.json, which
            // says how this model pools and prompts.
            let model_dir = resolve_resource("models/embedding");
            let model_path = model_dir
                .as_deref()
                .and_then(hark_detection::semantic::profile::find_model_file);
            let tokenizer_path = model_dir
                .as_ref()
                .map(|d| d.join("tokenizer.json"))
                .filter(|p| p.exists());
            let profile = model_dir.as_deref().map(hark_detection::semantic::profile::EmbeddingProfile::load);
            let embeddings_path = resolve_resource("embeddings/verses.bin");
            let ids_path = resolve_resource("embeddings/verses-ids.bin");

            if let (Some(model_path), Some(tokenizer_path), Some(profile)) = (model_path, tokenizer_path, profile) {
                // Off the main thread. Tauri has already made the windows and
                // none of them can paint until setup returns, so loading here
                // held a blank window for as long as the model took (seconds
                // on DirectML or an old CPU). Until it lands, detection uses
                // the direct matcher and meaning search reports it can't run.
                let handle = app.handle().clone();
                let spawned = std::thread::Builder::new()
                    .name("embedding-load".into())
                    .spawn(move || {
                        load_semantic(&handle, &model_path, &tokenizer_path, profile, accel, embeddings_path, ids_path);
                    });
                if let Err(e) = spawned {
                    log::warn!("Could not start loading the embedding model: {e}");
                }
            } else {
                log::info!("Embedding model not found in models/embedding (needs the ONNX file, tokenizer.json and hark-embedding.json). Semantic search disabled. Run 'bun run download:model' to download.");
            }

            Ok(())
        })
        .on_window_event(commands::live_output::on_window_event)
        .run(context())
        .expect("error while running tauri application");
}

/// Loads the embedding model and the verse index, then hands them to the
/// detection pipeline. The pipeline is only locked to swap them in, so
/// detection keeps running while the files load.
fn load_semantic(
    app: &tauri::AppHandle,
    model_path: &std::path::Path,
    tokenizer_path: &std::path::Path,
    profile: Result<hark_detection::semantic::profile::EmbeddingProfile, hark_detection::DetectionError>,
    accel: hark_detection::Acceleration,
    embeddings_path: Option<std::path::PathBuf>,
    ids_path: Option<std::path::PathBuf>,
) {
    use hark_detection::semantic::embedder::TextEmbedder;
    use hark_detection::semantic::index::VectorIndex;
    use tauri::Manager;
    log::info!("Embedding model file: {}", model_path.display());
    let embedder = match profile.and_then(|profile| {
        hark_detection::OnnxEmbedder::load_with_acceleration(model_path, tokenizer_path, profile, accel)
    }) {
        Ok(embedder) => embedder,
        Err(e) => {
            log::warn!("Failed to load ONNX model: {e}");
            return;
        }
    };
    log::info!("ONNX embedding model loaded on {}", embedder.device_label());
    {
        let managed_state = app.state::<Mutex<state::AppState>>();
        let mut st = state::lock_or_recover(&managed_state);
        st.embedder_device = embedder.device_label().to_string();
    }
    let (Some(embeddings_path), Some(ids_path)) = (embeddings_path, ids_path) else {
        log::info!("No pre-computed verse embeddings found. Run 'bun run export:verses' then the precompute binary.");
        return;
    };
    let dim = embedder.dimension();
    // Vectors from another model, pooling or size would load fine and then
    // match the wrong verses.
    let checked = hark_detection::semantic::profile::IndexManifest::load(&embeddings_path).and_then(|m| {
        if m.profile.same_space(embedder.profile()) && m.dimension == dim {
            Ok(m.format)
        } else {
            Err(hark_detection::DetectionError::Internal(format!(
                "verse vectors were built with {:?} at {} dims, the model is {:?} at {dim} dims. Run 'bun run precompute:embeddings' again",
                m.profile.model,
                m.dimension,
                embedder.profile().model
            )))
        }
    });
    match checked.and_then(|format| {
        hark_detection::HnswVectorIndex::load(&embeddings_path, &ids_path, dim, format)
    }) {
        Ok(index) => {
            log::info!("Verse embeddings loaded ({} vectors)", index.len());
            let detector = hark_detection::SemanticDetector::new(Box::new(embedder), Box::new(index));
            let managed_pipeline = app.state::<Mutex<hark_detection::DetectionPipeline>>();
            state::lock_or_recover(&managed_pipeline).set_semantic(detector);
        }
        Err(e) => log::warn!("Failed to load verse embeddings: {e}"),
    }
}

/// Show the main window if it is still hidden. Called once the loader page
/// has loaded, and from a timer in case that never comes.
fn show_main(window: &tauri::Window) {
    if window.is_visible().unwrap_or(true) {
        return;
    }
    if let Err(e) = window.show() {
        log::warn!("Could not show the main window: {e}");
    }
}
