use super::*;

// ── title_overlap ─────────────────────────────────────────────────────────

#[test]
fn overlap_perfect_match_is_one() {
    // Spoken "amazing grace", candidate "Amazing Grace". Neither word is a
    // stopword and both are in the spoken set, so 2/2 = 1.0.
    let ov = title_overlap("amazing grace", "Amazing Grace");
    assert!((ov - 1.0).abs() < f64::EPSILON, "expected 1.0, got {ov}");
}

#[test]
fn overlap_partial_match_is_half() {
    // Spoken "grace", candidate "Amazing Grace". The candidate has 2
    // significant words and only "grace" was spoken, so 1/2 = 0.5.
    let ov = title_overlap("grace", "Amazing Grace");
    assert!((ov - 0.5).abs() < f64::EPSILON, "expected 0.5, got {ov}");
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
    assert!(normalized_eq(
        "'Tis so sweet to trust in Jesus",
        "Tis So Sweet to Trust in Jesus"
    ));
    assert!(!normalized_eq("Tis so sweet", "It's so sweet"));
}

#[test]
fn normalized_eq_takes_a_curly_apostrophe_as_a_straight_one() {
    assert!(normalized_eq("O there'll be joy", "O there’ll be joy,"));
    assert!(normalized_eq("’Tis so sweet", "'Tis So Sweet"));
}

#[test]
fn normalized_eq_takes_oh_as_o() {
    assert!(normalized_eq("Oh, come, all ye faithful", "O Come, All Ye Faithful"));
    assert!(!normalized_eq("Come, all ye faithful", "O Come, All Ye Faithful"));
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
            hark_detection::SongQuery::HymnCode { .. } | hark_detection::SongQuery::Title(_) => {
                None
            }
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
    assert_eq!(
        hymn_numbers(&spotter.spot_at(1, "86", clock.at(5_000))),
        vec![86]
    );
}

#[test]
fn an_older_session_neither_spots_nor_clears_the_current_hold() {
    let mut spotter = SessionSpotter::new();
    let clock = FakeClock::new();
    spotter.spot_at(2, "our opening hymn is", clock.at(0));
    assert!(spotter.spot_at(1, "hymn 12", clock.at(100)).is_empty());
    assert_eq!(
        hymn_numbers(&spotter.spot_at(2, "86", clock.at(200))),
        vec![86]
    );
}

