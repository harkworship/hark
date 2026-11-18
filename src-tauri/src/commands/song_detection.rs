#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
//! Song detection resolver: turns [`hark_detection::SongQuery`] values into
//! [`SongDetectionResult`] emissions.
//!
//! Confidence bands and the anti-flood cooldown live exclusively here; the
//! spotter (`hark_detection`) and the DB layer (`hark_bible`) are intentionally
//! kept free of these policy decisions.

// ── confidence constants ─────────────────────────────────────────────────────

/// Auto-queue bar shared with the verse path.
const AUTO_QUEUE_THRESHOLD: f64 = 0.80;

// ── result type ──────────────────────────────────────────────────────────────

/// One resolved hymn/song detection, emitted to the frontend.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongDetectionResult {
    pub hymnal_slug: String,
    pub song_id: i64,
    pub number: Option<i64>,
    pub title: String,
    pub collection: String,
    pub confidence: f64,
    /// `"hymn-number"` | `"title"`
    pub source: String,
    pub auto_queued: bool,
    pub transcript_snippet: String,
}

// ── confidence policy (pure, unit-tested) ────────────────────────────────────

/// Spotted hymn numbers always carry an explicit hymn/hymnal word (the
/// spotter guarantees it), so a successful lookup is near-certain.
///
/// v1 NOTE: the plan's 0.95/0.90 split distinguished phrasing strength, but
/// `SongQuery` does not carry that signal — collapsed to one band; revisit if
/// the spotter ever grades its matches.
pub(crate) fn number_confidence() -> f64 {
    0.95
}

/// `overlap` = |spoken ∩ candidate| / |candidate| over significant words.
/// `exact` = normalized spoken text equals the candidate exactly.
/// `cued` = candidate captured after a singing-cue phrase.
///
/// Returns `None` when the match is too weak to surface as a suggestion.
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

// ── overlap helpers (pure) ───────────────────────────────────────────────────

/// Stopwords dropped from both sides when computing overlap.
/// Exactness (`normalized_eq`) intentionally KEEPS these — titles like
/// "It Is Well With My Soul" are predominantly stopwords.
const STOPWORDS: &[&str] = &[
    "a", "an", "the", "and", "or", "of", "in", "on", "to", "for", "with", "is", "it", "my",
    "your", "our", "his", "her",
];

