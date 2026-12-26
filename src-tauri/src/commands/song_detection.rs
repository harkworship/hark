#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
//! Song detection resolver. Turns [`hark_detection::SongQuery`] values into
//! [`SongDetectionResult`] emissions.
//!
//! Confidence bands and the cooldown that stops auto-queue floods live only
//! here. The spotter (`hark_detection`) and the DB layer (`hark_bible`) stay
//! out of policy.

mod both_said;

use both_said::BothSaid;

// ── Confidence constants ─────────────────────────────────────────────────────

/// Auto-queue threshold, the same one the verse path uses.
const AUTO_QUEUE_THRESHOLD: f64 = 0.80;

/// A hymn number, and the title said beside it, when no hymnal has both. Neither is sure. The
/// title goes first: it is several words heard right, and a number is one word easily misheard.
const DISAGREES_NUMBER: f64 = 0.60;
const DISAGREES_TITLE: f64 = 0.70;

/// Confidence of a title that was only sounded like among other words.
const SIMILAR: f64 = 0.60;

/// Set once the first-lines failure has been logged at warn.
static PREVIEWS_WARNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Set once a failed song lookup has been logged at warn.
static SEARCH_WARNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Logs a failure at warn the first time and at debug after, so a broken db shows in the
/// log without filling it.
fn log_failure(warned: &std::sync::atomic::AtomicBool, what: &str, e: &impl std::fmt::Display) {
    if warned.swap(true, std::sync::atomic::Ordering::Relaxed) {
        log::debug!("[DET-SONG] {what}: {e}");
    } else {
        log::warn!("[DET-SONG] {what}: {e}");
    }
}

/// What a song read gave, or `None` with the failure logged and `unread` set, so the
/// operator is told.
fn read<T>(result: Result<T, hark_bible::BibleError>, what: &str, unread: &mut bool) -> Option<T> {
    result.map_err(|e| {
        log_failure(&SEARCH_WARNED, what, &e);
        *unread = true;
    }).ok()
}

// ── Result type ──────────────────────────────────────────────────────────────

/// One resolved hymn or song detection, sent to the frontend.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongDetectionResult {
    pub hymnal_slug: String,
    pub song_id: i64,
    pub number: Option<i64>,
    pub title: String,
    pub collection: String,
    pub confidence: f64,
    /// `"hymn-number"`, `"hymn-code"`, `"title"`, or `"similar"` for a title only sounded like,
    /// which is listed with no card.
    pub source: String,
    pub auto_queued: bool,
    pub transcript_snippet: String,
}

/// Why a hymn that was called can't be shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Lacks {
    /// Hark doesn't have its hymnal.
    Hymnal,
    /// The hymnal is installed but turned off in Manage hymnals.
    Off,
    /// Hark's copy of the hymnal has no such hymn.
    Song,
}

/// A hymn number or code called that Hark can't show, for the island to mention once.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HymnalMissing {
    /// The hymnal's name as the operator knows it, e.g. "Methodist Hymn Book".
    pub hymnal: String,
    /// The hymn number, when a number was said.
    pub number: Option<i64>,
    /// The code, as in "N31", when a code was said instead.
    pub code: Option<String>,
    pub lacks: Lacks,
}

impl HymnalMissing {
    fn numbered(hymnal: &str, number: i32, lacks: Lacks) -> Self {
        Self { hymnal: hymnal.to_string(), number: Some(i64::from(number)), code: None, lacks }
    }

    fn coded(hymnal: &str, code: &str, lacks: Lacks) -> Self {
        Self { hymnal: hymnal.to_string(), number: None, code: Some(code.to_string()), lacks }
    }

    /// What was said in that hymnal: "46" or "N31".
    pub fn said(&self) -> String {
        self.code.clone().or_else(|| self.number.map(|n| n.to_string())).unwrap_or_default()
    }
}

/// What spotted queries came to.
#[derive(Default)]
pub struct Resolved {
    pub results: Vec<SongDetectionResult>,
    /// A hymn that was called and can't be shown.
    pub missing: Option<HymnalMissing>,
    /// The songs or hymnals couldn't be read, so something called may be left out.
    pub unread: bool,
}

