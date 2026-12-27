mod commands;
mod events;
mod library;
mod logs;
mod meaning_model;
#[cfg(target_os = "linux")]
mod media_http;
mod memstats;
mod one_copy;
mod quit;
mod saved_files;
mod state;
#[cfg(test)]
mod test_app;

use std::sync::Mutex;

use tauri::Manager;

// Windows only starts a program that can show its newer dialogs when a manifest asks for
// them. tauri-build gives one to the app but not to the tests.
#[cfg(all(test, target_env = "msvc"))]
#[link(name = "resource", kind = "dylib")]
extern "C" {}

/// Send a Bible switch and a show of a screen to their own handlers, and every other
/// command to `handler`. A switch takes its number as the request arrives, and a show the
/// hides so far, because an async command runs only once its task does, and a later switch
/// or hide can run first.
fn route_on_arrival<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| match invoke.message.command() {
        "set_active_translation" => commands::bible::set_active_translation(invoke),
        "show_live_output" => commands::live_output::show_live_output(invoke),
        "show_stage_display" => commands::live_output::show_stage_display(invoke),
        _ => handler(invoke),
    }
}

/// All a screen's window may ask for: what to draw, a frame for its NDI feed, and Esc to
/// hide. `src/test/imports.test.ts` checks it against what the pages do ask for.
const FOR_THE_SCREENS: [&str; 10] = [
    "get_live_output",
    "get_stage_data",
    "get_alert",
    "hide_live_output",
    "hide_stage_display",
    "media_root",
    "deck_fonts",
    "get_ndi_status",
    "push_ndi_frame",
    "repeat_ndi_frame",
];

/// Pass on what a window may ask for. A screen draws whatever a deck or a theme holds, so
/// its page can't reach the files, the keys or the phones, whatever goes wrong in it.
/// Tauri's own permissions (`capabilities/screens.json`) only cover Tauri's commands.
fn keep_screens_to_their_own<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let window = invoke.message.webview_ref().label();
        let command = invoke.message.command();
        if window != "main" && !FOR_THE_SCREENS.contains(&command) {
            let why = format!("{command} not allowed on window {window}");
            log::warn!("[IPC] {why}");
            invoke.resolver.reject(why);
            return true;
        }
        handler(invoke)
    }
}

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
    let context = context();
    // Before anything opens a file in the data folder.
    let Some(claim) = one_copy::claim(&context.config().identifier) else {
        return;
    };
    let unlocked = claim.as_ref().err().map(ToString::to_string);
    let mut lock = claim.ok();
    // Keys for development: src-tauri/.env first, then ../.env from the project root. An
    // installed Hark reads no file from whichever folder it was started in.
    #[cfg(debug_assertions)]
    {
        dotenvy::dotenv().ok();
        dotenvy::from_filename("../.env").ok();
    }
    // The log plugin goes first so later plugins' setup can log.
    let builder = tauri::Builder::default().plugin(logs::plugin());
    // Quit saves first, like closing the window (see quit.rs).
    #[cfg(target_os = "macos")]
    let builder = builder.menu(quit::menu);
    // WebKitGTK can't play video from asset:, so serve media on loopback.
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(media_http::plugin());
    let builder = with_state(builder)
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
        .plugin(saved_files::plugin())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(keep_screens_to_their_own(commands_for_the_windows()))
        .setup(move |app| {
            if let Some(why) = unlocked {
                log::warn!("Nothing stops a second Hark from opening: {why}");
            }
            setup(app.handle());
            Ok(())
        })
        .on_window_event(commands::live_output::on_window_event);
    build(builder, context)
        .expect("error while running tauri application")
        .run(move |_, event| {
            // The plugins heard of it first, so every file is saved (see saved_files.rs).
            if matches!(event, tauri::RunEvent::Exit) {
                // Another Hark can open from here on, however long this one takes to go.
                drop(lock.take());
                end_now();
            }
        });
}

