#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
//! Song detection resolver. Turns [`hark_detection::SongQuery`] values into
//! [`SongDetectionResult`] emissions.
//!
//! Confidence bands and the cooldown that stops auto-queue floods live only
//! here. The spotter (`hark_detection`) and the DB layer (`hark_bible`) stay
//! out of policy.

// ── Confidence constants ─────────────────────────────────────────────────────

/// Auto-queue threshold, the same one the verse path uses.
const AUTO_QUEUE_THRESHOLD: f64 = 0.80;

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
    /// `"hymn-number"`, `"hymn-code"` or `"title"`.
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
                .map_or(true, |(read, switches, _)| *read != session || *switches != self.switches)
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

/// A song found by its number or code, queued when sure enough and not queued lately.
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

    for query in queries {
        match query {
            hark_detection::SongQuery::HymnNumber { number, snippet }
            | hark_detection::SongQuery::HymnCard { number, snippet } => {
                // A card is a number that may not be whole yet, so it never queues.
                let card = matches!(query, hark_detection::SongQuery::HymnCard { .. });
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
                        let confidence = if card { 0.75 } else { number_confidence() };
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
                let text = &cand.text;
                let cued = cand.cued;

                // Title phrase hits, then up to 5 full-text hits, across all hymnals.
                let found = title_hits(db, text, number_hymnal);
                let Some((hits, previews)) = read(found, "Title search failed, skipping titles", &mut unread) else {
                    continue;
                };
                if hits.is_empty() {
                    continue;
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
                    let better = best.map_or(true, |(held, held_exact, held_conf, held_first)| {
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

                let Some((song, _, confidence, _)) = best else {
                    continue;
                };

                let auto_queued = confidence >= AUTO_QUEUE_THRESHOLD
                    && cooldown.allow_auto(&song.hymnal_slug, song.id);
                if auto_queued {
                    cooldown.note(&song.hymnal_slug, song.id);
                }
                raw.push(SongDetectionResult {
                    hymnal_slug: song.hymnal_slug.clone(),
                    song_id: song.id,
                    number: song.number,
                    title: song.title.clone(),
                    collection: song.collection.clone(),
                    confidence,
                    source: "title".to_string(),
                    auto_queued,
                    transcript_snippet: cand.snippet.clone(),
                });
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
mod tests {
    use super::*;

    // ── title_overlap ─────────────────────────────────────────────────────────

    #[test]
    fn overlap_perfect_match_is_one() {
        // Spoken "amazing grace", candidate "Amazing Grace". Neither word is a
        // stopword and both are in the spoken set, so 2/2 = 1.0.
        let ov = title_overlap("amazing grace", "Amazing Grace");
        assert!(
            (ov - 1.0).abs() < f64::EPSILON,
            "expected 1.0, got {ov}"
        );
    }

    #[test]
    fn overlap_partial_match_is_half() {
        // Spoken "grace", candidate "Amazing Grace". The candidate has 2
        // significant words and only "grace" was spoken, so 1/2 = 0.5.
        let ov = title_overlap("grace", "Amazing Grace");
        assert!(
            (ov - 0.5).abs() < f64::EPSILON,
            "expected 0.5, got {ov}"
        );
    }

    #[test]
    fn overlap_high_for_partial_spoken() {
        // Spoken "sing how great thou art with me", candidate "How Great Thou
        // Art". None of "how", "great", "thou", "art" is a stopword, and all four
        // were spoken, so 4/4 = 1.0, above 0.75.
        let ov = title_overlap("sing how great thou art with me", "How Great Thou Art");
        assert!(ov >= 0.75, "expected ≥ 0.75, got {ov}");
    }

    #[test]
    fn overlap_empty_candidate_after_stopword_filter_is_zero() {
        // Candidate "it is" is all stopwords, so no significant words and 0.0.
        let ov = title_overlap("it is well", "it is");
        assert!((ov - 0.0).abs() < f64::EPSILON, "expected 0.0, got {ov}");
    }

    #[test]
    fn overlap_zero_for_empty_candidate() {
        let ov = title_overlap("something", "");
        assert!((ov - 0.0).abs() < f64::EPSILON);
    }

    // ── normalized_eq ─────────────────────────────────────────────────────────

    #[test]
    fn normalized_eq_same_words_different_case_and_punct() {
        assert!(
            normalized_eq("it is well with my soul", "It Is Well With My Soul"),
            "case-insensitive full match must be true"
        );
    }

    #[test]
    fn normalized_eq_ignores_an_apostrophe_that_opens_a_word() {
        assert!(normalized_eq("'Tis so sweet to trust in Jesus", "Tis So Sweet to Trust in Jesus"));
        assert!(!normalized_eq("Tis so sweet", "It's so sweet"));
    }

    #[test]
    fn normalized_eq_takes_a_curly_apostrophe_as_a_straight_one() {
        assert!(normalized_eq("O there'll be joy", "O there’ll be joy,"));
        assert!(normalized_eq("’Tis so sweet", "'Tis So Sweet"));
    }

    #[test]
    fn normalized_eq_partial_is_false() {
        assert!(
            !normalized_eq("it is well", "It Is Well With My Soul"),
            "partial span must be false"
        );
    }

    #[test]
    fn normalized_eq_punctuation_stripped() {
        // Punctuation between words is stripped. Apostrophes stay.
        assert!(normalized_eq("amazing, grace!", "Amazing Grace"));
        assert!(normalized_eq("it's", "it's"));
    }

    // ── title_confidence ─────────────────────────────────────────────────────

    #[test]
    fn confidence_exact_and_cued_is_0_92() {
        let c = title_confidence(1.0, true, true);
        assert_eq!(c, Some(0.92));
    }

    #[test]
    fn confidence_exact_not_cued_is_0_70() {
        let c = title_confidence(1.0, true, false);
        assert_eq!(c, Some(0.70));
    }

    #[test]
    fn confidence_high_overlap_cued_is_0_72() {
        let c = title_confidence(0.75, false, true);
        assert_eq!(c, Some(0.72));
    }

    #[test]
    fn confidence_at_0_6_is_0_60() {
        let c = title_confidence(0.6, false, false);
        assert_eq!(c, Some(0.60));
    }

    #[test]
    fn confidence_below_0_6_is_none() {
        let c = title_confidence(0.59, false, false);
        assert!(c.is_none(), "overlap 0.59 must not produce a suggestion");
    }

    #[test]
    fn confidence_zero_overlap_is_none() {
        let c = title_confidence(0.0, false, false);
        assert!(c.is_none());
    }

    // ── number_confidence ────────────────────────────────────────────────────

    #[test]
    fn number_confidence_is_above_auto_queue_threshold() {
        assert!(
            number_confidence() >= AUTO_QUEUE_THRESHOLD,
            "number_confidence ({}) must be ≥ AUTO_QUEUE_THRESHOLD ({})",
            number_confidence(),
            AUTO_QUEUE_THRESHOLD
        );
    }

    #[test]
    fn number_confidence_value_is_0_95() {
        assert!((number_confidence() - 0.95).abs() < f64::EPSILON);
    }

    // ── SongCooldown ─────────────────────────────────────────────────────────

    /// A fake clock that starts at an arbitrary instant and moves by set offsets.
    struct FakeClock {
        base: std::time::Instant,
    }

    impl FakeClock {
        fn new() -> Self {
            Self {
                base: std::time::Instant::now(),
            }
        }

        /// The instant `ms` milliseconds after the base.
        fn at(&self, ms: u64) -> std::time::Instant {
            self.base + std::time::Duration::from_millis(ms)
        }
    }

    #[test]
    fn cooldown_first_auto_is_allowed() {
        let mut cd = SongCooldown::new();
        let clock = FakeClock::new();
        assert!(
            cd.allow_auto_at(clock.at(0), "sda", 1),
            "first auto-queue must be allowed"
        );
    }

    #[test]
    fn cooldown_same_song_immediately_after_note_is_denied() {
        let mut cd = SongCooldown::new();
        let clock = FakeClock::new();
        cd.note_at(clock.at(0), "sda", 1);
        // 1 ms later, same song. Blocked by both the 30 s and 2500 ms windows.
        assert!(
            !cd.allow_auto_at(clock.at(1), "sda", 1),
            "same song within 30 s must be denied"
        );
    }

    #[test]
    fn cooldown_different_song_within_global_window_is_denied() {
        let mut cd = SongCooldown::new();
        let clock = FakeClock::new();
        cd.note_at(clock.at(0), "sda", 1);
        // 500 ms later, different song. The global 2500 ms hasn't passed.
        assert!(
            !cd.allow_auto_at(clock.at(500), "sda", 2),
            "any song within global 2500 ms window must be denied"
        );
    }

    #[test]
    fn cooldown_different_song_after_global_window_is_allowed() {
        let mut cd = SongCooldown::new();
        let clock = FakeClock::new();
        cd.note_at(clock.at(0), "sda", 1);
        // 2600 ms later, different song. Past the global 2500 ms gate.
        assert!(
            cd.allow_auto_at(clock.at(2_600), "sda", 2),
            "different song after global window must be allowed"
        );
    }

    #[test]
    fn cooldown_same_song_outside_30s_window_is_allowed() {
        let mut cd = SongCooldown::new();
        let clock = FakeClock::new();
        cd.note_at(clock.at(0), "sda", 1);
        // 31 s later. Both the global and per-song windows have expired.
        assert!(
            cd.allow_auto_at(clock.at(31_000), "sda", 1),
            "same song after 30 s must be allowed again"
        );
    }

    #[test]
    fn cooldown_same_song_within_30s_after_global_clears_is_denied() {
        let mut cd = SongCooldown::new();
        let clock = FakeClock::new();
        cd.note_at(clock.at(0), "sda", 1);
        // 3 s later. Past the global gate, but the same song is inside 30 s.
        assert!(
            !cd.allow_auto_at(clock.at(3_000), "sda", 1),
            "same song within 30 s must still be denied even after global window clears"
        );
    }

    #[test]
    fn cooldown_prunes_expired_song_entries() {
        let mut cd = SongCooldown::new();
        let clock = FakeClock::new();
        cd.note_at(clock.at(0), "sda", 1);
        // 31 s later. The entry is pruned, so allow_auto_at returns true.
        let allowed = cd.allow_auto_at(clock.at(31_000), "sda", 1);
        assert!(allowed, "expired entry must be pruned and song re-allowed");
        // No new note since, so pruning leaves the deque empty.
        assert!(
            cd.recent.is_empty(),
            "pruned entries must be removed from the deque"
        );
    }

    // ── SessionSpotter ───────────────────────────────────────────────────────

    fn hymn_numbers(queries: &[hark_detection::SongQuery]) -> Vec<i32> {
        queries
            .iter()
            .filter_map(|q| match q {
                hark_detection::SongQuery::HymnNumber { number, .. }
                | hark_detection::SongQuery::HymnCard { number, .. } => Some(*number),
                hark_detection::SongQuery::HymnCode { .. } | hark_detection::SongQuery::Title(_) => None,
            })
            .collect()
    }

    #[test]
    fn a_new_session_does_not_finish_a_hymn_phrase_from_the_last_one() {
        let mut spotter = SessionSpotter::new();
        let clock = FakeClock::new();
        assert!(hymn_numbers(&spotter.spot_at(1, "our opening hymn is", clock.at(0))).is_empty());
        // Stop, start again, and "86" comes 5 s later in the new session.
        assert!(hymn_numbers(&spotter.spot_at(2, "86", clock.at(5_000))).is_empty());
    }

    #[test]
    fn a_session_finishes_its_own_hymn_phrase() {
        let mut spotter = SessionSpotter::new();
        let clock = FakeClock::new();
        assert!(hymn_numbers(&spotter.spot_at(1, "our opening hymn is", clock.at(0))).is_empty());
        assert_eq!(hymn_numbers(&spotter.spot_at(1, "86", clock.at(5_000))), vec![86]);
    }

    #[test]
    fn an_older_session_neither_spots_nor_clears_the_current_hold() {
        let mut spotter = SessionSpotter::new();
        let clock = FakeClock::new();
        spotter.spot_at(2, "our opening hymn is", clock.at(0));
        assert!(spotter.spot_at(1, "hymn 12", clock.at(100)).is_empty());
        assert_eq!(hymn_numbers(&spotter.spot_at(2, "86", clock.at(200))), vec![86]);
    }

    fn is_auto(queries: &[hark_detection::SongQuery], wanted: i32) -> bool {
        queries.iter().any(|q| {
            matches!(q, hark_detection::SongQuery::HymnNumber { number, .. } if *number == wanted)
        })
    }

    #[test]
    fn a_hymn_held_for_a_trailing_speaker_is_released_after_the_window() {
        let mut spotter = SessionSpotter::new();
        let clock = FakeClock::new();
        let first = spotter.spot_at(1, "Hymn 450, church", clock.at(0));
        assert!(!is_auto(&first, 450));
        assert!(spotter.release_held(1, clock.at(5_000)).is_empty());
        let late = spotter.release_held(1, clock.at(11_000));
        assert!(is_auto(&late, 450));
        // It goes out once.
        assert!(spotter.release_held(1, clock.at(12_000)).is_empty());
    }

    #[test]
    fn a_stopped_session_releases_nothing_into_the_next() {
        let mut spotter = SessionSpotter::new();
        let clock = FakeClock::new();
        spotter.spot_at(1, "Hymn 450, church", clock.at(0));
        // Session 2 starts with a fresh spotter, so session 1's hold is gone.
        spotter.spot_at(2, "welcome everyone", clock.at(2_000));
        assert!(spotter.release_held(1, clock.at(11_000)).is_empty());
        assert!(spotter.release_held(2, clock.at(12_000)).is_empty());
    }

    #[test]
    fn an_older_session_cannot_release_the_current_hold() {
        let mut spotter = SessionSpotter::new();
        let clock = FakeClock::new();
        spotter.spot_at(2, "Hymn 450, church", clock.at(0));
        assert!(spotter.release_held(1, clock.at(11_000)).is_empty());
        assert!(is_auto(&spotter.release_held(2, clock.at(11_500)), 450));
    }

    #[test]
    fn a_hymn_held_by_an_open_correction_is_not_released_by_time() {
        let mut spotter = SessionSpotter::new();
        let clock = FakeClock::new();
        spotter.spot_at(1, "Hymn 45, sorry, hymn", clock.at(0));
        assert!(spotter.release_held(1, clock.at(11_000)).is_empty());
    }

    // ── DB integration tests ─────────────────────────────────────────────────

    #[cfg(test)]
    mod db_integration {
        use super::*;
        use hark_bible::BibleDb;

        fn make_db() -> (BibleDb, hark_bible::testing::TempDb, hark_bible::testing::TempDb) {
            hark_bible::testing::fixture()
        }

        #[test]
        fn number_hit_resolves_with_high_confidence_and_auto_queued() {
            let (db, _b, _u) = make_db();
            let queries = vec![hark_detection::SongQuery::HymnNumber {
                number: 1,
                snippet: "hymn 1".to_string(),
            }];
            let mut cd = SongCooldown::new();
            let results = resolve_queries(&db, "sda", None, &queries, &mut cd).results;
            assert_eq!(results.len(), 1, "one result expected");
            let r = &results[0];
            assert!((r.confidence - 0.95).abs() < f64::EPSILON);
            assert!(r.auto_queued, "confidence 0.95 must set auto_queued");
            assert_eq!(r.source, "hymn-number");
        }

        #[test]
        fn a_hymn_card_shows_but_never_auto_queues() {
            let (db, _b, _u) = make_db();
            let card = hark_detection::SongQuery::HymnCard { number: 1, snippet: "hymn 1".into() };
            let mut cd = SongCooldown::new();
            let results = resolve_queries(&db, "sda", None, &[card], &mut cd).results;
            assert!((results[0].confidence - 0.75).abs() < f64::EPSILON);
            assert!(!results[0].auto_queued);
        }

        /// A hymn lookup from a stopped session finishes after the next one
        /// starts. Its auto-queue must not hold the hymn back in the new session.
        #[test]
        fn a_stopped_session_does_not_spend_the_next_sessions_cooldown() {
            let (db, _b, _u) = make_db();
            let queries = vec![hark_detection::SongQuery::HymnNumber {
                number: 1,
                snippet: "hymn 1".to_string(),
            }];
            let mut cd = SongCooldown::new();
            assert!(cd.enter_session(5));
            assert!(resolve_queries(&db, "sda", None, &queries, &mut cd).results[0].auto_queued);

            assert!(cd.enter_session(6));
            let next = resolve_queries(&db, "sda", None, &queries, &mut cd).results;
            assert!(next[0].auto_queued, "the new session queues the hymn");

            // A late lookup from session 5 is turned away and leaves session 6 alone.
            assert!(!cd.enter_session(5));
            assert!(cd.enter_session(6));
            assert!(!resolve_queries(&db, "sda", None, &queries, &mut cd).results[0].auto_queued);
        }

        fn song(number: i64, title: &str, words: &str) -> hark_bible::NewSong {
            hark_bible::NewSong {
                number: Some(number),
                title: title.to_string(),
                sections: vec![hark_bible::NewSongSection {
                    label: "Verse 1".to_string(),
                    kind: "verse".to_string(),
                    text: words.to_string(),
                }],
            }
        }

        fn install(db: &BibleDb, slug: &str, name: &str, songs: &[hark_bible::NewSong]) {
            let meta = hark_bible::NewHymnal {
                name: name.to_string(),
                language: "en".to_string(),
                family: None,
                license: String::new(),
            };
            db.create_user_hymnal(slug, meta, songs).unwrap();
        }

        fn number(n: i32) -> Vec<hark_detection::SongQuery> {
            vec![hark_detection::SongQuery::HymnNumber { number: n, snippet: format!("hymn {n}") }]
        }

        fn named(key: &str) -> Option<&'static hark_detection::HymnalName> {
            hark_detection::HYMNAL_NAMES.iter().find(|h| h.key == key)
        }

        fn install_twi(db: &BibleDb, slug: &str, name: &str, family: &str, songs: &[hark_bible::NewSong]) {
            let meta = hark_bible::NewHymnal {
                name: name.to_string(),
                language: "tw".to_string(),
                family: Some(family.to_string()),
                license: String::new(),
            };
            db.create_user_hymnal(slug, meta, songs).unwrap();
        }

        fn coded(title: &str) -> hark_bible::NewSong {
            hark_bible::NewSong { number: None, title: title.to_string(), sections: Vec::new() }
        }

        fn code(code: &str, sure: bool) -> Vec<hark_detection::SongQuery> {
            vec![hark_detection::SongQuery::HymnCode {
                code: code.to_string(),
                snippet: format!("sing {code}"),
                sure,
            }]
        }

        #[test]
        fn a_code_resolves_in_the_twi_hymnal_of_the_operators_family_first() {
            let (db, _b, _u) = make_db();
            install_twi(&db, "pcg-twi", "Presbyterian Hymnal (Twi)", "pcg", &[coded("N31 \u{b7} Other")]);
            install_twi(
                &db,
                "sda-twi",
                "SDA Hymnal (Twi)",
                "sda",
                &[coded("N3 \u{b7} Three"), coded("N31 \u{b7} Thirty One")],
            );
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", None, &code("N31", true), &mut cd);
            assert_eq!(missing, None);
            let found: Vec<_> = results
                .iter()
                .map(|r| (r.hymnal_slug.as_str(), r.title.as_str(), r.number, r.source.as_str(), r.auto_queued))
                .collect();
            assert_eq!(found, [("sda-twi", "N31 \u{b7} Thirty One", None, "hymn-code", true)]);
            // A code said almost alone is a card.
            let results = resolve_queries(&db, "sda", None, &code("N3", false), &mut cd).results;
            assert_eq!(results.len(), 1);
            assert_eq!(results[0].title, "N3 \u{b7} Three");
            assert!((results[0].confidence - 0.75).abs() < f64::EPSILON);
            assert!(!results[0].auto_queued);
            drop(db);
        }

        #[test]
        fn a_code_resolves_in_the_supplement_that_came_with_the_familys_twi_hymnal() {
            let (db, _b, _u) = make_db();
            install_twi(&db, "pcg-twi", "Presbyterian Hymnal (Twi)", "pcg", &[coded("N31 \u{b7} Other")]);
            install_twi(&db, "sda-twi", "SDA Hymnal (Twi)", "sda", &[song(41, "Sda Twi", "sda twi")]);
            let meta = hark_bible::NewHymnal {
                name: "Nkekaho (SDA Twi)".to_string(),
                language: "tw".to_string(),
                family: None,
                license: String::new(),
            };
            db.create_user_hymnal("sda-twi-nkekaho", meta, &[coded("N31 \u{b7} Thirty One")]).unwrap();
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", None, &code("N31", true), &mut cd);
            assert_eq!(missing, None);
            let found: Vec<_> = results.iter().map(|r| (r.hymnal_slug.as_str(), r.title.as_str())).collect();
            assert_eq!(found, [("sda-twi-nkekaho", "N31 \u{b7} Thirty One")]);
            drop(db);
        }

        #[test]
        fn a_code_hark_lacks_is_reported_only_when_said_as_a_call_and_its_hymnal_is_missing() {
            let (db, _b, _u) = make_db();
            let mut cd = SongCooldown::new();
            let lacking = Some(HymnalMissing::coded("SDA Hymnal (Twi)", "N31", Lacks::Hymnal));
            let mut said = |sure| {
                let Resolved { results, missing, .. } = resolve_queries(&db, "sda", None, &code("N31", sure), &mut cd);
                assert!(results.is_empty());
                missing
            };
            assert_eq!(said(true), lacking);
            assert_eq!(said(false), None);
            // The hymnal is there and its copy has no N31.
            install_twi(&db, "sda-twi", "SDA Hymnal (Twi)", "sda", &[coded("N3 \u{b7} Three")]);
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", None, &code("N31", true), &mut cd);
            assert!(results.is_empty());
            assert_eq!(missing, Some(HymnalMissing::coded("SDA Hymnal (Twi)", "N31", Lacks::Song)));
            assert_eq!(resolve_queries(&db, "sda", None, &code("N31", false), &mut cd).missing, None);
            drop(db);
        }

        /// The codes sit in a hymnal of their own, so the Twi hymnal being on says nothing.
        #[test]
        fn a_code_whose_hymnal_is_off_says_so() {
            let (db, _b, _u) = make_db();
            install_twi(&db, "sda-twi", "SDA Hymnal (Twi)", "sda", &[song(41, "Sda Twi", "sda twi")]);
            let meta = hark_bible::NewHymnal {
                name: "Nkekaho (SDA Twi)".to_string(),
                language: "tw".to_string(),
                family: None,
                license: String::new(),
            };
            db.create_user_hymnal("sda-twi-nkekaho", meta, &[coded("N31 \u{b7} Thirty One")]).unwrap();
            db.set_hymnals_off(&["sda-twi-nkekaho".to_string()]);
            let mut cd = SongCooldown::new();
            let mut missing = |said: &str| resolve_queries(&db, "sda", None, &code(said, true), &mut cd).missing;
            assert_eq!(missing("N31"), Some(HymnalMissing::coded("Nkekaho (SDA Twi)", "N31", Lacks::Off)));
            assert_eq!(missing("N40"), Some(HymnalMissing::coded("SDA Hymnal (Twi)", "N40", Lacks::Song)));
            drop(db);
        }

        #[test]
        fn a_twi_hymn_number_is_read_in_the_twi_hymnal_of_the_operators_family() {
            let (db, _b, _u) = make_db();
            let twi = named("twi");
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", twi, &number(41), &mut cd);
            assert!(results.is_empty());
            assert_eq!(
                missing,
                Some(HymnalMissing::numbered("SDA Hymnal (Twi)", 41, Lacks::Hymnal))
            );
            install_twi(&db, "pcg-twi", "Presbyterian Hymnal (Twi)", "pcg", &[song(41, "Pcg Twi", "pcg twi")]);
            // The only Twi hymnal there is.
            let results = resolve_queries(&db, "sda", twi, &number(41), &mut cd).results;
            assert_eq!(results[0].hymnal_slug, "pcg-twi");
            install_twi(&db, "sda-twi", "SDA Hymnal (Twi)", "sda", &[song(41, "Sda Twi", "sda twi")]);
            let results = resolve_queries(&db, "sda", twi, &number(41), &mut cd).results;
            assert_eq!(results[0].hymnal_slug, "sda-twi");
            drop(db);
        }

        #[test]
        fn a_number_said_with_an_installed_hymnal_resolves_there_and_not_in_the_default() {
            let (db, _b, _u) = make_db();
            install(&db, "pcg", "Presbyterian Hymnal", &[song(1, "Nyame Ye", "Nyame ye ohene")]);
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", named("pcg"), &number(1), &mut cd);
            assert_eq!(missing, None);
            assert_eq!(results.len(), 1);
            assert_eq!((results[0].hymnal_slug.as_str(), results[0].title.as_str()), ("pcg", "Nyame Ye"));
            drop(db);
        }

        /// "Jesus, Keep Me Near the Cross" is one song's title and another's first line. The
        /// song that bears the name is the one meant, even from another hymnal.
        #[test]
        fn a_title_said_word_for_word_beats_a_first_line_that_matches() {
            let (db, _b, _u) = make_db();
            install(&db, "user-a", "First Hymnal", &[song(1, "Near the Cross", "Jesus, keep me near the cross")]);
            install(&db, "user-b", "Second Hymnal", &[song(9, "Jesus, Keep Me Near the Cross", "There a precious fountain")]);
            let said = hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
                text: "Jesus, Keep Me Near the Cross".into(),
                cued: true,
                snippet: String::new(),
                whole: true,
            });
            let mut cd = SongCooldown::new();
            let results = resolve_queries(&db, "user-a", None, &[said], &mut cd).results;
            assert_eq!(results.len(), 1);
            assert_eq!((results[0].hymnal_slug.as_str(), results[0].number), ("user-b", Some(9)));
        }

        /// The same hymn in two hymnals, said by one book's title that is the other's first
        /// line, is the operator's hymnal's: their first lines show it is one song.
        #[test]
        fn the_same_song_in_two_hymnals_is_the_operators() {
            let (db, _b, _u) = make_db();
            install(&db, "user-a", "First Hymnal", &[song(1, "Praise to the Lord", "Praise to the Lord, the Almighty,")]);
            install(
                &db,
                "user-b",
                "Second Hymnal",
                &[song(9, "Praise to the Lord, the Almighty", "Praise to the Lord, the Almighty, the King of creation!")],
            );
            for (text, cued) in [("Praise to the Lord, the Almighty", false), ("praise to the lord the almighty", true)] {
                let mut cd = SongCooldown::new();
                let results = resolve_queries(&db, "user-a", None, &[title(text, cued)], &mut cd).results;
                assert_eq!(results.len(), 1);
                assert_eq!((results[0].hymnal_slug.as_str(), results[0].number), ("user-a", Some(1)), "{text}");
                // The other hymnal's operator gets theirs.
                let results = resolve_queries(&db, "user-b", None, &[title(text, cued)], &mut cd).results;
                assert_eq!((results[0].hymnal_slug.as_str(), results[0].number), ("user-b", Some(9)), "{text}");
            }
        }

        /// The operator's copy of a song is found even when other hymnals' songs fill the
        /// full-text top five: it is titled by another name, its first line is what was said.
        #[test]
        fn the_operators_copy_is_found_past_the_full_text_top_five() {
            let (db, _b, _u) = make_db();
            let others: Vec<_> = (1..=6)
                .map(|n| song(n, &format!("Come, We That Love the Lord {n}"), "Come, we that love the Lord, and let our joys be known"))
                .collect();
            install(&db, "user-b", "Second Hymnal", &others);
            install(&db, "user-b2", "Third Hymnal", &[song(9, "Come, We That Love the Lord", "Come, we that love the Lord, and let our joys be known")]);
            install(&db, "user-a", "First Hymnal", &[song(422, "Marching to Zion", "Come, we that love the Lord,")]);
            let mut cd = SongCooldown::new();
            let results = resolve_queries(&db, "user-a", None, &[title("Come, we that love the Lord", true)], &mut cd).results;
            assert_eq!((results[0].hymnal_slug.as_str(), results[0].number), ("user-a", Some(422)));
        }

        fn title(text: &str, cued: bool) -> hark_detection::SongQuery {
            hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
                text: text.into(),
                cued,
                snippet: String::new(),
                whole: true,
            })
        }

        #[test]
        fn same_song_needs_one_first_line_to_start_the_other() {
            assert!(same_song("Praise to the Lord, the Almighty,", "Praise to the Lord, the Almighty, the King of creation!"));
            assert!(same_song("Amazing grace! How sweet the sound", "Amazing grace! how sweet the sound,"));
            assert!(!same_song("Jesus, keep me near the cross", "There a precious fountain"));
            assert!(!same_song("O Lord,", "O Lord, my God"));
            assert!(!same_song("", "Holy holy holy"));
        }

        /// The titles for a session are read before its first fragment and kept through the
        /// reset that starts it, so a title said with no cue is heard.
        #[test]
        fn a_session_hears_the_installed_titles_with_no_cue() {
            let (db, _b, _u) = make_db();
            install(&db, "user-a", "First Hymnal", &[song(1, "Bringing in the Sheaves", "Sowing in the morning")]);
            let titles = db.song_titles().unwrap();
            assert!(titles.iter().any(|t| t == "Bringing in the Sheaves"));
            let index = std::sync::Arc::new(hark_detection::songs::TitleIndex::new(&titles));
            let mut spotter = SessionSpotter::new();
            assert!(spotter.wants_titles(3));
            spotter.set_titles(3, 0, index.clone());
            assert!(!spotter.wants_titles(3));
            let found = spotter.spot(3, "Lift your voices with Bringing in the Sheaves.");
            // No call to sing came before it, so it's a card.
            assert!(matches!(&found[..], [hark_detection::SongQuery::Title(t)] if !t.cued && t.whole), "{found:?}");
            // The next session reads them again, for a hymnal added in between.
            assert!(spotter.wants_titles(4));
        }

        /// A read that finishes after the next session started is dropped.
        #[test]
        fn titles_read_for_an_old_session_are_dropped() {
            let index = |title: &str| std::sync::Arc::new(hark_detection::songs::TitleIndex::new([title]));
            let mut spotter = SessionSpotter::new();
            spotter.spot(4, "Good morning.");
            spotter.set_titles(4, 0, index("Bringing in the Sheaves"));
            spotter.set_titles(3, 0, index("Rock of Ages"));
            assert!(!spotter.wants_titles(4));
            let found = spotter.spot(4, "Lift your voices with Bringing in the Sheaves.");
            assert!(matches!(&found[..], [hark_detection::SongQuery::Title(_)]), "{found:?}");
        }

        // ── hymnals turned off ──────────────────────────────────────────────

        fn off(db: &BibleDb, slugs: &[&str]) {
            db.set_hymnals_off(&slugs.iter().map(ToString::to_string).collect::<Vec<_>>());
        }

        const NOTHING: [&str; 0] = [];

        fn slugs(results: &[SongDetectionResult]) -> Vec<&str> {
            results.iter().map(|r| r.hymnal_slug.as_str()).collect()
        }

        fn cued_title(text: &str) -> Vec<hark_detection::SongQuery> {
            vec![hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
                text: text.into(),
                cued: true,
                snippet: String::new(),
                whole: true,
            })]
        }

        #[test]
        fn with_the_number_hymnal_off_numbers_go_to_the_first_hymnal_still_on() {
            let (db, _b, _u) = make_db();
            install(&db, "user-a", "First Hymnal", &[song(1, "First One", "first one")]);
            install(&db, "user-b", "Second Hymnal", &[song(1, "Second One", "second one")]);
            off(&db, &["sda", "user-a"]);
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", None, &number(1), &mut cd);
            assert_eq!(missing, None);
            assert_eq!(slugs(&results), ["user-b"]);
            // Turned back on, numbers go to it again.
            off(&db, &[]);
            let results = resolve_queries(&db, "sda", None, &number(2), &mut cd).results;
            assert_eq!(results[0].hymnal_slug, "sda");
            drop(db);
        }

        #[test]
        fn with_the_number_hymnal_off_numbers_go_to_its_family_first() {
            let (db, _b, _u) = make_db();
            install(&db, "user-a", "First Hymnal", &[song(15, "First Fifteen", "first fifteen")]);
            install_twi(&db, "sda-twi", "SDA Hymnal (Twi)", "sda", &[song(15, "Twi Fifteen", "twi fifteen")]);
            off(&db, &["sda"]);
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", None, &number(15), &mut cd);
            assert_eq!(missing, None);
            assert_eq!(slugs(&results), ["sda-twi"]);
            drop(db);
        }

        #[test]
        fn with_every_hymnal_off_detection_finds_nothing_and_says_nothing() {
            let (db, _b, _u) = make_db();
            off(&db, &["sda"]);
            let mut cd = SongCooldown::new();
            for queries in [number(1), code("N31", true), cued_title("Amazing Grace")] {
                let Resolved { results, missing, .. } = resolve_queries(&db, "sda", named("mhb"), &queries, &mut cd);
                assert_eq!(slugs(&results), NOTHING);
                assert_eq!(missing, None);
            }
            drop(db);
        }

        #[test]
        fn a_number_said_with_a_hymnal_that_is_off_says_it_is_off() {
            let (db, _b, _u) = make_db();
            install(&db, "pcg", "Presbyterian Hymnal", &[song(1, "Nyame Ye", "Nyame ye ohene")]);
            off(&db, &["pcg"]);
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", named("pcg"), &number(1), &mut cd);
            assert_eq!(slugs(&results), NOTHING);
            assert_eq!(missing, Some(HymnalMissing::numbered("Presbyterian Hymnal", 1, Lacks::Off)));
            // A hymnal that isn't there at all is still missing, not off.
            let missing = resolve_queries(&db, "sda", named("mhb"), &number(1), &mut cd).missing;
            assert_eq!(missing, Some(HymnalMissing::numbered("Methodist Hymn Book", 1, Lacks::Hymnal)));
            drop(db);
        }

        #[test]
        fn a_twi_number_with_the_familys_twi_hymnal_off_says_it_is_off() {
            let (db, _b, _u) = make_db();
            install_twi(&db, "sda-twi", "SDA Hymnal (Twi)", "sda", &[song(41, "Sda Twi", "sda twi")]);
            install_twi(&db, "pcg-twi", "Presbyterian Hymnal (Twi)", "pcg", &[song(41, "Pcg Twi", "pcg twi")]);
            off(&db, &["sda-twi"]);
            let mut cd = SongCooldown::new();
            let twi = named("twi");
            // The only Twi hymnal on is the one numbers go to.
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", twi, &number(41), &mut cd);
            assert_eq!(missing, None);
            assert_eq!(results[0].hymnal_slug, "pcg-twi");
            off(&db, &["sda-twi", "pcg-twi"]);
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", twi, &number(41), &mut cd);
            assert_eq!(slugs(&results), NOTHING);
            assert_eq!(missing, Some(HymnalMissing::numbered("SDA Hymnal (Twi)", 41, Lacks::Off)));
            drop(db);
        }

        #[test]
        fn a_code_from_a_hymnal_that_is_off_says_it_is_off() {
            let (db, _b, _u) = make_db();
            install_twi(&db, "sda-twi", "SDA Hymnal (Twi)", "sda", &[coded("N31 \u{b7} Thirty One")]);
            off(&db, &["sda-twi"]);
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", None, &code("N31", true), &mut cd);
            assert_eq!(slugs(&results), NOTHING);
            assert_eq!(missing, Some(HymnalMissing::coded("SDA Hymnal (Twi)", "N31", Lacks::Off)));
            drop(db);
        }

        #[test]
        fn a_title_from_a_hymnal_that_is_off_is_not_heard() {
            let (db, _b, _u) = make_db();
            install(&db, "user-a", "First Hymnal", &[song(1, "Bringing in the Sheaves", "Sowing in the morning")]);
            let mut cd = SongCooldown::new();
            let results = resolve_queries(&db, "sda", None, &cued_title("Bringing in the Sheaves"), &mut cd).results;
            assert_eq!(results.len(), 1);
            off(&db, &["user-a"]);
            let results = resolve_queries(&db, "sda", None, &cued_title("Bringing in the Sheaves"), &mut cd).results;
            assert_eq!(slugs(&results), NOTHING);
            assert!(!db.song_titles().unwrap().iter().any(|t| t == "Bringing in the Sheaves"));
            drop(db);
        }

        /// A hymnal turned on or off mid-session has the titles read again, and a read that
        /// started before the switch is dropped.
        #[test]
        fn a_running_session_reads_the_titles_again_after_a_switch() {
            let index = |title: &str| std::sync::Arc::new(hark_detection::songs::TitleIndex::new([title]));
            let mut spotter = SessionSpotter::new();
            spotter.spot(4, "Good morning.");
            spotter.set_titles(4, spotter.switches(), index("Bringing in the Sheaves"));
            assert!(!spotter.wants_titles(4));
            let before = spotter.switches();
            spotter.forget_titles();
            assert!(spotter.wants_titles(4));
            // Read before the switch: dropped, still wanted.
            spotter.set_titles(4, before, index("Rock of Ages"));
            assert!(spotter.wants_titles(4));
            spotter.set_titles(4, spotter.switches(), index("Rock of Ages"));
            assert!(!spotter.wants_titles(4));
            let found = spotter.spot(4, "Lift your voices with Rock of Ages.");
            assert!(matches!(&found[..], [hark_detection::SongQuery::Title(_)]), "{found:?}");
            // A switch survives the reset that starts the next session.
            spotter.forget_titles();
            spotter.spot(5, "Good morning.");
            assert_eq!(spotter.switches(), before + 2);
        }

        /// The quote search skips a sentence that is only a title or first line of this session.
        #[test]
        fn a_sentence_that_is_only_a_title_names_a_song() {
            let index = hark_detection::songs::TitleIndex::new(["Amazing Grace"]).with_first_lines(["Come, we that love the Lord,"]);
            let mut spotter = SessionSpotter::new();
            spotter.spot(5, "Good morning.");
            assert!(!spotter.names_song(5, "Amazing grace."), "no titles read yet");
            spotter.set_titles(5, spotter.switches(), std::sync::Arc::new(index));
            for text in ["Amazing grace.", "amazing grace", "Amazing Grace!", "Come, we that love the Lord."] {
                assert!(spotter.names_song(5, text), "{text}");
            }
            for text in ["Amazing grace, how can it be?", "His amazing grace.", "Grace."] {
                assert!(!spotter.names_song(5, text), "{text}");
            }
            assert!(!spotter.names_song(6, "Amazing grace."), "another session");
            spotter.forget_titles();
            assert!(!spotter.names_song(5, "Amazing grace."), "titles from before a hymnal switch");
        }

        /// A hymnal the operator added themselves has a `user-` slug, so it is found by its name.
        #[test]
        fn a_user_hymnal_is_found_by_its_name() {
            let (db, _b, _u) = make_db();
            install(&db, "user-1234", "Methodist Hymn Book", &[song(2, "O For A Thousand", "O for a thousand tongues")]);
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", named("mhb"), &number(2), &mut cd);
            assert_eq!(missing, None);
            assert_eq!(results.len(), 1);
            assert_eq!(results[0].hymnal_slug, "user-1234");
            drop(db);
        }

        #[test]
        fn a_number_said_with_a_hymnal_hark_lacks_is_reported_and_never_falls_back() {
            let (db, _b, _u) = make_db();
            let mut cd = SongCooldown::new();
            // SDA has a hymn 1, which a fallback would wrongly show.
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", named("mhb"), &number(1), &mut cd);
            assert!(results.is_empty(), "no hymn from another hymnal");
            assert_eq!(
                missing,
                Some(HymnalMissing::numbered("Methodist Hymn Book", 1, Lacks::Hymnal))
            );
            // "Next Sunday we will sing MHB 1." is only a card, so nobody is told.
            let card = hark_detection::SongQuery::HymnCard { number: 1, snippet: "MHB 1".into() };
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", named("mhb"), &[card], &mut cd);
            assert!(results.is_empty());
            assert_eq!(missing, None);
        }

        /// A book Hark has no entry for is read from the words said, and found by them.
        #[test]
        fn a_book_named_aloud_resolves_in_the_installed_one_with_its_name_or_is_reported() {
            let (db, _b, _u) = make_db();
            let ga = hark_detection::hymnal_named("Turn to the Ga hymn book, number 1.");
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", ga.as_ref(), &number(1), &mut cd);
            assert!(results.is_empty(), "never SDA hymn 1");
            assert_eq!(missing, Some(HymnalMissing::numbered("Ga hymn book", 1, Lacks::Hymnal)));
            install(&db, "user-55", "Ga Hymnal", &[song(1, "Ga One", "ga one")]);
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", ga.as_ref(), &number(1), &mut cd);
            assert_eq!(missing, None);
            assert_eq!(results.len(), 1);
            assert_eq!(results[0].hymnal_slug, "user-55");
            drop(db);
        }

        #[test]
        fn a_call_for_a_number_the_hymnal_does_not_have_says_so() {
            let (db, _b, _u) = make_db();
            install(&db, "pcg", "Presbyterian Hymnal", &[song(5, "Five", "five")]);
            let mut cd = SongCooldown::new();
            let Resolved { results, missing, unread } = resolve_queries(&db, "sda", named("pcg"), &number(1), &mut cd);
            assert!(results.is_empty());
            assert_eq!(missing, Some(HymnalMissing::numbered("Presbyterian Hymnal", 1, Lacks::Song)));
            assert!(!unread);
            // With no hymnal named, it is the one plain numbers go to.
            let missing = resolve_queries(&db, "sda", None, &number(999), &mut cd).missing;
            assert_eq!(missing, Some(HymnalMissing::numbered("SDA Hymnal", 999, Lacks::Song)));
            // A card may be half of a number, so it says nothing.
            let card = hark_detection::SongQuery::HymnCard { number: 999, snippet: "hymn 999".into() };
            let Resolved { results, missing, .. } = resolve_queries(&db, "sda", None, &[card], &mut cd);
            assert!(results.is_empty());
            assert_eq!(missing, None);
            drop(db);
        }

        /// Songs sharing a title's common words outrank it in full-text search. The
        /// exact title still wins, even over a partial match said after a cue.
        #[test]
        fn an_exact_title_beats_songs_that_share_its_words() {
            let (db, _b, _u) = make_db();
            let mut songs: Vec<_> = (1..=8)
                .map(|n| song(n, &format!("Glory Be To God On High {n}"), &"be the glory to god ".repeat(4)))
                .collect();
            let long_verses = "great things he hath done so loved he the world ".repeat(20);
            songs.push(song(9, "To God Be The Glory", &long_verses));
            install(&db, "user-glory", "Glory Songs", &songs);

            for cued in [false, true] {
                let query = hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
                    text: "To God be the glory".to_string(),
                    cued,
                    snippet: "To God be the glory".to_string(),
                    whole: false,
                });
                let mut cd = SongCooldown::new();
                let results = resolve_queries(&db, "sda", None, &[query], &mut cd).results;
                assert_eq!(results.len(), 1);
                assert_eq!(results[0].title, "To God Be The Glory", "cued {cued}");
            }
            drop(db);
        }

        /// A fragment that was only a title ("Rock of Ages.") has no cue, so a song that only
        /// shares its words is no match. "Rock of Ages, Cleft for Me" said whole still is.
        #[test]
        fn a_title_said_alone_matches_only_word_for_word() {
            let (db, _b, _u) = make_db();
            install(&db, "user-rock", "Rock Songs", &[song(1, "Rock of Ages, Cleft for Me", "rock of ages cleft for me")]);
            let whole = |text: &str| {
                let query = hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
                    text: text.to_string(),
                    cued: false,
                    snippet: text.to_string(),
                    whole: true,
                });
                let mut cd = SongCooldown::new();
                resolve_queries(&db, "sda", None, &[query], &mut cd).results
            };
            assert!(whole("Rock of Ages Cleft").is_empty());
            let found = whole("Rock of Ages, Cleft for Me");
            assert_eq!(found.len(), 1);
            assert!(!found[0].auto_queued);
            drop(db);
        }

        /// A hymn called while the song tables can't be read is a failure to report, never a
        /// hymn Hark doesn't have.
        #[test]
        fn songs_that_cannot_be_read_are_reported() {
            let (db, _b, _u) = hark_bible::testing::fixture_with_unreadable_songs();
            let title = hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
                text: "Amazing Grace".to_string(),
                cued: true,
                snippet: "Amazing Grace".to_string(),
                whole: false,
            });
            let mut cd = SongCooldown::new();
            for (named, queries) in [
                (None, number(1)),
                (named("pcg"), number(1)),
                (None, code("N31", true)),
                (None, vec![title]),
            ] {
                let Resolved { results, missing, unread } = resolve_queries(&db, "sda", named, &queries, &mut cd);
                assert!(results.is_empty(), "{queries:?}");
                assert_eq!(missing, None, "{queries:?}");
                assert!(unread, "{queries:?}");
            }
            db.set_hymnals_off(&["sda".to_string()]);
            assert!(resolve_queries(&db, "sda", None, &number(1), &mut cd).unread);
            // A chosen hymnal that is gone is no hymnal with a gap in it.
            let (db, _b, _u) = make_db();
            let Resolved { missing, unread, .. } = resolve_queries(&db, "user-gone", None, &number(1), &mut cd);
            assert_eq!((missing, unread), (None, true));
            drop(db);
        }

        /// The Nkekaho songs keep their code in the title, "N1 · Awake My Soul", and nobody
        /// says the code with the words.
        #[test]
        fn a_coded_song_is_heard_by_its_title_alone() {
            let (db, _b, _u) = make_db();
            install(&db, "sda-twi-nkekaho", "Nkekaho (SDA Twi)", &[coded("N1 \u{b7} Awake My Soul")]);
            let title = hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
                text: "Awake my soul".to_string(),
                cued: false,
                snippet: "Awake my soul.".to_string(),
                whole: true,
            });
            let mut cd = SongCooldown::new();
            let results = resolve_queries(&db, "sda", None, &[title], &mut cd).results;
            let found: Vec<_> = results.iter().map(|r| (r.title.as_str(), r.auto_queued)).collect();
            assert_eq!(found, [("N1 \u{b7} Awake My Soul", false)]);
            drop(db);
        }

        /// Two hymnals own a song with the same id and a title query returns both.
        /// Each candidate must be scored against its own first line.
        ///
        /// The spoken text equals the bundled song's first line, so `sda` id=1 must
        /// be the top hit in the exact first-line band (>= 0.70). A
        /// `HashMap<i64, &str>` keyed by id alone let the user DB's first line
        /// overwrite id=1, which cost the bundled song its exact match or gave the
        /// exact score to the wrong hymnal.
        #[test]
        fn title_hit_scores_against_its_own_hymnal_first_line() {
            let (db, _b, _u) = hark_bible::testing::colliding_first_line_fixture();

            // Sanity check that the FTS query returns both songs with the shared id.
            let hits = db.search_songs("praise the eternal shepherd king", None, 5).unwrap();
            assert!(
                hits.iter().any(|s| s.hymnal_slug == "sda" && s.id == 1)
                    && hits.iter().any(|s| s.hymnal_slug == "userx" && s.id == 1),
                "fixture must return both colliding-id songs as FTS hits, got {hits:?}"
            );

            let queries = vec![hark_detection::SongQuery::Title(
                hark_detection::TitleCandidate {
                    text: "praise the eternal shepherd king".to_string(),
                    cued: false,
                    snippet: "praise the eternal shepherd king".to_string(),
                    whole: false,
                },
            )];
            let mut cd = SongCooldown::new();
            let results = resolve_queries(&db, "sda", None, &queries, &mut cd).results;

            // The bundled song (sda id=1) exactly matches its own first line, so it
            // must be the top result with at least exact-band confidence.
            let top = results
                .iter()
                .max_by(|a, b| {
                    a.confidence
                        .partial_cmp(&b.confidence)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .expect("at least one result expected");
            assert_eq!(
                (top.hymnal_slug.as_str(), top.song_id),
                ("sda", 1),
                "the exact-first-line match must resolve the bundled hymnal's song"
            );
            assert!(
                top.confidence >= 0.70,
                "exact-first-line match must score in the exact band (≥ 0.70), got {}",
                top.confidence
            );
            drop(db);
        }
    }
}