// ── Confidence policy (pure, unit-tested) ────────────────────────────────────

/// The spotter only reports a hymn number next to a word like "hymn" or
/// "hymnal", so a successful lookup is near-certain.
///
/// This is one band for now. Splitting it by how strongly the number was
/// phrased would need `SongQuery` to grade its matches, which it doesn't yet.
pub(crate) fn number_confidence() -> f64 {
    0.95
}

/// `overlap` is |spoken ∩ candidate| / |candidate|, counting significant words.
/// `exact` means the normalized spoken text equals the candidate.
/// `cued` means the candidate followed a singing cue like "let's sing".
///
/// Returns `None` when the match is too weak to show as a suggestion.
pub(crate) fn title_confidence(overlap: f64, exact: bool, cued: bool) -> Option<f64> {
    if exact && cued {
        return Some(0.92); // only auto-queueable title path
    }
    if exact {
        return Some(0.70);
    }
    if overlap >= 0.75 && cued {
        return Some(0.72);
    }
    if overlap >= 0.6 {
        return Some(0.60);
    }
    None
}

// ── Overlap helpers (pure) ───────────────────────────────────────────────────

/// Stopwords dropped from both sides when computing overlap.
/// `normalized_eq` keeps them, because titles like "It Is Well With My Soul"
/// are mostly stopwords.
const STOPWORDS: &[&str] = &[
    "a", "an", "the", "and", "or", "of", "in", "on", "to", "for", "with", "is", "it", "my",
    "your", "our", "his", "her",
];

/// Split `s` into lowercase alphanumeric runs. Apostrophes inside a word stay and
/// everything else separates words. Empty tokens are dropped.
fn tokenize(s: &str) -> Vec<String> {
    // "'Tis" is "Tis" in the song list, so an apostrophe only counts inside a word.
    // Song words write "there’ll" where titles write "there'll": one apostrophe for both.
    s.split(|ch: char| !(ch.is_alphanumeric() || ch == '\'' || ch == '’'))
        .map(|word| word.trim_matches(['\'', '’']).replace('’', "'"))
        .filter(|word| !word.is_empty())
        .map(|word| word.to_ascii_lowercase())
        // "O Come, All Ye Faithful" is heard as "Oh, come, all ye faithful".
        .map(|word| if word == "oh" { "o".to_string() } else { word })
        .collect()
}

/// Word overlap of `spoken` against `candidate` (a title or first lyric line),
/// divided by the candidate's significant word count. Ignores case,
/// punctuation and stopwords.
///
/// - A candidate with no significant words gives 0.0.
/// - overlap = (candidate words present in spoken set) / candidate word count.
pub(crate) fn title_overlap(spoken: &str, candidate: &str) -> f64 {
    let spoken_tokens = tokenize(spoken);
    let cand_tokens = tokenize(candidate);

    let cand_sig: Vec<&str> = cand_tokens
        .iter()
        .map(String::as_str)
        .filter(|w| !STOPWORDS.contains(w))
        .collect();

    if cand_sig.is_empty() {
        return 0.0;
    }

    // The spoken set keeps every token, stopwords included. Only the candidate's
    // significant words are counted, so extra stopwords here are harmless.
    let spoken_set: std::collections::HashSet<&str> =
        spoken_tokens.iter().map(String::as_str).collect();

    let hits = cand_sig
        .iter()
        .filter(|w| spoken_set.contains(*w))
        .count();

    #[expect(
        clippy::cast_precision_loss,
        reason = "word counts are tiny; precision loss is negligible"
    )]
    let result = hits as f64 / cand_sig.len() as f64;
    result
}

/// True when `spoken` and `candidate` have the same lowercase alphanumeric
/// tokens in the same order. Stopwords count here, so "It Is Well With My
/// Soul" matches itself.
pub(crate) fn normalized_eq(spoken: &str, candidate: &str) -> bool {
    tokenize(spoken) == tokenize(candidate)
}

// ── Cooldown ─────────────────────────────────────────────────────────────────

const COOLDOWN_GLOBAL_MS: u128 = 2_500;
const COOLDOWN_SONG_MS: u128 = 30_000;

