//! Hymn numbers, titles and first lines said out loud.

use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager, State};

use super::meaning::truncate_safe;
use super::session::{emit_if_live, Live};
use crate::state::{lock_or_recover, AppState};

/// Find and resolve spoken hymn or song references ("hymn 250", "let's sing
/// Amazing Grace") and emit `song_detections`.
///
/// Spotting is pure and has its own mutex, as in [`super::direct::run_direct_detection`]. The
/// `AppState` lock is held only to query the DB. The verse path can emit a
/// result without verse text when `AppState` is busy, but the song path can't
/// do anything without the DB. So this takes a blocking lock instead of
/// try-and-skip. With try-and-skip, a spoken hymn number was lost whenever
/// the semantic worker held `AppState` at that moment, and we saw that happen
/// live. The worst case is a wait of a few ms. Only this function takes
/// `AppState` and then `SongCooldown`, so the blocking lock can't deadlock.
/// The cooldown guard is taken only while `AppState` is held, and both drop
/// before the emit. The cooldown belongs to one session: a lookup from a
/// session that has stopped and been replaced returns without touching it.
pub(super) fn run_song_detection(app: &AppHandle, live: &Live, transcript: &str) {
    use crate::commands::song_detection::SessionSpotter;

    let t0 = std::time::Instant::now();

    // 1. Spotting is pure and cheap, with its own mutex. Like the cooldown, the
    //    spotter belongs to one session, so a hymn word heard before Stop does
    //    not pair with a number heard after the next start.
    let spotter_state: State<'_, Mutex<SessionSpotter>> = app.state();
    let mut spotter = lock_or_recover(&spotter_state);
    if spotter.wants_titles(live.session) {
        // Read with the spotter unlocked, since the read takes `AppState`. Once a session,
        // and again after a hymnal is turned on or off.
        let switches = spotter.switches();
        drop(spotter);
        let titles = installed_titles(app, live);
        spotter = lock_or_recover(&spotter_state);
        if let Some(titles) = titles {
            spotter.set_titles(live.session, switches, titles);
        }
    }
    let queries = spotter.spot(live.session, transcript);
    let named = spotter.named_hymnal();
    drop(spotter);
    emit_songs(app, live, &queries, named.as_ref(), transcript, t0);
}

/// Every installed song title and first line, for the spotter to hear one said with no cue. `None` while the
/// DB isn't open, so the next fragment asks again. A failed read gives none and tells the
/// operator, and the spotter hears cued titles only, as before.
fn installed_titles(
    app: &AppHandle,
    live: &Live,
) -> Option<Arc<hark_detection::songs::TitleIndex>> {
    let app_managed: State<'_, Mutex<AppState>> = app.state();
    let db = lock_or_recover(&app_managed).bible_db.clone()?;
    let t0 = std::time::Instant::now();
    let mut unread = false;
    let titles = db.song_titles().unwrap_or_else(|e| {
        unread = true;
        log::warn!("[DET-SONG] Couldn't read song titles, hearing cued titles only: {e}");
        Vec::new()
    });
    // First lines are weaker evidence, so one heard is only a card. Without them titles still work.
    let lines = db.song_first_lines().unwrap_or_else(|e| {
        unread = true;
        log::warn!("[DET-SONG] Couldn't read first lines, hearing titles only: {e}");
        Vec::new()
    });
    if unread {
        emit_if_live(app, live, crate::events::EVENT_SONGS_UNREAD, ());
    }
    let index = hark_detection::songs::TitleIndex::new(&titles).with_first_lines(&lines);
    log::info!(
        "[DET-SONG] {} titles and first lines to hear, read in {:?}",
        index.len(),
        t0.elapsed()
    );
    Some(Arc::new(index))
}

/// Resolve spotted queries and emit them. Fragments and the hold-release tick
/// both come through here.
pub(super) fn emit_songs(
    app: &AppHandle,
    live: &Live,
    queries: &[hark_detection::SongQuery],
    named: Option<&hark_detection::HymnalName>,
    transcript: &str,
    t0: std::time::Instant,
) {
    if queries.is_empty() {
        return;
    }

    // 2. Resolve against the hymnal DB. AppState is held only to clone the
    //    handle and the hymnal slug, so a hymnal import never holds it up. The
    //    cooldown lock is blocking, which is fine inside spawn_blocking. See the
    //    doc comment above for why try-and-skip isn't used here.
    let crate::commands::song_detection::Resolved {
        results,
        missing,
        unread,
    } = {
        let app_managed: State<'_, Mutex<AppState>> = app.state();
        let (db, number_hymnal) = {
            let app_state = lock_or_recover(&app_managed);
            (app_state.bible_db.clone(), app_state.number_hymnal.clone())
        };
        let Some(db) = db else {
            return;
        };
        let cooldown_state: State<'_, Mutex<crate::commands::song_detection::SongCooldown>> =
            app.state();
        let mut cooldown = lock_or_recover(&cooldown_state);
        if !cooldown.enter_session(live.session) {
            return;
        }
        crate::commands::song_detection::resolve_queries(
            &db,
            &number_hymnal,
            named,
            queries,
            &mut cooldown,
        )
    }; // cooldown guard drops here

    if let Some(missing) = missing {
        log::info!(
            "[DET-SONG] Heard {} {}, lacks {:?}",
            missing.hymnal,
            missing.said(),
            missing.lacks
        );
        emit_if_live(
            app,
            live,
            crate::events::EVENT_SONG_HYMNAL_MISSING,
            &missing,
        );
    }
    if unread {
        emit_if_live(app, live, crate::events::EVENT_SONGS_UNREAD, ());
    }
    if results.is_empty() {
        return;
    }
    for r in &results {
        match r.number {
            Some(n) => log::info!(
                "[DET-SONG] Found: {} #{n} {} ({:.0}% {}) auto_q={}",
                r.collection,
                r.title,
                r.confidence * 100.0,
                r.source,
                r.auto_queued
            ),
            None => log::info!(
                "[DET-SONG] Found: {} {} ({:.0}% {}) auto_q={}",
                r.collection,
                r.title,
                r.confidence * 100.0,
                r.source,
                r.auto_queued
            ),
        }
    }
    emit_if_live(app, live, crate::events::EVENT_SONG_DETECTIONS, &results);
    log::debug!(
        "[DET-SONG] took {:?} for {:?}",
        t0.elapsed(),
        truncate_safe(transcript, 50)
    );
}

/// Whether a sentence is only an installed song title or first line that no verse says word for
/// word. "Amazing grace." then opens the song card alone, not a loose quote card above it, while
/// "Great is thy faithfulness." is still searched. A failed phrase read searches as before.
pub(super) fn names_song_only(app: &AppHandle, live: &Live, sentence: &str, said: &str) -> bool {
    use crate::commands::song_detection::SessionSpotter;

    let spotter_state: State<'_, Mutex<SessionSpotter>> = app.state();
    if !lock_or_recover(&spotter_state).names_song(live.session, sentence) {
        return false;
    }
    let db = {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let db = lock_or_recover(&managed).bible_db.clone();
        db
    };
    db.is_some_and(|db| {
        db.phrase_verses(said, 1)
            .is_ok_and(|verses| verses.is_empty())
    })
}