fn is_auto(queries: &[hark_detection::SongQuery], wanted: i32) -> bool {
    queries.iter().any(
        |q| matches!(q, hark_detection::SongQuery::HymnNumber { number, .. } if *number == wanted),
    )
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
    use crate::state::lock_or_recover;
    use hark_bible::BibleDb;
    use tauri::Manager as _;

    fn make_db() -> (
        BibleDb,
        hark_bible::testing::TempDb,
        hark_bible::testing::TempDb,
    ) {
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
        let card = hark_detection::SongQuery::HymnCard {
            number: 1,
            snippet: "hymn 1".into(),
        };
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
        db.create_user_hymnal(slug, &meta, songs).unwrap();
    }

    fn number(n: i32) -> Vec<hark_detection::SongQuery> {
        vec![hark_detection::SongQuery::HymnNumber {
            number: n,
            snippet: format!("hymn {n}"),
        }]
    }

    fn named(key: &str) -> Option<&'static hark_detection::HymnalName> {
        hark_detection::HYMNAL_NAMES.iter().find(|h| h.key == key)
    }

    fn install_twi(
        db: &BibleDb,
        slug: &str,
        name: &str,
        family: &str,
        songs: &[hark_bible::NewSong],
    ) {
        let meta = hark_bible::NewHymnal {
            name: name.to_string(),
            language: "tw".to_string(),
            family: Some(family.to_string()),
            license: String::new(),
        };
        db.create_user_hymnal(slug, &meta, songs).unwrap();
    }

    fn coded(title: &str) -> hark_bible::NewSong {
        hark_bible::NewSong {
            number: None,
            title: title.to_string(),
            sections: Vec::new(),
        }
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
        install_twi(
            &db,
            "pcg-twi",
            "Presbyterian Hymnal (Twi)",
            "pcg",
            &[coded("N31 \u{b7} Other")],
        );
        install_twi(
            &db,
            "sda-twi",
            "SDA Hymnal (Twi)",
            "sda",
            &[coded("N3 \u{b7} Three"), coded("N31 \u{b7} Thirty One")],
        );
        let mut cd = SongCooldown::new();
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", None, &code("N31", true), &mut cd);
        assert_eq!(missing, None);
        let found: Vec<_> = results
            .iter()
            .map(|r| {
                (
                    r.hymnal_slug.as_str(),
                    r.title.as_str(),
                    r.number,
                    r.source.as_str(),
                    r.auto_queued,
                )
            })
            .collect();
        assert_eq!(
            found,
            [("sda-twi", "N31 \u{b7} Thirty One", None, "hymn-code", true)]
        );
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
        install_twi(
            &db,
            "pcg-twi",
            "Presbyterian Hymnal (Twi)",
            "pcg",
            &[coded("N31 \u{b7} Other")],
        );
        install_twi(
            &db,
            "sda-twi",
            "SDA Hymnal (Twi)",
            "sda",
            &[song(41, "Sda Twi", "sda twi")],
        );
        let meta = hark_bible::NewHymnal {
            name: "Nkekaho (SDA Twi)".to_string(),
            language: "tw".to_string(),
            family: None,
            license: String::new(),
        };
        db.create_user_hymnal("sda-twi-nkekaho", &meta, &[coded("N31 \u{b7} Thirty One")])
            .unwrap();
        let mut cd = SongCooldown::new();
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", None, &code("N31", true), &mut cd);
        assert_eq!(missing, None);
        let found: Vec<_> = results
            .iter()
            .map(|r| (r.hymnal_slug.as_str(), r.title.as_str()))
            .collect();
        assert_eq!(found, [("sda-twi-nkekaho", "N31 \u{b7} Thirty One")]);
        drop(db);
    }

    #[test]
    fn a_code_hark_lacks_is_reported_only_when_said_as_a_call_and_its_hymnal_is_missing() {
        let (db, _b, _u) = make_db();
        let mut cd = SongCooldown::new();
        let lacking = Some(HymnalMissing::coded(
            "SDA Hymnal (Twi)",
            "N31",
            Lacks::Hymnal,
        ));
        let mut said = |sure| {
            let Resolved {
                results, missing, ..
            } = resolve_queries(&db, "sda", None, &code("N31", sure), &mut cd);
            assert!(results.is_empty());
            missing
        };
        assert_eq!(said(true), lacking);
        assert_eq!(said(false), None);
        // The hymnal is there and its copy has no N31.
        install_twi(
            &db,
            "sda-twi",
            "SDA Hymnal (Twi)",
            "sda",
            &[coded("N3 \u{b7} Three")],
        );
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", None, &code("N31", true), &mut cd);
        assert!(results.is_empty());
        assert_eq!(
            missing,
            Some(HymnalMissing::coded("SDA Hymnal (Twi)", "N31", Lacks::Song))
        );
        assert_eq!(
            resolve_queries(&db, "sda", None, &code("N31", false), &mut cd).missing,
            None
        );
        drop(db);
    }

    /// The codes sit in a hymnal of their own, so the Twi hymnal being on says nothing.
    #[test]
    fn a_code_whose_hymnal_is_off_says_so() {
        let (db, _b, _u) = make_db();
        install_twi(
            &db,
            "sda-twi",
            "SDA Hymnal (Twi)",
            "sda",
            &[song(41, "Sda Twi", "sda twi")],
        );
        let meta = hark_bible::NewHymnal {
            name: "Nkekaho (SDA Twi)".to_string(),
            language: "tw".to_string(),
            family: None,
            license: String::new(),
        };
        db.create_user_hymnal("sda-twi-nkekaho", &meta, &[coded("N31 \u{b7} Thirty One")])
            .unwrap();
        db.set_hymnals_off(&["sda-twi-nkekaho".to_string()]);
        let mut cd = SongCooldown::new();
        let mut missing =
            |said: &str| resolve_queries(&db, "sda", None, &code(said, true), &mut cd).missing;
        assert_eq!(
            missing("N31"),
            Some(HymnalMissing::coded("Nkekaho (SDA Twi)", "N31", Lacks::Off))
        );
        assert_eq!(
            missing("N40"),
            Some(HymnalMissing::coded("SDA Hymnal (Twi)", "N40", Lacks::Song))
        );
        drop(db);
    }

    #[test]
    fn a_twi_hymn_number_is_read_in_the_twi_hymnal_of_the_operators_family() {
        let (db, _b, _u) = make_db();
        let twi = named("twi");
        let mut cd = SongCooldown::new();
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", twi, &number(41), &mut cd);
        assert!(results.is_empty());
        assert_eq!(
            missing,
            Some(HymnalMissing::numbered(
                "SDA Hymnal (Twi)",
                41,
                Lacks::Hymnal
            ))
        );
        install_twi(
            &db,
            "pcg-twi",
            "Presbyterian Hymnal (Twi)",
            "pcg",
            &[song(41, "Pcg Twi", "pcg twi")],
        );
        // The only Twi hymnal there is.
        let results = resolve_queries(&db, "sda", twi, &number(41), &mut cd).results;
        assert_eq!(results[0].hymnal_slug, "pcg-twi");
        install_twi(
            &db,
            "sda-twi",
            "SDA Hymnal (Twi)",
            "sda",
            &[song(41, "Sda Twi", "sda twi")],
        );
        let results = resolve_queries(&db, "sda", twi, &number(41), &mut cd).results;
        assert_eq!(results[0].hymnal_slug, "sda-twi");
        drop(db);
    }

    #[test]
    fn a_number_said_with_an_installed_hymnal_resolves_there_and_not_in_the_default() {
        let (db, _b, _u) = make_db();
        install(
            &db,
            "pcg",
            "Presbyterian Hymnal",
            &[song(1, "Nyame Ye", "Nyame ye ohene")],
        );
        let mut cd = SongCooldown::new();
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", named("pcg"), &number(1), &mut cd);
        assert_eq!(missing, None);
        assert_eq!(results.len(), 1);
        assert_eq!(
            (results[0].hymnal_slug.as_str(), results[0].title.as_str()),
            ("pcg", "Nyame Ye")
        );
        drop(db);
    }

    /// "Jesus, Keep Me Near the Cross" is one song's title and another's first line. The
    /// song that bears the name is the one meant, even from another hymnal.
    #[test]
    fn a_title_said_word_for_word_beats_a_first_line_that_matches() {
        let (db, _b, _u) = make_db();
        install(
            &db,
            "user-a",
            "First Hymnal",
            &[song(1, "Near the Cross", "Jesus, keep me near the cross")],
        );
        install(
            &db,
            "user-b",
            "Second Hymnal",
            &[song(
                9,
                "Jesus, Keep Me Near the Cross",
                "There a precious fountain",
            )],
        );
        let said = hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
            text: "Jesus, Keep Me Near the Cross".into(),
            cued: true,
            snippet: String::new(),
            whole: true,
            listed: false,
        });
        let mut cd = SongCooldown::new();
        let results = resolve_queries(&db, "user-a", None, &[said], &mut cd).results;
        assert_eq!(results.len(), 1);
        assert_eq!(
            (results[0].hymnal_slug.as_str(), results[0].number),
            ("user-b", Some(9))
        );
    }

    /// The same hymn in two hymnals, said by one book's title that is the other's first
    /// line, is the operator's hymnal's: their first lines show it is one song.
    #[test]
    fn the_same_song_in_two_hymnals_is_the_operators() {
        let (db, _b, _u) = make_db();
        install(
            &db,
            "user-a",
            "First Hymnal",
            &[song(
                1,
                "Praise to the Lord",
                "Praise to the Lord, the Almighty,",
            )],
        );
        install(
            &db,
            "user-b",
            "Second Hymnal",
            &[song(
                9,
                "Praise to the Lord, the Almighty",
                "Praise to the Lord, the Almighty, the King of creation!",
            )],
        );
        for (text, cued) in [
            ("Praise to the Lord, the Almighty", false),
            ("praise to the lord the almighty", true),
        ] {
            let mut cd = SongCooldown::new();
            let results =
                resolve_queries(&db, "user-a", None, &[title(text, cued)], &mut cd).results;
            assert_eq!(results.len(), 1);
            assert_eq!(
                (results[0].hymnal_slug.as_str(), results[0].number),
                ("user-a", Some(1)),
                "{text}"
            );
            // The other hymnal's operator gets theirs.
            let results =
                resolve_queries(&db, "user-b", None, &[title(text, cued)], &mut cd).results;
            assert_eq!(
                (results[0].hymnal_slug.as_str(), results[0].number),
                ("user-b", Some(9)),
                "{text}"
            );
        }
    }

    /// The operator's copy of a song is found even when other hymnals' songs fill the
    /// full-text top five: it is titled by another name, its first line is what was said.
    #[test]
    fn the_operators_copy_is_found_past_the_full_text_top_five() {
        let (db, _b, _u) = make_db();
        let others: Vec<_> = (1..=6)
            .map(|n| {
                song(
                    n,
                    &format!("Come, We That Love the Lord {n}"),
                    "Come, we that love the Lord, and let our joys be known",
                )
            })
            .collect();
        install(&db, "user-b", "Second Hymnal", &others);
        install(
            &db,
            "user-b2",
            "Third Hymnal",
            &[song(
                9,
                "Come, We That Love the Lord",
                "Come, we that love the Lord, and let our joys be known",
            )],
        );
        install(
            &db,
            "user-a",
            "First Hymnal",
            &[song(
                422,
                "Marching to Zion",
                "Come, we that love the Lord,",
            )],
        );
        let mut cd = SongCooldown::new();
        let results = resolve_queries(
            &db,
            "user-a",
            None,
            &[title("Come, we that love the Lord", true)],
            &mut cd,
        )
        .results;
        assert_eq!(
            (results[0].hymnal_slug.as_str(), results[0].number),
            ("user-a", Some(422))
        );
    }

    fn title(text: &str, cued: bool) -> hark_detection::SongQuery {
        hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
            text: text.into(),
            cued,
            snippet: String::new(),
            whole: true,
            listed: false,
        })
    }

    #[test]
    fn same_song_needs_one_first_line_to_start_the_other() {
        assert!(same_song(
            "Praise to the Lord, the Almighty,",
            "Praise to the Lord, the Almighty, the King of creation!"
        ));
        assert!(same_song(
            "Amazing grace! How sweet the sound",
            "Amazing grace! how sweet the sound,"
        ));
        assert!(!same_song(
            "Jesus, keep me near the cross",
            "There a precious fountain"
        ));
        assert!(!same_song("O Lord,", "O Lord, my God"));
        assert!(!same_song("", "Holy holy holy"));
    }

    /// The titles for a session are read before its first fragment and kept through the
    /// reset that starts it, so a title said with no cue is heard.
    #[test]
    fn a_session_hears_the_installed_titles_with_no_cue() {
        let (db, _b, _u) = make_db();
        install(
            &db,
            "user-a",
            "First Hymnal",
            &[song(1, "Bringing in the Sheaves", "Sowing in the morning")],
        );
        let titles = db.song_titles().unwrap();
        assert!(titles.iter().any(|t| t == "Bringing in the Sheaves"));
        let index = std::sync::Arc::new(hark_detection::songs::TitleIndex::new(&titles));
        let mut spotter = SessionSpotter::new();
        assert!(spotter.wants_titles(3));
        spotter.set_titles(3, 0, index.clone());
        assert!(!spotter.wants_titles(3));
        let found = spotter.spot(3, "Lift your voices with Bringing in the Sheaves.");
        // No call to sing came before it, so it's a card.
        assert!(
            matches!(&found[..], [hark_detection::SongQuery::Title(t)] if !t.cued && t.whole),
            "{found:?}"
        );
        // The next session reads them again, for a hymnal added in between.
        assert!(spotter.wants_titles(4));
    }

    /// Three hymnals that number their hymns differently, two of them in one family.
    fn install_numbered(db: &BibleDb) {
        let grace = "Amazing grace! how sweet the sound";
        let assurance = "Blessed assurance, Jesus is mine";
        let praise = song(14, "Let Us Praise the Name", "Let us praise the name of the Lord");
        install(db, "user-own", "Our Hymnal", &[praise, song(108, "Amazing Grace", grace)]);
        install(
            db,
            "user-other",
            "Other Hymnal",
            &[song(14, "Amazing Grace", grace), song(26, "Blessed Assurance", assurance)],
        );
    }

    /// What `said` comes to for an operator whose numbers go to `hymnal`: hymnal, title,
    /// confidence and whether it queues, the surest first.
    fn heard(db: &BibleDb, hymnal: &str, said: &str) -> Vec<(String, String, f64, bool)> {
        let index = hark_detection::songs::TitleIndex::new(db.song_titles().unwrap())
            .with_openings(db.song_openings().unwrap());
        let mut spotter = SessionSpotter::new();
        spotter.set_titles(1, 0, std::sync::Arc::new(index));
        let queries = spotter.spot(1, said);
        let named = spotter.named_hymnal();
        let mut cd = SongCooldown::new();
        let mut results = resolve_queries(db, hymnal, named.as_ref(), &queries, &mut cd).results;
        results.sort_by(|a, b| b.confidence.total_cmp(&a.confidence));
        results
            .into_iter()
            .map(|r| (r.hymnal_slug, r.title, r.confidence, r.auto_queued))
            .collect()
    }

    fn hit(slug: &str, title: &str, confidence: f64, queued: bool) -> (String, String, f64, bool) {
        (slug.into(), title.into(), confidence, queued)
    }

    /// The preacher's number is from another hymnal, as the title said with it shows.
    #[test]
    fn a_number_and_title_said_together_find_the_hymn_that_has_both() {
        let (db, _b, _u) = make_db();
        install_numbered(&db);
        for said in [
            "Hymn number fourteen, Amazing Grace.",
            "Let us sing hymn number 14, Amazing Grace.",
            "Hymn 14. Amazing Grace.",
            "Hymn 14, amazing grace.",
            "Hymn 14, that's Amazing Grace.",
            "Amazing Grace, hymn number 14.",
        ] {
            assert_eq!(
                heard(&db, "user-own", said),
                [hit("user-other", "Amazing Grace", 0.95, true)],
                "{said}"
            );
        }
        // It is no surer than the title was when that was the call.
        assert_eq!(
            heard(&db, "user-own", "Let's sing Amazing Grace, hymn 14."),
            [hit("user-other", "Amazing Grace", 0.92, true)]
        );
        // The operator's own hymnal has both, or only one of the two was said.
        for (said, title) in [
            ("Hymn 108, Amazing Grace.", "Amazing Grace"),
            ("Hymn 14, let us praise the name.", "Let Us Praise the Name"),
            ("Hymn 14, let us praise the name of the Lord.", "Let Us Praise the Name"),
            ("Hymn number fourteen.", "Let Us Praise the Name"),
            ("Hymn 14, not Amazing Grace.", "Let Us Praise the Name"),
            ("Hymn 14, amazing grace is ours in Christ.", "Let Us Praise the Name"),
            ("Hymn 14. Praise the Lord!", "Let Us Praise the Name"),
        ] {
            assert_eq!(heard(&db, "user-own", said), [hit("user-own", title, 0.95, true)], "{said}");
        }
    }

    /// No hymnal has both, so one of them was misheard. A title is several words heard right
    /// and a number is one, so the title's card is on top, and neither queues.
    #[test]
    fn a_number_and_title_that_disagree_are_both_only_cards() {
        let (db, _b, _u) = make_db();
        install_numbered(&db);
        for said in ["Hymn 14, Blessed Assurance.", "Let us sing Blessed Assurance, hymn 14."] {
            assert_eq!(
                heard(&db, "user-own", said),
                [
                    hit("user-other", "Blessed Assurance", 0.70, false),
                    hit("user-own", "Let Us Praise the Name", 0.60, false),
                ],
                "{said}"
            );
        }
        // Two hymns, not one hymn said twice.
        assert_eq!(
            heard(&db, "user-own", "We will sing hymn 14 and then Blessed Assurance."),
            [hit("user-own", "Let Us Praise the Name", 0.95, true)]
        );
    }

    /// Numbers match across a family, so the hymn called is the operator's copy of it.
    #[test]
    fn a_title_said_in_english_keeps_the_operators_twi_hymn() {
        let (db, _b, _u) = make_db();
        let twi = [song(108, "Adom Nwanwaso", "Adom nwanwaso a ne nne ye de")];
        let english = [song(108, "Amazing Grace", "Amazing grace! how sweet the sound")];
        install_twi(&db, "user-twi", "Twi Hymnal", "ours", &twi);
        install_twi(&db, "user-english", "English Hymnal", "ours", &english);
        assert_eq!(
            heard(&db, "user-twi", "Hymn 108, Amazing Grace."),
            [hit("user-twi", "Adom Nwanwaso", 0.95, true)]
        );
    }

    /// A call the operator's hymnal can't answer was never a sure one, and it still isn't.
    #[test]
    fn a_title_beside_a_number_the_hymnal_lacks_is_only_a_card() {
        let (db, _b, _u) = make_db();
        install_numbered(&db);
        assert_eq!(
            heard(&db, "user-own", "Hymn 26, Blessed Assurance."),
            [hit("user-other", "Blessed Assurance", 0.75, false)]
        );
        assert_eq!(
            heard(&db, "user-own", "Hymn 90, Blessed Assurance."),
            [hit("user-other", "Blessed Assurance", 0.70, false)]
        );
        assert_eq!(
            heard(&db, "user-own", "Let's sing Blessed Assurance, hymn 26."),
            [hit("user-other", "Blessed Assurance", 0.92, true)],
            "called by its title"
        );
    }

    /// A read that finishes after the next session started is dropped.
    #[test]
    fn titles_read_for_an_old_session_are_dropped() {
        let index =
            |title: &str| std::sync::Arc::new(hark_detection::songs::TitleIndex::new([title]));
        let mut spotter = SessionSpotter::new();
        spotter.spot(4, "Good morning.");
        spotter.set_titles(4, 0, index("Bringing in the Sheaves"));
        spotter.set_titles(3, 0, index("Rock of Ages"));
        assert!(!spotter.wants_titles(4));
        let found = spotter.spot(4, "Lift your voices with Bringing in the Sheaves.");
        assert!(
            matches!(&found[..], [hark_detection::SongQuery::Title(_)]),
            "{found:?}"
        );
    }

    #[test]
    fn titles_read_for_the_next_session_wait_for_it() {
        let index =
            |title: &str| std::sync::Arc::new(hark_detection::songs::TitleIndex::new([title]));
        let mut spotter = SessionSpotter::new();
        spotter.spot(4, "Good morning.");
        spotter.set_titles(4, 0, index("Bringing in the Sheaves"));
        spotter.set_titles(5, 0, index("Rock of Ages"));
        assert!(spotter.spot(4, "The organ carries Rock of Ages.").is_empty());
        assert_eq!(spotter.spot(5, "The organ carries Rock of Ages.").len(), 1);
    }

    // ── hymnals turned off ──────────────────────────────────────────────

    /// The page may say which are off before the library has opened, so they are kept for it.
    #[test]
    fn a_hymnal_turned_off_is_off_now_and_in_a_library_that_opens_later() {
        let hark = crate::test_app::Hark::new();
        let state = hark.app.state::<std::sync::Mutex<crate::state::AppState>>();
        let (db, _b, _u) = make_db();
        let songs = db.song_titles().unwrap().len();
        lock_or_recover(&state).bible_db = Some(std::sync::Arc::new(db));
        for (slugs, left) in [(vec!["sda"], 0), (vec![], songs)] {
            hark.ask("set_hymnals_off", serde_json::json!({ "slugs": slugs })).unwrap();
            let state = lock_or_recover(&state);
            assert_eq!(state.hymnals_off, slugs);
            assert_eq!(state.bible_db.as_ref().unwrap().song_titles().unwrap().len(), left);
        }
    }

    fn off(db: &BibleDb, slugs: &[&str]) {
        db.set_hymnals_off(&slugs.iter().map(ToString::to_string).collect::<Vec<_>>());
    }

    const NOTHING: [&str; 0] = [];

    fn slugs(results: &[SongDetectionResult]) -> Vec<&str> {
        results.iter().map(|r| r.hymnal_slug.as_str()).collect()
    }

    fn cued_title(text: &str) -> Vec<hark_detection::SongQuery> {
        vec![hark_detection::SongQuery::Title(
            hark_detection::TitleCandidate {
                text: text.into(),
                cued: true,
                snippet: String::new(),
                whole: true,
                listed: false,
            },
        )]
    }

    #[test]
    fn with_the_number_hymnal_off_numbers_go_to_the_first_hymnal_still_on() {
        let (db, _b, _u) = make_db();
        install(
            &db,
            "user-a",
            "First Hymnal",
            &[song(1, "First One", "first one")],
        );
        install(
            &db,
            "user-b",
            "Second Hymnal",
            &[song(1, "Second One", "second one")],
        );
        off(&db, &["sda", "user-a"]);
        let mut cd = SongCooldown::new();
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", None, &number(1), &mut cd);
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
        install(
            &db,
            "user-a",
            "First Hymnal",
            &[song(15, "First Fifteen", "first fifteen")],
        );
        install_twi(
            &db,
            "sda-twi",
            "SDA Hymnal (Twi)",
            "sda",
            &[song(15, "Twi Fifteen", "twi fifteen")],
        );
        off(&db, &["sda"]);
        let mut cd = SongCooldown::new();
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", None, &number(15), &mut cd);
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
            let Resolved {
                results, missing, ..
            } = resolve_queries(&db, "sda", named("mhb"), &queries, &mut cd);
            assert_eq!(slugs(&results), NOTHING);
            assert_eq!(missing, None);
        }
        drop(db);
    }

    #[test]
    fn a_number_said_with_a_hymnal_that_is_off_says_it_is_off() {
        let (db, _b, _u) = make_db();
        install(
            &db,
            "pcg",
            "Presbyterian Hymnal",
            &[song(1, "Nyame Ye", "Nyame ye ohene")],
        );
        off(&db, &["pcg"]);
        let mut cd = SongCooldown::new();
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", named("pcg"), &number(1), &mut cd);
        assert_eq!(slugs(&results), NOTHING);
        assert_eq!(
            missing,
            Some(HymnalMissing::numbered(
                "Presbyterian Hymnal",
                1,
                Lacks::Off
            ))
        );
        // A hymnal that isn't there at all is still missing, not off.
        let missing = resolve_queries(&db, "sda", named("mhb"), &number(1), &mut cd).missing;
        assert_eq!(
            missing,
            Some(HymnalMissing::numbered(
                "Methodist Hymn Book",
                1,
                Lacks::Hymnal
            ))
        );
        drop(db);
    }

    #[test]
    fn a_twi_number_with_the_familys_twi_hymnal_off_says_it_is_off() {
        let (db, _b, _u) = make_db();
        install_twi(
            &db,
            "sda-twi",
            "SDA Hymnal (Twi)",
            "sda",
            &[song(41, "Sda Twi", "sda twi")],
        );
        install_twi(
            &db,
            "pcg-twi",
            "Presbyterian Hymnal (Twi)",
            "pcg",
            &[song(41, "Pcg Twi", "pcg twi")],
        );
        off(&db, &["sda-twi"]);
        let mut cd = SongCooldown::new();
        let twi = named("twi");
        // The only Twi hymnal on is the one numbers go to.
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", twi, &number(41), &mut cd);
        assert_eq!(missing, None);
        assert_eq!(results[0].hymnal_slug, "pcg-twi");
        off(&db, &["sda-twi", "pcg-twi"]);
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", twi, &number(41), &mut cd);
        assert_eq!(slugs(&results), NOTHING);
        assert_eq!(
            missing,
            Some(HymnalMissing::numbered("SDA Hymnal (Twi)", 41, Lacks::Off))
        );
        drop(db);
    }

    #[test]
    fn a_code_from_a_hymnal_that_is_off_says_it_is_off() {
        let (db, _b, _u) = make_db();
        install_twi(
            &db,
            "sda-twi",
            "SDA Hymnal (Twi)",
            "sda",
            &[coded("N31 \u{b7} Thirty One")],
        );
        off(&db, &["sda-twi"]);
        let mut cd = SongCooldown::new();
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", None, &code("N31", true), &mut cd);
        assert_eq!(slugs(&results), NOTHING);
        assert_eq!(
            missing,
            Some(HymnalMissing::coded("SDA Hymnal (Twi)", "N31", Lacks::Off))
        );
        drop(db);
    }

    #[test]
    fn a_title_from_a_hymnal_that_is_off_is_not_heard() {
        let (db, _b, _u) = make_db();
        install(
            &db,
            "user-a",
            "First Hymnal",
            &[song(1, "Bringing in the Sheaves", "Sowing in the morning")],
        );
        let mut cd = SongCooldown::new();
        let results = resolve_queries(
            &db,
            "sda",
            None,
            &cued_title("Bringing in the Sheaves"),
            &mut cd,
        )
        .results;
        assert_eq!(results.len(), 1);
        off(&db, &["user-a"]);
        let results = resolve_queries(
            &db,
            "sda",
            None,
            &cued_title("Bringing in the Sheaves"),
            &mut cd,
        )
        .results;
        assert_eq!(slugs(&results), NOTHING);
        assert!(!db
            .song_titles()
            .unwrap()
            .iter()
            .any(|t| t == "Bringing in the Sheaves"));
        drop(db);
    }

    /// A hymnal turned on or off mid-session has the titles read again, and a read that
    /// started before the switch is dropped.
    #[test]
    fn a_running_session_reads_the_titles_again_after_a_switch() {
        let index =
            |title: &str| std::sync::Arc::new(hark_detection::songs::TitleIndex::new([title]));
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
        assert!(
            matches!(&found[..], [hark_detection::SongQuery::Title(_)]),
            "{found:?}"
        );
        // A switch survives the reset that starts the next session.
        spotter.forget_titles();
        spotter.spot(5, "Good morning.");
        assert_eq!(spotter.switches(), before + 2);
    }

    /// The quote search skips a sentence that is only a title or first line of this session.
    #[test]
    fn a_sentence_that_is_only_a_title_names_a_song() {
        let index = hark_detection::songs::TitleIndex::new(["Amazing Grace"])
            .with_openings([("", "Come, we that love the Lord,")]);
        let mut spotter = SessionSpotter::new();
        spotter.spot(5, "Good morning.");
        assert!(
            !spotter.names_song(5, "Amazing grace."),
            "no titles read yet"
        );
        spotter.set_titles(5, spotter.switches(), std::sync::Arc::new(index));
        for text in [
            "Amazing grace.",
            "amazing grace",
            "Amazing Grace!",
            "Come, we that love the Lord.",
        ] {
            assert!(spotter.names_song(5, text), "{text}");
        }
        for text in [
            "Amazing grace, how can it be?",
            "His amazing grace.",
            "Grace.",
        ] {
            assert!(!spotter.names_song(5, text), "{text}");
        }
        assert!(!spotter.names_song(6, "Amazing grace."), "another session");
        spotter.forget_titles();
        assert!(
            !spotter.names_song(5, "Amazing grace."),
            "titles from before a hymnal switch"
        );
    }

    /// A hymnal the operator added themselves has a `user-` slug, so it is found by its name.
    #[test]
    fn a_user_hymnal_is_found_by_its_name() {
        let (db, _b, _u) = make_db();
        install(
            &db,
            "user-1234",
            "Methodist Hymn Book",
            &[song(2, "O For A Thousand", "O for a thousand tongues")],
        );
        let mut cd = SongCooldown::new();
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", named("mhb"), &number(2), &mut cd);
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
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", named("mhb"), &number(1), &mut cd);
        assert!(results.is_empty(), "no hymn from another hymnal");
        assert_eq!(
            missing,
            Some(HymnalMissing::numbered(
                "Methodist Hymn Book",
                1,
                Lacks::Hymnal
            ))
        );
        // "Next Sunday we will sing MHB 1." is only a card, so nobody is told.
        let card = hark_detection::SongQuery::HymnCard {
            number: 1,
            snippet: "MHB 1".into(),
        };
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", named("mhb"), &[card], &mut cd);
        assert!(results.is_empty());
        assert_eq!(missing, None);
    }

    /// A book Hark has no entry for is read from the words said, and found by them.
    #[test]
    fn a_book_named_aloud_resolves_in_the_installed_one_with_its_name_or_is_reported() {
        let (db, _b, _u) = make_db();
        let ga = hark_detection::hymnal_named("Turn to the Ga hymn book, number 1.");
        let mut cd = SongCooldown::new();
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", ga.as_ref(), &number(1), &mut cd);
        assert!(results.is_empty(), "never SDA hymn 1");
        assert_eq!(
            missing,
            Some(HymnalMissing::numbered("Ga hymn book", 1, Lacks::Hymnal))
        );
        install(&db, "user-55", "Ga Hymnal", &[song(1, "Ga One", "ga one")]);
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", ga.as_ref(), &number(1), &mut cd);
        assert_eq!(missing, None);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].hymnal_slug, "user-55");
        drop(db);
    }

    #[test]
    fn a_call_for_a_number_the_hymnal_does_not_have_says_so() {
        let (db, _b, _u) = make_db();
        install(
            &db,
            "pcg",
            "Presbyterian Hymnal",
            &[song(5, "Five", "five")],
        );
        let mut cd = SongCooldown::new();
        let Resolved {
            results,
            missing,
            unread,
        } = resolve_queries(&db, "sda", named("pcg"), &number(1), &mut cd);
        assert!(results.is_empty());
        assert_eq!(
            missing,
            Some(HymnalMissing::numbered(
                "Presbyterian Hymnal",
                1,
                Lacks::Song
            ))
        );
        assert!(!unread);
        // With no hymnal named, it is the one plain numbers go to.
        let missing = resolve_queries(&db, "sda", None, &number(999), &mut cd).missing;
        assert_eq!(
            missing,
            Some(HymnalMissing::numbered("SDA Hymnal", 999, Lacks::Song))
        );
        // A card may be half of a number, so it says nothing.
        let card = hark_detection::SongQuery::HymnCard {
            number: 999,
            snippet: "hymn 999".into(),
        };
        let Resolved {
            results, missing, ..
        } = resolve_queries(&db, "sda", None, &[card], &mut cd);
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
            .map(|n| {
                song(
                    n,
                    &format!("Glory Be To God On High {n}"),
                    &"be the glory to god ".repeat(4),
                )
            })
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
                listed: false,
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
        install(
            &db,
            "user-rock",
            "Rock Songs",
            &[song(
                1,
                "Rock of Ages, Cleft for Me",
                "rock of ages cleft for me",
            )],
        );
        let whole = |text: &str| {
            let query = hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
                text: text.to_string(),
                cued: false,
                snippet: text.to_string(),
                whole: true,
                listed: false,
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

    /// A title a sermon only sounds like is found for Heard today, marked so no card opens,
    /// and never queued, even in automatic. Said nearly right on its own it is a title.
    #[test]
    fn a_title_only_sounded_like_is_listed_and_never_queued() {
        let (db, _b, _u) = make_db();
        install(&db, "user-c", "Carols", &[song(4, "Hark! the Herald Angels Sing", "Hark! the herald angels sing,")]);
        for (listed, confidence, source) in [(true, SIMILAR, "similar"), (false, 0.70, "title")] {
            let query = hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
                text: "Hark! the Herald Angels Sing".to_string(),
                cued: false,
                snippet: "hark thou herald angel sing".to_string(),
                whole: true,
                listed,
            });
            let mut cd = SongCooldown::new();
            let results = resolve_queries(&db, "sda", None, &[query], &mut cd).results;
            assert_eq!(results.len(), 1);
            assert_eq!((results[0].number, results[0].source.as_str()), (Some(4), source));
            assert!((results[0].confidence - confidence).abs() < 1e-9, "{}", results[0].confidence);
            assert!(!results[0].auto_queued);
        }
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
            listed: false,
        });
        let mut cd = SongCooldown::new();
        for (named, queries) in [
            (None, number(1)),
            (named("pcg"), number(1)),
            (None, code("N31", true)),
            (None, vec![title]),
        ] {
            let Resolved {
                results,
                missing,
                unread,
            } = resolve_queries(&db, "sda", named, &queries, &mut cd);
            assert!(results.is_empty(), "{queries:?}");
            assert_eq!(missing, None, "{queries:?}");
            assert!(unread, "{queries:?}");
        }
        db.set_hymnals_off(&["sda".to_string()]);
        assert!(resolve_queries(&db, "sda", None, &number(1), &mut cd).unread);
        // A chosen hymnal that is gone is no hymnal with a gap in it.
        let (db, _b, _u) = make_db();
        let Resolved {
            missing, unread, ..
        } = resolve_queries(&db, "user-gone", None, &number(1), &mut cd);
        assert_eq!((missing, unread), (None, true));
        drop(db);
    }

    /// The Nkekaho songs keep their code in the title, "N1 · Awake My Soul", and nobody
    /// says the code with the words.
    #[test]
    fn a_coded_song_is_heard_by_its_title_alone() {
        let (db, _b, _u) = make_db();
        install(
            &db,
            "sda-twi-nkekaho",
            "Nkekaho (SDA Twi)",
            &[coded("N1 \u{b7} Awake My Soul")],
        );
        let title = hark_detection::SongQuery::Title(hark_detection::TitleCandidate {
            text: "Awake my soul".to_string(),
            cued: false,
            snippet: "Awake my soul.".to_string(),
            whole: true,
            listed: false,
        });
        let mut cd = SongCooldown::new();
        let results = resolve_queries(&db, "sda", None, &[title], &mut cd).results;
        let found: Vec<_> = results
            .iter()
            .map(|r| (r.title.as_str(), r.auto_queued))
            .collect();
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
        let hits = db
            .search_songs("praise the eternal shepherd king", None, 5)
            .unwrap();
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
                listed: false,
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

#[test]
fn either_apostrophe_stays_inside_a_word_and_goes_from_its_ends() {
    assert_eq!(
        tokenize("\u{2018}Tis there\u{2019}ll be 'joy' or \u{2019}peace\u{2019}"),
        ["tis", "there'll", "be", "joy", "or", "peace"]
    );
    assert_eq!(tokenize("There'll"), tokenize("There\u{2019}ll"));
}