/// Stops song auto-queues from flooding. The verse `DetectionMerger` only
/// handles verses, so songs need their own. Each transcription session has its
/// own, so a lookup that finishes after Stop cannot spend the next session's.
pub struct SongCooldown {
    session: u64,
    last_auto: Option<std::time::Instant>,
    recent: std::collections::VecDeque<(String, i64, std::time::Instant)>,
}

impl SongCooldown {
    pub fn new() -> Self {
        Self {
            session: 0,
            last_auto: None,
            recent: std::collections::VecDeque::new(),
        }
    }

    /// Use this cooldown for `session`. A newer session starts with a clear
    /// cooldown. Returns false for a session older than the current one: that
    /// session has stopped, so its results are never shown and it must not
    /// touch the cooldown.
    pub fn enter_session(&mut self, session: u64) -> bool {
        if session > self.session {
            *self = Self::new();
            self.session = session;
        }
        session == self.session
    }

    /// True when an auto-queue is allowed for this song right now. That needs at
    /// least 2500 ms since the last auto-queue of any song, and no auto-queue of
    /// this `(slug, id)` in the last 30 s.
    ///
    /// This doesn't record anything. Call [`Self::note`] after you emit.
    pub fn allow_auto(&mut self, slug: &str, id: i64) -> bool {
        self.allow_auto_at(std::time::Instant::now(), slug, id)
    }

    /// Version with an injected clock, so tests don't need `thread::sleep`.
    pub(crate) fn allow_auto_at(
        &mut self,
        now: std::time::Instant,
        slug: &str,
        id: i64,
    ) -> bool {
        // Forget per-song entries older than the 30 s window.
        self.recent
            .retain(|(_, _, t)| now.duration_since(*t).as_millis() < COOLDOWN_SONG_MS);

        // Global gate: at least 2500 ms since any song was auto-queued.
        if let Some(last) = self.last_auto {
            if now.duration_since(last).as_millis() < COOLDOWN_GLOBAL_MS {
                return false;
            }
        }

        // Per-song gate: this (slug, id) wasn't auto-queued in the last 30 s.
        !self
            .recent
            .iter()
            .any(|(s, i, _)| s.as_str() == slug && *i == id)
    }

    /// Record an auto-queue that was emitted.
    pub fn note(&mut self, slug: &str, id: i64) {
        let now = std::time::Instant::now();
        self.note_at(now, slug, id);
    }

    /// [`Self::note`] with an injected clock, for tests.
    pub(crate) fn note_at(&mut self, now: std::time::Instant, slug: &str, id: i64) {
        self.last_auto = Some(now);
        self.recent.push_back((slug.to_string(), id, now));
    }
}

impl Default for SongCooldown {
    fn default() -> Self {
        Self::new()
    }
}

/// The hymn spotter for one transcription session. A hymn word heard just
/// before Stop arms a hold for the number that follows, and that hold must not
/// pair with a number heard in the next session. So a newer session starts
/// with a fresh spotter, and a worker from an older one spots nothing.
pub struct SessionSpotter {
    session: u64,
    spotter: hark_detection::SongSpotter,
    /// The installed titles read for a session, with the [`Self::switches`] they were read
    /// under, kept across the reset that starts it.
    titles: Option<(u64, u64, std::sync::Arc<hark_detection::songs::TitleIndex>)>,
    /// How many times a hymnal was turned on or off. Titles read before the last one are
    /// read again, so a running session stops hearing a hymnal turned off.
    switches: u64,
}

impl SessionSpotter {
    pub fn new() -> Self {
        Self {
            session: 0,
            spotter: hark_detection::SongSpotter::new(),
            titles: None,
            switches: 0,
        }
    }

    /// Whether `session` still needs the installed titles read. They are read once a session,
    /// so a hymnal added between services is heard in the next one, and again after a hymnal
    /// is turned on or off.
    pub fn wants_titles(&self, session: u64) -> bool {
        session >= self.session
            && self
                .titles
                .as_ref()
                .is_none_or(|(read, switches, _)| *read != session || *switches != self.switches)
    }

    /// The count to pass to [`Self::set_titles`], taken before the titles are read.
    pub fn switches(&self) -> u64 {
        self.switches
    }