/// Tokenize `s` into lowercase alphanumeric runs (apostrophes kept, everything
/// else treated as a separator). Empty tokens are discarded.
fn tokenize(s: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    for ch in s.chars() {
        if ch.is_alphanumeric() || ch == '\'' {
            cur.push(ch.to_ascii_lowercase());
        } else if !cur.is_empty() {
            tokens.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

/// Stopword-tolerant word overlap of `spoken` against `candidate`
/// (a title or first lyric line), normalized by the candidate's significant
/// word count. Case/punctuation-insensitive.
///
/// - Empty candidate after filtering → 0.0.
/// - overlap = (candidate words present in spoken set) / candidate-word-count.
pub(crate) fn title_overlap(spoken: &str, candidate: &str) -> f64 {
    let spoken_tokens = tokenize(spoken);
    let cand_tokens = tokenize(candidate);

    // Significant words only (filter stopwords).
    let cand_sig: Vec<&str> = cand_tokens
        .iter()
        .map(String::as_str)
        .filter(|w| !STOPWORDS.contains(w))
        .collect();

    if cand_sig.is_empty() {
        return 0.0;
    }

    // Build spoken set (all tokens, not just significant — spoken may supply
    // filler that covers stopwords the candidate also has; we match on
    // significant words only so including spoken stopwords in the lookup set
    // is harmless and avoids an asymmetry bug).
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

/// Normalized equality: are the full lowercased alphanumeric token sequences
/// of `spoken` and `candidate` equal? Stopwords are KEPT so "It Is Well With
/// My Soul" round-trips correctly.
pub(crate) fn normalized_eq(spoken: &str, candidate: &str) -> bool {
    tokenize(spoken) == tokenize(candidate)
}

// ── cooldown ─────────────────────────────────────────────────────────────────

const COOLDOWN_GLOBAL_MS: u128 = 2_500;
const COOLDOWN_SONG_MS: u128 = 30_000;

/// Anti-flood for song auto-queues (the verse `DetectionMerger` is verse-typed).
pub struct SongCooldown {
    last_auto: Option<std::time::Instant>,
    recent: std::collections::VecDeque<(String, i64, std::time::Instant)>,
}

impl SongCooldown {
    pub fn new() -> Self {
        Self {
            last_auto: None,
            recent: std::collections::VecDeque::new(),
        }
    }

    /// True when an auto-queue is allowed for this song **now**.
    ///
    /// Conditions (both must hold):
    /// - ≥ 2500 ms since the last auto-queue for **any** song.
    /// - This `(slug, id)` not auto-queued within the last 30 s.
    ///
    /// Does NOT record — call [`Self::note`] after actually emitting.
    pub fn allow_auto(&mut self, slug: &str, id: i64) -> bool {
        self.allow_auto_at(std::time::Instant::now(), slug, id)
    }

    /// Clock-injectable version used by tests (avoids `thread::sleep`).
    pub(crate) fn allow_auto_at(
        &mut self,
        now: std::time::Instant,
        slug: &str,
        id: i64,
    ) -> bool {
        // Prune expired per-song entries.
        self.recent
            .retain(|(_, _, t)| now.duration_since(*t).as_millis() < COOLDOWN_SONG_MS);

        // Global gate: must be ≥ 2500 ms since the last any-song auto-queue.
        if let Some(last) = self.last_auto {
            if now.duration_since(last).as_millis() < COOLDOWN_GLOBAL_MS {
                return false;
            }
        }

        // Per-song gate: same (slug, id) not within the 30 s window.
        !self
            .recent
            .iter()
            .any(|(s, i, _)| s.as_str() == slug && *i == id)
    }

    /// Record an auto-queue that was actually emitted.
    pub fn note(&mut self, slug: &str, id: i64) {
        let now = std::time::Instant::now();
        self.note_at(now, slug, id);
    }

    /// Clock-injectable note used by tests.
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

// ── resolver ─────────────────────────────────────────────────────────────────

/// Resolve spotted queries against the hymnal DB. Suggestions are always
/// returned; `auto_queued` is set per the confidence bands + cooldown.
pub fn resolve_queries(
    db: &hark_bible::BibleDb,
    number_hymnal: &str,
    queries: &[hark_detection::SongQuery],
    cooldown: &mut SongCooldown,
) -> Vec<SongDetectionResult> {
    let mut raw: Vec<SongDetectionResult> = Vec::new();

    for query in queries {
        match query {
            hark_detection::SongQuery::HymnNumber { number, snippet } => {
                let Ok(Some(song)) = db.get_song_by_number(number_hymnal, i64::from(*number))
                else {
                    continue;
                };
                let confidence = number_confidence();
                let auto_queued = confidence >= AUTO_QUEUE_THRESHOLD
                    && cooldown.allow_auto(&song.hymnal_slug, song.id);
                if auto_queued {
                    cooldown.note(&song.hymnal_slug, song.id);
                }
                raw.push(SongDetectionResult {
                    hymnal_slug: song.hymnal_slug,
                    song_id: song.id,
                    number: song.number,
                    title: song.title,
                    collection: song.collection,
                    confidence,
                    source: "hymn-number".to_string(),
                    auto_queued,
                    transcript_snippet: snippet.clone(),
                });
            }
            hark_detection::SongQuery::Title(cand) => {
                let text = &cand.text;
                let cued = cand.cued;

                // FTS search — limit 5, no hymnal scope.
                let Ok(hits) = db.search_songs(text, None, 5) else {
                    continue;
                };
                if hits.is_empty() {
                    continue;
                }

                // Fetch first lines for all hits in one batch call.
                let pairs: Vec<(String, i64)> = hits
                    .iter()
                    .map(|s| (s.hymnal_slug.clone(), s.id))
                    .collect();
                let first_lines = db.first_lines(&pairs).unwrap_or_default();
                // Key by the full (hymnal_slug, song_id) pair: ids collide
                // across the bundled and user DBs, so a bare-id map could score
                // one hymnal's song against another hymnal's first line.
                let first_line_map: std::collections::HashMap<(&str, i64), &str> = first_lines
                    .iter()
                    .map(|((slug, id), line)| ((slug.as_str(), *id), line.as_str()))
                    .collect();

                // Score each hit; take the best.
                let best = hits.iter().filter_map(|song| {
                    let first = first_line_map
                        .get(&(song.hymnal_slug.as_str(), song.id))
                        .copied()
                        .unwrap_or("");
                    let ov_title = title_overlap(text, &song.title);
                    let ov_first = title_overlap(text, first);
                    let overlap = ov_title.max(ov_first);
                    let exact = normalized_eq(text, &song.title)
                        || (!first.is_empty() && normalized_eq(text, first));
                    let conf = title_confidence(overlap, exact, cued)?;
                    Some((song, conf))
                }).max_by(|(_, a), (_, b)| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));

                let Some((song, confidence)) = best else {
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

    // Dedup by (slug, id): keep the entry with higher confidence.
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
    deduped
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

// ── tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    // ── title_overlap ─────────────────────────────────────────────────────────

    #[test]
    fn overlap_perfect_match_is_one() {
        // "amazing grace" spoken, "Amazing Grace" candidate.
        // Significant words: ["amazing", "grace"] (neither is a stopword).
        // Both are in the spoken set → 2/2 = 1.0.
        let ov = title_overlap("amazing grace", "Amazing Grace");
        assert!(
            (ov - 1.0).abs() < f64::EPSILON,
            "expected 1.0, got {ov}"
        );
    }

    #[test]
    fn overlap_partial_match_is_half() {
        // spoken = "grace", candidate = "Amazing Grace".
        // Significant words in candidate: ["amazing", "grace"] (2 words).
        // Spoken set contains: ["grace"].
        // Hits: "grace" present → 1. overlap = 1/2 = 0.5.
        let ov = title_overlap("grace", "Amazing Grace");
        assert!(
            (ov - 0.5).abs() < f64::EPSILON,
            "expected 0.5, got {ov}"
        );
    }

    #[test]
    fn overlap_high_for_partial_spoken() {
        // "sing how great thou art with me" spoken,
        // candidate "How Great Thou Art".
        // Significant words in candidate: ["how", "great", "thou", "art"] —
        // none of ["how","great","thou","art"] is in STOPWORDS.
        // Spoken set includes "how", "great", "thou", "art" → 4/4 = 1.0 ≥ 0.75.
        let ov = title_overlap("sing how great thou art with me", "How Great Thou Art");
        assert!(ov >= 0.75, "expected ≥ 0.75, got {ov}");
    }

    #[test]
    fn overlap_empty_candidate_after_stopword_filter_is_zero() {
        // Candidate "it is" → tokens ["it","is"]; both are stopwords → sig empty → 0.0.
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
    fn normalized_eq_partial_is_false() {
        assert!(
            !normalized_eq("it is well", "It Is Well With My Soul"),
            "partial span must be false"
        );
    }

    #[test]
    fn normalized_eq_punctuation_stripped() {
        // Punctuation between words is stripped; apostrophes are kept.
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

    /// A fake clock that starts at an arbitrary epoch and advances by explicit offsets.
    struct FakeClock {
        base: std::time::Instant,
    }

    impl FakeClock {
        fn new() -> Self {
            Self {
                base: std::time::Instant::now(),
            }
        }

        /// Instant that is `ms` milliseconds after the base.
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
        // 1 ms later — same song, within 30 s window AND within global 2500 ms.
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
        // 500 ms later — different song, but global 2500 ms has not passed.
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
        // 2600 ms later — past the global 2500 ms gate; different song.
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
        // 31 s later — both global and per-song windows expired.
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
        // 3 s later — past global 2500 ms gate, but same song within 30 s.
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
        // 31 s later — entry pruned; allow_auto_at must return true.
        let allowed = cd.allow_auto_at(clock.at(31_000), "sda", 1);
        assert!(allowed, "expired entry must be pruned and song re-allowed");
        // The deque should now be empty after pruning (no new note since).
        assert!(
            cd.recent.is_empty(),
            "pruned entries must be removed from the deque"
        );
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
            let results = resolve_queries(&db, "sda", &queries, &mut cd);
            assert_eq!(results.len(), 1, "one result expected");
            let r = &results[0];
            assert!((r.confidence - 0.95).abs() < f64::EPSILON);
            assert!(r.auto_queued, "confidence 0.95 must set auto_queued");
            assert_eq!(r.source, "hymn-number");
        }

        #[test]
        fn unknown_number_produces_no_results() {
            let (db, _b, _u) = make_db();
            let queries = vec![hark_detection::SongQuery::HymnNumber {
                number: 999,
                snippet: "hymn 999".to_string(),
            }];
            let mut cd = SongCooldown::new();
            let results = resolve_queries(&db, "sda", &queries, &mut cd);
            assert!(results.is_empty(), "unknown hymn number must produce no results");
        }

        /// RED-before-fix: when two hymnals own a song with the SAME id and a
        /// title query returns both, each candidate must be scored against ITS
        /// OWN first line — not whichever line last won a bare-id map slot.
        ///
        /// Spoken text exactly equals the BUNDLED song's first line, so the
        /// exact-first-line band (≥ 0.70) must resolve `sda` id=1 as the top
        /// hit. With the pre-fix `HashMap<i64, &str>`, the userdb song's first
        /// line could overwrite id=1 in the map, stripping the bundled hit of
        /// its exact match (and/or handing the exact score to the wrong
        /// hymnal).
        #[test]
        fn title_hit_scores_against_its_own_hymnal_first_line() {
            let (db, _b, _u) = hark_bible::testing::colliding_first_line_fixture();

            // Sanity: the FTS query returns BOTH colliding-id songs.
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
                },
            )];
            let mut cd = SongCooldown::new();
            let results = resolve_queries(&db, "sda", &queries, &mut cd);

            // The bundled song (sda id=1) exact-matches its OWN first line, so it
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