/// Build Hark, with what its pages ask for at start in place. Its windows open once it
/// runs, and Tauri calls `setup` only after the last of them. On Windows a page can ask
/// while the next window is still being made.
fn build<R: tauri::Runtime>(
    builder: tauri::Builder<R>,
    context: tauri::Context<R>,
) -> tauri::Result<tauri::App<R>> {
    let app = builder.build(context)?;
    ready_for_the_pages(app.handle());
    Ok(app)
}

/// End the process where it stands. A plain exit first takes down what C++ keeps for its
/// threads, and Whisper, still at work on what was last said, then crashed Hark on its way
/// out. Windows ends the threads first, so there a plain exit will do.
fn end_now() {
    log::logger().flush();
    #[cfg(unix)]
    // SAFETY: `_exit` takes any code, and runs nothing else of this process.
    unsafe {
        libc::_exit(0)
    }
}

/// What the commands keep from one call to the next.
fn with_state<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .manage(commands::saved_data::SaveOrder::default())
        .manage(quit::Quitting::default())
        .manage(commands::claude::DesignJobs::default())
        .manage(Mutex::new(state::AppState::new()))
        .manage(Mutex::new(hark_detection::SemanticDetector::stub()))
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
        .manage(Mutex::new(commands::live_output::AlertState::default()))
        .manage(commands::detection::MeaningSearch::new())
        .manage(commands::whisper_model::ModelJobs::default())
        .manage(commands::packs::Packs::default())
}

/// Everything the windows can ask Rust to do.
#[expect(clippy::too_many_lines, reason = "a list, one command a line")]
fn commands_for_the_windows<R: tauri::Runtime>() -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    route_on_arrival(tauri::generate_handler![
        commands::saved_data::check_saved_file,
        commands::saved_data::keep_saved_copy,
        commands::saved_data::set_saved_value,
        commands::saved_data::saved_order,
        quit::close_heard,
        commands::window_mode::remember_window_mode,
        commands::window_mode::was_booth,
        commands::bible::library_fault,
        commands::bible::list_translations,
        commands::bible::list_books,
        commands::bible::get_chapter,
        commands::bible::get_verse,
        commands::bible::search_verses,
        commands::bible::get_translation_verses_for_search,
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
        commands::hymnal_import::import_hark_hymnal,
        commands::hymnal_import::delete_hymnal,
        commands::hymnal_import::rename_hymnal,
        commands::detection::semantic_search,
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
        commands::broadcast::start_ndi,
        commands::broadcast::stop_ndi,
        commands::broadcast::get_ndi_status,
        commands::broadcast::push_ndi_frame,
        commands::broadcast::repeat_ndi_frame,
        commands::broadcast::open_ndi_site,
        commands::display_names::display_labels,
        commands::live_output::set_live_output,
        commands::live_output::get_live_output,
        commands::live_output::hide_live_output,
        commands::live_output::restart::restart_live_output,
        commands::live_output::live_output_is_open,
        commands::live_output::live_output_shown_on,
        commands::live_output::live_output_follow,
        commands::live_output::set_stage_data,
        commands::live_output::get_stage_data,
        commands::live_output::set_alert,
        commands::live_output::get_alert,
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
        commands::decks::media_sweep,
        commands::decks::unused_media,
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
        commands::remote::start_http,
        commands::remote::stop_http,
        commands::remote::update_remote_status,
        commands::remote::get_remote_address,
        commands::remote::new_remote_code,
        commands::remote::remote_disconnect_all,
        commands::remote::start_relay,
        commands::remote::stop_relay,
    ])
}

/// What needs the windows, or can wait for them.
fn setup(app: &tauri::AppHandle) {
    commands::window_mode::paint_main_window(app);
    if let Some(main) = app.get_webview_window("main") {
        let main = main.as_ref().window();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(4));
            show_main(&main);
        });
    }
    memstats::spawn();
    meaning_model::load(app);
}

fn ready_for_the_pages<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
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
        let ndi = app.state::<Mutex<hark_broadcast::ndi::NdiRuntime>>();
        state::lock_or_recover(&ndi).set_resource_ndi_dir(dir.join("ndi"));
    }

    library::load(app);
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