    /// A hymnal was turned on or off, so the titles must be read again. The old ones are
    /// heard until the new ones arrive. A title from an off hymnal still finds nothing,
    /// since the search behind it leaves that hymnal out.
    pub fn forget_titles(&mut self) {
        self.switches += 1;
    }

    /// The installed titles for `session`, read by the caller with no lock held, after
    /// [`Self::switches`] gave `switches`.
    pub fn set_titles(
        &mut self,
        session: u64,
        switches: u64,
        titles: std::sync::Arc<hark_detection::songs::TitleIndex>,
    ) {
        // A read for a session already over finished late, so it must not replace the new
        // one. Nor may a read from before a hymnal was turned on or off.
        if session < self.session || switches != self.switches {
            return;
        }
        if session == self.session {
            self.spotter.set_titles(titles.clone());
        }
        self.titles = Some((session, switches, titles));
    }

    /// Whether `text`, heard in `session`, is one installed title or first line and nothing else.
    pub fn names_song(&self, session: u64, text: &str) -> bool {
        self.titles.as_ref().is_some_and(|(read, switches, titles)| {
            *read == session && *switches == self.switches && titles.names_whole(text)
        })
    }

    /// Spot songs in a fragment heard in `session`.
    pub fn spot(&mut self, session: u64, text: &str) -> Vec<hark_detection::SongQuery> {
        self.spot_at(session, text, std::time::Instant::now())
    }

    /// [`Self::spot`] with an injected clock, for tests.
    pub(crate) fn spot_at(
        &mut self,
        session: u64,
        text: &str,
        now: std::time::Instant,
    ) -> Vec<hark_detection::SongQuery> {
        if session > self.session {
            let titles = self.titles.take();
            let switches = self.switches;
            *self = Self::new();
            self.session = session;
            self.switches = switches;
            if let Some((read, read_under, titles)) = titles.filter(|(read, _, _)| *read == session) {
                self.set_titles(read, read_under, titles);
            }
        }
        if session != self.session {
            return Vec::new();
        }
        self.spotter.spot_at(text, now)
    }

    /// The hymnal named with the numbers the last spot or release gave, if any.
    pub fn named_hymnal(&self) -> Option<hark_detection::HymnalName> {
        self.spotter.named_hymnal()
    }

    /// Whether `session` holds a call. A session that is not the current one holds nothing.
    pub fn is_holding(&self, session: u64) -> bool {
        session == self.session && self.spotter.is_holding()
    }

    /// Release what `session` held when the speaker trailed off and nothing
    /// followed. A session that is not the current one releases nothing, and
    /// never resets the spotter, so a late tick from a stopped session can't
    /// touch the next one.
    pub fn release_held(
        &mut self,
        session: u64,
        now: std::time::Instant,
    ) -> Vec<hark_detection::SongQuery> {
        if session != self.session {
            return Vec::new();
        }
        self.spotter.release_held(now)
    }
}

impl Default for SessionSpotter {
    fn default() -> Self {
        Self::new()
    }
}

// ── Resolver ─────────────────────────────────────────────────────────────────

const HYMNALS_FAILED: &str = "Couldn't list the hymnals, skipping hymns";

/// Where spoken numbers are looked up.
enum NumberBook {
    /// An installed hymnal's slug.
    Installed(String),
    /// A hymnal was named that Hark doesn't have or has turned off, by its name in Manage
    /// hymnals. Its numbers mean nothing here.
    Lacking(String, Lacks),
    /// The hymnals couldn't be listed, so no number can be placed safely.
    Unknown,
}

/// The hymnal numbers belong to: the one named with them if any, else the operator's.
/// A named hymnal never falls back to the operator's, since its number 46 is another hymn.
fn number_book(
    db: &hark_bible::BibleDb,
    number_hymnal: &str,
    named: Option<&hark_detection::HymnalName>,
    unread: &mut bool,
) -> NumberBook {
    let Some(named) = named else {
        return NumberBook::Installed(number_hymnal.to_string());
    };
    let Some(installed) = read(db.list_hymnals(), HYMNALS_FAILED, unread) else {
        return NumberBook::Unknown;
    };
    match book_on(db, named, number_hymnal, &installed) {
        Ok(slug) => NumberBook::Installed(slug),
        Err((hymnal, lacks)) => NumberBook::Lacking(hymnal, lacks),
    }
}

/// [`hark_detection::book_for`] among the hymnals that are on. `Err` names the hymnal
/// that is missing, or the one that is installed but off.
fn book_on(
    db: &hark_bible::BibleDb,
    named: &hark_detection::HymnalName,
    number_hymnal: &str,
    installed: &[hark_bible::HymnalInfo],
) -> Result<String, (String, Lacks)> {
    let on: Vec<hark_bible::HymnalInfo> =
        installed.iter().filter(|h| !db.hymnal_is_off(&h.slug)).cloned().collect();
    let hymnal = match hark_detection::book_for(named, number_hymnal, &on) {
        hark_detection::NamedBook::Installed(slug) => return Ok(slug),
        hark_detection::NamedBook::Missing(hymnal) => hymnal,
    };
    if on.len() == installed.len() {
        return Err((hymnal.name.into_owned(), Lacks::Hymnal));
    }
    // Asked again with every hymnal, the name may be one that is only turned off.
    match hark_detection::book_for(named, number_hymnal, installed) {
        hark_detection::NamedBook::Installed(slug) => Err((hymnal_name(installed, slug), Lacks::Off)),
        hark_detection::NamedBook::Missing(_) => Err((hymnal.name.into_owned(), Lacks::Hymnal)),
    }
}

/// The hymnal plain numbers go to: the operator's if it is on, else the first one still on
/// in its family (numbers match across a family), else the first one still on in the order
/// Manage hymnals lists them. `None` when every hymnal is off, or they can't be listed.
fn number_hymnal_on(db: &hark_bible::BibleDb, preferred: &str, unread: &mut bool) -> Option<String> {
    if !db.hymnal_is_off(preferred) {
        return Some(preferred.to_string());
    }
    let installed = read(db.list_hymnals(), HYMNALS_FAILED, unread)?;
    let family = installed.iter().find(|h| h.slug == preferred).and_then(|h| h.family.clone());
    let on: Vec<_> = installed.into_iter().filter(|h| !db.hymnal_is_off(&h.slug)).collect();
    let sibling = family.and_then(|f| on.iter().find(|h| h.family.as_deref() == Some(f.as_str())));
    sibling.or(on.first()).map(|h| h.slug.clone())
}

/// The song a code like "N31" names: the one in the Twi hymnal of the operator's family
/// first, then any hymnal that has it. `Err` says why it can't be shown, or `None` when the
/// songs couldn't be read.
fn code_song(
    db: &hark_bible::BibleDb,
    number_hymnal: &str,
    code: &str,
    unread: &mut bool,
) -> Result<hark_bible::SongSummary, Option<HymnalMissing>> {
    let mut hits = read(db.songs_by_code(code), "Code search failed, skipping codes", unread).ok_or(None)?;
    let installed = read(db.list_hymnals(), HYMNALS_FAILED, unread);
    if hits.is_empty() {
        let installed = installed.ok_or(None)?;
        // The hymnal that has the code may only be turned off, whatever its name or pack.
        if let Some(slug) = read(db.off_hymnal_with_code(code), "Code search failed, skipping codes", unread).ok_or(None)? {
            return Err(Some(HymnalMissing::coded(&hymnal_name(&installed, slug), code, Lacks::Off)));
        }
        let (hymnal, lacks) = match book_on(db, hark_detection::code_hymnal(), number_hymnal, &installed) {
            Ok(slug) => (hymnal_name(&installed, slug), Lacks::Song),
            Err(lacking) => lacking,
        };
        return Err(Some(HymnalMissing::coded(&hymnal, code, lacks)));
    }
    // The codes may sit in a hymnal of their own that came in the same pack.
    let own = hark_detection::family_twi(number_hymnal, installed.as_deref().unwrap_or_default())
        .map(|h| h.slug.as_str());
    let at = hits
        .iter()
        .position(|song| own.is_some_and(|own| hark_detection::same_pack(&song.hymnal_slug, own)))
        .unwrap_or(0);
    Ok(hits.swap_remove(at))
}

/// The hymn numbered `number` in the hymnal `slug`. `Err` as in [`code_song`].
fn numbered_song(
    db: &hark_bible::BibleDb,
    slug: &str,
    number: i32,
    unread: &mut bool,
) -> Result<hark_bible::SongSummary, Option<HymnalMissing>> {
    let found = read(db.get_song_by_number(slug, i64::from(number)), "Hymn lookup failed", unread).ok_or(None)?;
    found.ok_or_else(|| {
        let installed = read(db.list_hymnals(), HYMNALS_FAILED, unread)?;
        let Some(hymnal) = installed.iter().find(|h| h.slug == slug) else {
            // The chosen hymnal is gone from the database, so no number can be read.
            *unread = true;
            return None;
        };
        Some(HymnalMissing::numbered(&hymnal.name, number, Lacks::Song))
    })
}

/// The name Manage hymnals gives the hymnal `slug`.
fn hymnal_name(installed: &[hark_bible::HymnalInfo], slug: String) -> String {
    installed.iter().find(|h| h.slug == slug).map_or(slug, |h| h.name.clone())
}

/// Whether two hymnals' songs are one song: one first line starts the other, as in
/// "Praise to the Lord, the Almighty," and "Praise to the Lord, the Almighty, the King of
/// creation!". Three words at least, so a short shared opening proves nothing.
pub(crate) fn same_song(a: &str, b: &str) -> bool {
    let (a, b) = (tokenize(a), tokenize(b));
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    short.len() >= 3 && long.starts_with(&short)
}

/// Title hits for `text`: songs whose title holds it as a phrase first, then the
/// full-text hits, then the operator's hymnal's songs whose words hold it as a phrase,
/// each song once. The phrase searches keep an exact title, or the operator's copy of a
/// song another hymnal titles with its first line ("Come, We That Love the Lord" for
/// "Marching to Zion"), from being ranked out by songs that share its common words.
fn title_hits(
    db: &hark_bible::BibleDb,
    text: &str,
    number_hymnal: &str,
) -> Result<hark_bible::songs::SongsWithPreviews, hark_bible::BibleError> {
    let (mut hits, mut previews) = db.search_song_titles_with_previews(text, 5)?;
    for (more, more_previews) in [
        db.search_songs_with_previews(text, None, 5)?,
        db.search_song_words_with_previews(text, Some(number_hymnal), 3)?,
    ] {
        let fresh: Vec<_> = more
            .into_iter()
            .filter(|song| !hits.iter().any(|h| h.hymnal_slug == song.hymnal_slug && h.id == song.id))
            .collect();
        hits.extend(fresh);
        if let (Ok(previews), Ok(more)) = (&mut previews, more_previews) {
            previews.extend(more);
        }
    }
    Ok((hits, previews))
}

/// The song a title call most likely names and how sure that is, or None when nothing fits.
fn title_song(
    db: &hark_bible::BibleDb,
    cand: &hark_detection::TitleCandidate,
    number_hymnal: &str,
    unread: &mut bool,
) -> Option<(hark_bible::SongSummary, f64)> {
    let text = &cand.text;
    let cued = cand.cued;

    // Title phrase hits, then up to 5 full-text hits, across all hymnals.
    let found = title_hits(db, text, number_hymnal);
    let (hits, previews) = read(found, "Title search failed, skipping titles", unread)?;
    if hits.is_empty() {
        return None;
    }

    // The first lines come from the same read snapshot as the hits. Without
    // them a hit still scores on its title.
    let previews = previews.unwrap_or_else(|e| {
        log_failure(&PREVIEWS_WARNED, "First lines failed, matching on titles", &e);
        Vec::new()
    });
    // Key by (hymnal_slug, song_id). Ids collide between the bundled and user
    // DBs, so a map keyed by id alone could score one hymnal's song against
    // another hymnal's first line.
    let first_line_map: std::collections::HashMap<(&str, i64), &str> = previews
        .iter()
        .map(|p| ((p.key.0.as_str(), p.key.1), p.first_line.as_str()))
        .collect();

    // Score each hit and keep the best. An exact match always beats a
    // partial one, then the higher confidence. Then the operator's hymnal
    // when both are one song, as their first lines show; otherwise a song
    // whose title it is over one whose first line it is, then the
    // operator's hymnal, then the earlier hit.
    let mut best: Option<(&hark_bible::SongSummary, bool, f64, &str)> = None;
    for song in &hits {
        let first = first_line_map
            .get(&(song.hymnal_slug.as_str(), song.id))
            .copied()
            .unwrap_or("");
        let title = hark_detection::songs::plain_title(&song.title);
        let ov_title = title_overlap(text, title);
        let ov_first = title_overlap(text, first);
        let overlap = ov_title.max(ov_first);
        let exact = normalized_eq(text, title)
            || (!first.is_empty() && normalized_eq(text, first));
        // A fragment that was only a title, with no cue, counts only word for word.
        if cand.whole && !exact {
            continue;
        }
        let Some(conf) = title_confidence(overlap, exact, cued) else {
            continue;
        };
        let better = best.is_none_or(|(held, held_exact, held_conf, held_first)| {
            let named = |s: &hark_bible::SongSummary| {
                normalized_eq(text, hark_detection::songs::plain_title(&s.title))
            };
            let (mine, theirs) = (song.hymnal_slug == number_hymnal, held.hymnal_slug == number_hymnal);
            if (exact, conf) != (held_exact, held_conf) {
                return (exact, conf) > (held_exact, held_conf);
            }
            if mine != theirs && same_song(first, held_first) {
                return mine;
            }
            (named(song), mine) > (named(held), theirs)
        });
        if better {
            best = Some((song, exact, conf, first));
        }
    }

    let (song, _, confidence, _) = best?;
    Some((song.clone(), confidence))
}

/// A song a query found, queued when sure enough and not queued lately.
fn suggestion(
    song: hark_bible::SongSummary,
    confidence: f64,
    source: &str,
    snippet: &str,
    cooldown: &mut SongCooldown,
) -> SongDetectionResult {
    let auto_queued = confidence >= AUTO_QUEUE_THRESHOLD && cooldown.allow_auto(&song.hymnal_slug, song.id);
    if auto_queued {
        cooldown.note(&song.hymnal_slug, song.id);
    }
    SongDetectionResult {
        hymnal_slug: song.hymnal_slug,
        song_id: song.id,
        number: song.number,
        title: song.title,
        collection: song.collection,
        confidence,
        source: source.to_string(),
        auto_queued,
        transcript_snippet: snippet.to_string(),
    }
}

/// Resolve spotted queries against the hymnal DB. Every match comes back as a
/// suggestion, and `auto_queued` follows the confidence bands and cooldown.
///
/// `named` is the hymnal said with the numbers. When it isn't installed the numbers
/// resolve to nothing and come back as [`HymnalMissing`] for the operator to hear about. So
/// does a call for a hymn its hymnal doesn't have. An unsure one says nothing.
///
/// A number and the title said beside it are one hymn, checked by [`both_said`].
pub fn resolve_queries(
    db: &hark_bible::BibleDb,
    number_hymnal: &str,
    named: Option<&hark_detection::HymnalName>,
    queries: &[hark_detection::SongQuery],
    cooldown: &mut SongCooldown,
) -> Resolved {
    let mut unread = false;
    // With every hymnal off, song detection finds nothing and says nothing.
    let Some(number_hymnal) = number_hymnal_on(db, number_hymnal, &mut unread) else {
        return Resolved { unread, ..Resolved::default() };
    };
    let number_hymnal = number_hymnal.as_str();
    let mut raw: Vec<SongDetectionResult> = Vec::new();
    let mut missing = None;
    let mut book = None;
    let both = both_said::both_said(db, number_hymnal, named, queries, &mut unread);

    for query in queries {
        match query {
            hark_detection::SongQuery::HymnNumber { number, snippet }
            | hark_detection::SongQuery::HymnCard { number, snippet } => {
                // A card is a number that may not be whole yet, so it never queues.
                let card = matches!(query, hark_detection::SongQuery::HymnCard { .. });
                let confidence = if card { 0.75 } else { number_confidence() };
                if let Some(BothSaid::Other { song, at_most }) = &both {
                    let confidence = confidence.min(*at_most);
                    raw.push(suggestion(song.clone(), confidence, "hymn-number", snippet, cooldown));
                    continue;
                }
                let found = match book.get_or_insert_with(|| number_book(db, number_hymnal, named, &mut unread)) {
                    NumberBook::Installed(slug) => numbered_song(db, slug, *number, &mut unread),
                    NumberBook::Lacking(hymnal, lacks) => {
                        if !card {
                            missing = Some(HymnalMissing::numbered(hymnal, *number, *lacks));
                        }
                        continue;
                    }
                    NumberBook::Unknown => continue,
                };
                match found {
                    Ok(song) => {
                        let confidence =
                            if matches!(both, Some(BothSaid::Neither)) { DISAGREES_NUMBER } else { confidence };
                        raw.push(suggestion(song, confidence, "hymn-number", snippet, cooldown));
                    }
                    Err(lacking) if !card => missing = lacking.or(missing),
                    Err(_) => {}
                }
            }
            hark_detection::SongQuery::HymnCode { code, snippet, sure } => {
                match code_song(db, number_hymnal, code, &mut unread) {
                    Ok(song) => {
                        let confidence = if *sure { number_confidence() } else { 0.75 };
                        raw.push(suggestion(song, confidence, "hymn-code", snippet, cooldown));
                    }
                    // Only a code said as a call is worth telling the operator about.
                    Err(lacking) if *sure => missing = lacking.or(missing),
                    Err(_) => {}
                }
            }
            hark_detection::SongQuery::Title(cand) => {
                let beside = both.as_ref().filter(|_| cand.whole);
                if let Some((song, mut confidence)) = title_song(db, cand, number_hymnal, &mut unread) {
                    match beside {
                        Some(BothSaid::Other { .. }) => continue,
                        Some(BothSaid::Number(own)) if *own != song => continue,
                        Some(BothSaid::Neither) => confidence = confidence.min(DISAGREES_TITLE),
                        _ => {}
                    }
                    let (confidence, source) =
                        if cand.listed { (SIMILAR, "similar") } else { (confidence, "title") };
                    raw.push(suggestion(song, confidence, source, &cand.snippet, cooldown));
                }
            }
        }
    }

    // Dedup by (slug, id), keeping the higher confidence.
    let mut seen: std::collections::HashMap<(String, i64), usize> = std::collections::HashMap::new();
    let mut deduped: Vec<SongDetectionResult> = Vec::new();
    for result in raw {
        let key = (result.hymnal_slug.clone(), result.song_id);
        if let Some(&idx) = seen.get(&key) {
            if result.confidence > deduped[idx].confidence {
                deduped[idx] = result;
            }
        } else {
            seen.insert(key, deduped.len());
            deduped.push(result);
        }
    }
    Resolved { results: deduped, missing, unread }
}

// ── Tauri commands ───────────────────────────────────────────────────────────

/// Set the hymnal that spoken hymn numbers resolve against.
#[expect(clippy::unnecessary_wraps, reason = "Tauri command IPC contract returns Result")]
#[tauri::command]
pub fn set_number_hymnal(
    state: tauri::State<'_, std::sync::Mutex<crate::state::AppState>>,
    slug: String,
) -> Result<(), String> {
    let mut app_state = crate::state::lock_or_recover(&state);
    app_state.number_hymnal = slug;
    Ok(())
}

/// Turn these hymnals off and every other one on. Song lists, searches and detection leave
/// them out from now on, a running transcription included.
#[expect(clippy::unnecessary_wraps, reason = "Tauri command IPC contract returns Result")]
#[tauri::command]
pub fn set_hymnals_off(
    state: tauri::State<'_, std::sync::Mutex<crate::state::AppState>>,
    spotter: tauri::State<'_, std::sync::Mutex<SessionSpotter>>,
    slugs: Vec<String>,
) -> Result<(), String> {
    let mut app_state = crate::state::lock_or_recover(&state);
    // Under the state lock, so a database opening now gets the same set.
    if let Some(db) = &app_state.bible_db {
        db.set_hymnals_off(&slugs);
    }
    app_state.hymnals_off = slugs;
    drop(app_state);
    crate::state::lock_or_recover(&spotter).forget_titles();
    Ok(())
}

// ── Tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests;
