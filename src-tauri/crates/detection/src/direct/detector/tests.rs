use super::cues::reading_order;
use super::whole_chapters::{CHAPTER_WAIT, SURE_CHAPTER};
use super::*;

#[test]
fn test_basic_reference() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Jesus said in John 3:16 that God loved the world");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "John");
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 16);
}

#[test]
fn test_spoken_reference() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("David in Psalm thirty two verse one now says");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "Psalms");
    assert_eq!(results[0].verse_ref.chapter, 32);
    assert_eq!(results[0].verse_ref.verse_start, 1);
}

#[test]
fn test_verse_range() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Let's read Romans 8:28-30 together");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "Romans");
    assert_eq!(results[0].verse_ref.chapter, 8);
    assert_eq!(results[0].verse_ref.verse_start, 28);
    assert_eq!(results[0].verse_ref.verse_end, Some(30));
}

#[test]
fn test_numbered_book() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Paul wrote in 1 Corinthians 13:4 about love");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "1 Corinthians");
    assert_eq!(results[0].verse_ref.chapter, 13);
    assert_eq!(results[0].verse_ref.verse_start, 4);
}

#[test]
fn spoken_corrections_preserve_the_uncorrected_part() {
    for (text, expected) in [
        ("Genesis verse five sorry chapter three", (3, 5)),
        ("Genesis verse five chapter three rather", (3, 5)),
        (
            "Genesis chapter three verse five I mean chapter four verse seven",
            (4, 7),
        ),
    ] {
        let results = DirectDetector::new().detect(text);
        assert_eq!(results.len(), 1, "{text}");
        let verse = &results[0].verse_ref;
        assert_eq!((verse.chapter, verse.verse_start), expected, "{text}");
    }
}

#[test]
fn a_chapter_correction_does_not_fabricate_a_verse() {
    let mut detector = DirectDetector::new();
    assert!(detector
        .detect("Romans chapter eight sorry chapter twelve")
        .is_empty());
    let results = detector.detect("Verse two");
    assert_eq!(results.len(), 1);
    assert_eq!(
        (
            results[0].verse_ref.chapter,
            results[0].verse_ref.verse_start
        ),
        (12, 2)
    );
}

#[test]
fn test_chapter_only_held_as_incomplete() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Genesis 3 is about the fall of man");
    assert!(results.is_empty()); // No emission
    assert!(detector.anchor.is_some()); // Held for refinement
    let inc = detector.anchor.as_ref().unwrap();
    assert_eq!(inc.book.name, "Genesis");
    assert_eq!(inc.phase.chapter(), Some(3));
}

#[test]
fn test_chapter_only_no_duplicate_on_repeat() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Genesis 3");
    assert!(results.is_empty());
    assert!(detector.anchor.is_some());

    let results = detector.detect("Genesis 3");
    assert!(results.is_empty());
    assert!(detector.anchor.is_some());
}

#[test]
fn test_incomplete_ref_completed_by_verse() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Genesis 3");
    assert!(results.is_empty());
    assert!(detector.anchor.is_some());

    let results = detector.detect("verse 15");
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].verse_ref.book_name, "Genesis");
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 15);
    assert!(!results[0].is_chapter_only);
    assert_eq!(detector.anchor.unwrap().phase, Phase::Confirmed(3));
}

#[test]
fn test_new_book_supersedes_incomplete() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Genesis 3");
    assert!(results.is_empty()); // chapter-only, not emitted
    assert!(detector.anchor.is_some());

    // "John 1" with no cue is a person as likely as a book, so it is not offered, and
    // Genesis 3, which no verse followed, goes out.
    let results = detector.detect("let's look at John 1");
    assert_eq!(results.len(), 1);
    assert!(results[0].is_chapter_only);
    assert_eq!(results[0].verse_ref.book_name, "Genesis");
    let inc = detector.anchor.as_ref().unwrap();
    assert_eq!(inc.book.name, "John");
}

#[test]
fn test_abandoned_partial_no_stale_state() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Genesis 3");
    assert!(results.is_empty()); // chapter-only, not emitted
    assert!(detector.anchor.is_some());

    // Backdate the pending reference past the timeout.
    let long_ago = Instant::now().checked_sub(Duration::from_secs(20)).unwrap();
    detector.anchor.as_mut().unwrap().at = long_ago;
    detector.pending_chapter.as_mut().unwrap().1 = long_ago;

    let results = detector.detect("something unrelated");
    assert!(results.is_empty());
    assert!(detector.anchor.is_none());
}

#[test]
fn test_previous_verse_command() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("John 3:16");
    assert!(!results.is_empty());

    let results = detector.detect("can you show me the last verse");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "John");
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 16);
}

#[test]
fn test_previous_verse_no_history() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("go back to that verse");
    assert!(results.is_empty());
}

#[test]
fn test_no_reference() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("The weather is nice today");
    assert!(results.is_empty());
}

#[test]
fn test_spoken_chapter_verse_keywords() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Isaiah chapter fifty three verse five");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "Isaiah");
    assert_eq!(results[0].verse_ref.chapter, 53);
    assert_eq!(results[0].verse_ref.verse_start, 5);
}

#[test]
fn test_multiple_references() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Compare John 3:16 with Romans 5:8 for understanding God's love");
    assert_eq!(results.len(), 2);
    assert_eq!(results[0].verse_ref.book_name, "John");
    assert_eq!(results[1].verse_ref.book_name, "Romans");
}

#[test]
fn test_confidence_range() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("John 3:16");
    assert!(!results.is_empty());
    assert!(results[0].confidence >= 0.90);
    assert!(results[0].confidence <= 1.0);
}

#[test]
fn test_detection_source() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("John 3:16");
    assert!(!results.is_empty());
    assert!(matches!(
        results[0].source,
        DetectionSource::DirectReference
    ));
}

#[test]
fn test_clean_transcript() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Please open your bibles to Ephesians chapter 6 verse 10");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "Ephesians");
}

#[test]
fn test_clean_transcript_lets_turn_to() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Let's turn to Romans 8:28 and read together");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "Romans");
    assert_eq!(results[0].verse_ref.chapter, 8);
    assert_eq!(results[0].verse_ref.verse_start, 28);
}

#[test]
fn test_clean_transcript_the_bible_says_in() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("The bible says in John 3:16 that God loved the world");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "John");
}

#[test]
fn test_clean_transcript_look_at() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Now look at Genesis 1:1 for the beginning");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "Genesis");
}

#[test]
fn test_fuzzy_fallback_filipians() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Filipians chapter 4 verse 13");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "Philippians");
    assert_eq!(results[0].verse_ref.chapter, 4);
    assert_eq!(results[0].verse_ref.verse_start, 13);
}

#[test]
fn test_fuzzy_match_confidence_is_discounted() {
    let mut detector = DirectDetector::new();
    // "Filipians" is more than one edit away, so it stays below 0.80.
    let results = detector.detect("Filipians chapter 4 verse 13");
    assert!(!results.is_empty());
    assert!(
        results[0].confidence < 0.80,
        "fuzzy d>=2 must not reach auto-queue, got {}",
        results[0].confidence
    );
}

#[test]
fn test_exact_match_confidence_unchanged() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("John 3:16");
    assert!(results[0].confidence >= 0.90);
}

// Translation commands

#[test]
fn test_translation_command_basic_niv() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("give me niv"),
        Some("NIV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("read in niv"),
        Some("NIV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("switch to niv"),
        Some("NIV".to_string())
    );
}

#[test]
fn test_translation_command_natural_language() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("can i have it in amplified"),
        Some("AMP".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("can i have that in amplified version"),
        Some("AMP".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("can i have it in esv"),
        Some("ESV".to_string())
    );
}

#[test]
fn test_translation_command_full_names() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("new international version"),
        Some("NIV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("king james version"),
        Some("KJV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("english standard version"),
        Some("ESV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("amplified bible"),
        Some("AMP".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("new living translation"),
        Some("NLT".to_string())
    );
}

#[test]
fn test_translation_command_bare_abbreviations() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("niv"),
        Some("NIV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("esv"),
        Some("ESV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("kjv"),
        Some("KJV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("amp"),
        Some("AMP".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("nasb"),
        Some("NASB".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("nkjv"),
        Some("NKJV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("nlt"),
        Some("NLT".to_string())
    );
}

#[test]
fn test_translation_command_in_sentence() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("show me genesis 3:16 in the amplified"),
        Some("AMP".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("read john 3:16 in niv"),
        Some("NIV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("i want to read that in the message"),
        Some("MSG".to_string())
    );
}

#[test]
fn test_translation_command_message_bible() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("give me the message"),
        Some("MSG".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("read in the message"),
        Some("MSG".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("switch to message"),
        Some("MSG".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("message version"),
        Some("MSG".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("message bible"),
        Some("MSG".to_string())
    );
}

#[test]
fn test_translation_command_csb_hcsb() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("give me csb"),
        Some("CSB".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("christian standard bible"),
        Some("CSB".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("give me hcsb"),
        Some("HCSB".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("holman christian standard"),
        Some("HCSB".to_string())
    );
}

#[test]
fn test_translation_command_revised_standard() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("give me rsv"),
        Some("RSV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("revised standard version"),
        Some("RSV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("give me nrsv"),
        Some("NRSV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("new revised standard"),
        Some("NRSV".to_string())
    );
}

#[test]
fn test_translation_command_good_news() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("give me gnt"),
        Some("GNT".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("give me gnb"),
        Some("GNT".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("good news translation"),
        Some("GNT".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("good news bible"),
        Some("GNT".to_string())
    );
}

#[test]
fn test_translation_command_net_cev() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("give me net"),
        Some("NET".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("new english translation"),
        Some("NET".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("give me cev"),
        Some("CEV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("contemporary english version"),
        Some("CEV".to_string())
    );
}

#[test]
fn test_translation_command_non_english() {
    let detector = DirectDetector::new();
    // Spanish
    assert_eq!(
        detector.detect_translation_command("give me spanish"),
        Some("SpaRV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("read in reina valera"),
        Some("SpaRV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("in spanish"),
        Some("SpaRV".to_string())
    );

    // French
    assert_eq!(
        detector.detect_translation_command("give me french"),
        Some("FreJND".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("read in french"),
        Some("FreJND".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("darby french"),
        Some("FreJND".to_string())
    );

    // Portuguese
    assert_eq!(
        detector.detect_translation_command("give me portuguese"),
        Some("PorBLivre".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("biblia livre"),
        Some("PorBLivre".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("in portuguese"),
        Some("PorBLivre".to_string())
    );
}

#[test]
fn test_translation_command_case_insensitive() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("GIVE ME NIV"),
        Some("NIV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("Give Me Amplified"),
        Some("AMP".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("CAN I HAVE IT IN ESV"),
        Some("ESV".to_string())
    );
}

#[test]
fn test_translation_command_show_me_variations() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("show me niv"),
        Some("NIV".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("show me amplified"),
        Some("AMP".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("show me the message"),
        Some("MSG".to_string())
    );
}

#[test]
fn test_translation_command_no_match() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector.detect_translation_command("genesis 3 verse 16"),
        None
    );
    assert_eq!(
        detector.detect_translation_command("the weather is nice"),
        None
    );
    assert_eq!(
        detector.detect_translation_command("tell me about the bible"),
        None
    );
}

#[test]
fn test_translation_command_partial_match() {
    let detector = DirectDetector::new();
    assert_eq!(
        detector
            .detect_translation_command("i would like to read that in amplified version please"),
        Some("AMP".to_string())
    );
    assert_eq!(
        detector.detect_translation_command("could you show me that verse in the niv translation"),
        Some("NIV".to_string())
    );
}

// References split across fragments

#[test]
fn test_cross_segment_acts_3_22() {
    // Taken from a real transcript.
    let mut detector = DirectDetector::new();

    // "Turn to" licenses the ambiguous "Acts".
    let results = detector.detect("God had put in his mouth. Turn to Acts");
    assert!(results.is_empty());
    assert!(detector.anchor.is_some());
    let inc = detector.anchor.as_ref().unwrap();
    assert_eq!(inc.book.name, "Acts");
    assert_eq!(inc.phase, Phase::Book);

    let results = detector.detect("chapter three, and I'm reading from verse");
    assert!(results.is_empty()); // still waiting for the verse
    assert!(detector.anchor.is_some());
    let inc = detector.anchor.as_ref().unwrap();
    assert_eq!(inc.phase.chapter(), Some(3));
    assert_eq!(inc.phase, Phase::VerseValue(3));

    let results = detector.detect("22. Acts three, for Moses truly");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "Acts");
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 22);
}

#[test]
fn test_cross_segment_chapter_and_verse_combined() {
    let mut detector = DirectDetector::new();

    let results = detector.detect("turn to Acts");
    assert!(results.is_empty());

    let results = detector.detect("chapter 3 verse 22");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "Acts");
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 22);
}

#[test]
fn test_bare_number_as_chapter_after_book_only() {
    let mut detector = DirectDetector::new();

    let results = detector.detect("turn to Acts");
    assert!(results.is_empty());
    assert_eq!(detector.anchor.unwrap().phase, Phase::Book);

    let results = detector.detect("3");
    assert!(results.is_empty());
    let inc = detector.anchor.as_ref().unwrap();
    assert_eq!(inc.phase.chapter(), Some(3));

    let results = detector.detect("22");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 22);
}

#[test]
fn test_verse_keyword_anywhere_in_text() {
    let mut detector = DirectDetector::new();

    let results = detector.detect("Genesis 3");
    assert!(results.is_empty());

    let results = detector.detect("and I'm reading from verse 15");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 15);
}

// Ambiguous book names need a cue

#[test]
fn test_bare_ambiguous_book_does_not_prime() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("these were truly random acts");
    assert!(results.is_empty());
    assert!(detector.anchor.is_none(), "bare 'acts' must not prime");
}

#[test]
fn test_word_boundary_cue_matching() {
    let mut detector = DirectDetector::new();
    // "return to" must not match the cue "turn to".
    detector.detect("we must return to Job");
    assert!(detector.anchor.is_none());
}

#[test]
fn test_weak_phrase_does_not_license_ambiguous_book() {
    // In "look at John, our brother" John is a person. A later bare
    // "verse 5" must not become John 1:5 on the screen.
    let mut detector = DirectDetector::new();
    detector.detect("look at John");
    assert!(detector.anchor.is_none(), "'look at' must not license");
    let results = detector.detect("verse 5");
    assert!(results.is_empty());
}

#[test]
fn test_cue_only_licenses_adjacent_book() {
    // A strong cue far from the ambiguous word must not license it.
    let mut detector = DirectDetector::new();
    detector.detect("turn to the scriptures for these random acts");
    assert!(
        detector.anchor.is_none(),
        "non-adjacent cue must not license"
    );
}

#[test]
fn test_strong_cue_adjacent_book_primes() {
    let mut detector = DirectDetector::new();
    detector.detect("turn to Acts");
    assert!(
        detector.anchor.is_some(),
        "adjacent strong cue must license"
    );
}

#[test]
fn test_spoken_number_counts_as_explicit_chapter() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Numbers six");
    assert!(results.is_empty()); // chapter-only, held
    assert!(detector.anchor.is_some(), "spoken chapter must license");
    let results = detector.detect("verse 24");
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].verse_ref.book_name, "Numbers");
    assert_eq!(results[0].verse_ref.chapter, 6);
    assert_eq!(results[0].verse_ref.verse_start, 24);
}

// UTF-8 safety. Multilingual STT emits multibyte characters. A panic in
// detect() poisons the shared detector mutex and stops live detection for
// the rest of the session.

#[test]
fn test_multibyte_before_reference_no_panic() {
    // 15 two-byte chars put the snippet start, 30 bytes back, mid-char.
    let mut detector = DirectDetector::new();
    let prefix = "ñ".repeat(15);
    let results = detector.detect(&format!("{prefix} John 3:16"));
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "John");
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 16);
}

#[test]
fn test_multibyte_after_reference_no_panic() {
    // Multibyte chars put the snippet end, 30 bytes on, mid-char.
    let mut detector = DirectDetector::new();
    let suffix = "ñ".repeat(20);
    let results = detector.detect(&format!("John 3:16 x{suffix}"));
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "John");
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 16);
}

#[test]
fn test_lowercase_shrinking_chars_no_panic() {
    // 'ẞ' is 3 bytes and lowercases to the 2-byte 'ß', so offsets from a
    // lowercased copy don't line up with the original.
    let mut detector = DirectDetector::new();
    let results = detector.detect("ẞẞẞ John 3:16");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "John");
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 16);
}

#[test]
fn test_multibyte_filler_phrase_no_panic() {
    // Filler-phrase removal must not index the original string with
    // positions found in its lowercased copy.
    let mut detector = DirectDetector::new();
    let results = detector.detect("ẞẞẞ the bible says in John 3:16");
    assert!(!results.is_empty());
    assert_eq!(results[0].verse_ref.book_name, "John");
    assert_eq!(results[0].verse_ref.chapter, 3);
    assert_eq!(results[0].verse_ref.verse_start, 16);
}

#[test]
fn test_d1_fuzzy_revelations_auto_queues() {
    // "Revelations" is one edit from "Revelation". It must score exactly
    // CONFIDENCE_FUZZY_D1, which is above the 0.80 auto-queue threshold.
    let mut detector = DirectDetector::new();
    let results = detector.detect("Revelations 21:1");
    assert!(
        !results.is_empty(),
        "expected a detection for Revelations 21:1"
    );
    assert_eq!(results[0].verse_ref.book_name, "Revelation");
    assert_eq!(results[0].verse_ref.chapter, 21);
    assert_eq!(results[0].verse_ref.verse_start, 1);
    assert!(
        (results[0].confidence - CONFIDENCE_FUZZY_D1).abs() < f64::EPSILON,
        "d=1 must yield exactly {CONFIDENCE_FUZZY_D1}, got {}",
        results[0].confidence
    );
}

// Epistle families and ordinals

#[test]
fn test_family_resolves_from_context() {
    let mut detector = DirectDetector::new();
    detector.detect("second Corinthians chapter 5");
    let results = detector.detect("Corinthians 5 17");
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].verse_ref.book_name, "2 Corinthians");
    assert_eq!(
        (
            results[0].verse_ref.chapter,
            results[0].verse_ref.verse_start
        ),
        (5, 17)
    );
}

#[test]
fn test_family_without_evidence_is_dropped() {
    let mut detector = DirectDetector::new();
    let results = detector.detect("Corinthians 5 17 is a favorite");
    assert!(results.is_empty());
}

#[test]
fn test_ordinal_split_across_fragments() {
    let mut detector = DirectDetector::new();
    assert!(detector.detect("turn with me to second").is_empty());
    let results = detector.detect("Corinthians 5 17");
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].verse_ref.book_name, "2 Corinthians");
}

#[test]
fn test_trailing_digit_does_not_arm_ordinal() {
    let mut detector = DirectDetector::new();
    detector.detect("the meeting is at 2");
    assert!(detector.pending_ordinal.is_none());
}

#[test]
fn test_bare_family_word_is_dropped_even_with_ordinal() {
    let mut detector = DirectDetector::new();
    detector.detect("turn with me to second");
    let results = detector.detect("Peter");
    assert!(results.is_empty());
    assert!(detector.anchor.is_none(), "bare family word must not prime");
}

#[test]
fn test_emitted_reference_consumes_pending_ordinal() {
    let mut detector = DirectDetector::new();
    detector.detect("turn with me to second");
    let results = detector.detect("John 3:16");
    assert_eq!(results.len(), 1);
    assert!(detector.pending_ordinal.is_none());
}

#[test]
fn test_continuation_completion_consumes_pending_ordinal() {
    let mut detector = DirectDetector::new();
    detector.detect("turn with me to second"); // arms pending_ordinal = 2
    detector.detect("turn to John chapter 3"); // primes incomplete
    let results = detector.detect("verse 16"); // completes John 3:16
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].verse_ref.book_name, "John");
    assert!(
        detector.pending_ordinal.is_none(),
        "continuation emission must consume the pending ordinal"
    );
}

/// Every fragment's detections as "Book C:V" strings with confidence.
/// What each fragment sends. A whole chapter the last one left waiting goes out with it, as
/// a quiet room after it would send it. Held verses wait longer, so they stay held.
fn heard(fragments: &[&str]) -> Vec<Vec<(String, f64)>> {
    let mut detector = DirectDetector::new();
    let named = |found: Detection| {
        let verse = &found.verse_ref;
        let name = format!(
            "{} {}:{}",
            verse.book_name, verse.chapter, verse.verse_start
        );
        (name, found.confidence)
    };
    let mut heard: Vec<Vec<_>> = fragments
        .iter()
        .map(|text| detector.detect(text).into_iter().map(named).collect())
        .collect();
    let quiet = detector.release_held(Instant::now() + CHAPTER_WAIT);
    if let Some(last) = heard.last_mut() {
        last.extend(quiet.into_iter().map(named));
    }
    heard
}

fn refs(fragments: &[&str]) -> Vec<Vec<String>> {
    heard(fragments)
        .into_iter()
        .map(|found| found.into_iter().map(|(name, _)| name).collect())
        .collect()
}

#[test]
fn a_chapter_said_as_an_ordinal_places_the_verse() {
    assert_eq!(
        refs(&["so the eighth chapter of Romans, verse twenty-eight tells us"]),
        [["Romans 8:28"]]
    );
    assert_eq!(
        refs(&["the twenty-third chapter of Psalms verse one"]),
        [["Psalms 23:1"]]
    );
    assert_eq!(refs(&["in chapter 3 of John verse 16"]), [["John 3:16"]]);
    assert_eq!(refs(&["in verse 5 of Romans 8"]), [["Romans 8:5"]]);
}

#[test]
fn a_verse_with_no_chapter_waits_for_one() {
    assert_eq!(refs(&["Romans verse 5"]), [Vec::<String>::new()]);
    assert_eq!(refs(&["Psalm verse 5"]), [Vec::<String>::new()]);
    assert_eq!(refs(&["Jude verse 24"]), [["Jude 1:24"]]);
}

#[test]
fn a_number_after_a_one_chapter_book_is_the_verse() {
    for (said, verse) in [
        ("Jude 24", "Jude 1:24"),
        ("Obadiah 21", "Obadiah 1:21"),
        ("Philemon 25", "Philemon 1:25"),
    ] {
        assert_eq!(refs(&[said]), [[verse]], "{said}");
    }
    assert_eq!(refs(&["Jude 26"]), [Vec::<String>::new()]);
}

#[test]
fn a_verse_of_somewhere_else_does_not_continue_the_last_chapter() {
    assert_eq!(
        refs(&["John 3:16", "in verse 5 of Romans 8"]),
        [vec!["John 3:16".to_owned()], vec!["Romans 8:5".to_owned()]]
    );
    assert_eq!(
        refs(&["John 3:16", "go to verse 5 of the next chapter"]),
        [vec!["John 3:16".to_owned()], vec![]]
    );
    assert_eq!(
        refs(&["John 3:16", "verse 5"]),
        [["John 3:16"], ["John 3:5"]]
    );
}

#[test]
fn a_lone_number_after_a_chapter_is_a_card_not_a_queue() {
    let found = heard(&["turn to John 3", "12."]);
    assert_eq!(found[1].len(), 1);
    assert_eq!(found[1][0].0, "John 3:12");
    assert!(found[1][0].1 < 0.8, "{}", found[1][0].1);
    assert_eq!(
        refs(&["turn to Psalm 119 verse", "one of the things"]),
        [Vec::<String>::new(), vec![]]
    );
}

#[test]
fn the_same_verse_needs_a_live_reference_and_no_new_book() {
    assert_eq!(
        refs(&["John 3:16", "Matthew 5:3 the same verse"]),
        [["John 3:16"], ["Matthew 5:3"]]
    );
    assert_eq!(
        refs(&["so that is the same verse people"]),
        [Vec::<String>::new()]
    );
    let found = heard(&["John 3:16", "go back to that verse"]);
    assert_eq!(found[1].len(), 1);
    assert!(found[1][0].1 < 0.8);
}

#[test]
fn spoken_digits_after_a_chapter_read_as_one_verse() {
    assert_eq!(refs(&["Psalm 119 one oh five"]), [["Psalms 119:105"]]);
}

#[test]
fn a_bible_or_reading_cue_shows_the_chapter() {
    for (said, chapter) in [
        ("turn your Bibles to Judges 6", "Judges 6:1"),
        ("open your Bibles to Luke chapter fifteen", "Luke 15:1"),
        ("the faith chapter, Hebrews 11", "Hebrews 11:1"),
    ] {
        assert_eq!(refs(&[said]), [[chapter]], "{said}");
    }
    // Whisper can split anywhere, so the cue still counts a fragment on, and the verse
    // that follows the chapter replaces it.
    assert_eq!(
        refs(&["let us read from John", "chapter three", "verse sixteen"]),
        [vec![], vec![], vec!["John 3:16".to_owned()]]
    );
    assert_eq!(
        refs(&["let us read from John", "chapter three"])[1],
        ["John 3:1"]
    );
}

#[test]
fn a_near_miss_on_a_one_chapter_book_is_not_heard() {
    assert_eq!(refs(&["June 3 is my birthday"]), [Vec::<String>::new()]);
    assert_eq!(refs(&["Judy 5 came along"]), [Vec::<String>::new()]);
    assert_eq!(refs(&["in Judea 2 men"]), [Vec::<String>::new()]);
}

#[test]
fn a_count_after_a_reference_is_not_a_verse() {
    assert_eq!(refs(&["Romans 8:28 and 3 more things"]), [["Romans 8:28"]]);
    assert_eq!(
        refs(&["Romans 8:28", "and 3 more"]),
        [vec!["Romans 8:28".to_owned()], vec![]]
    );
}

#[test]
fn a_family_name_without_its_number_drops_the_old_book() {
    assert_eq!(
        refs(&["Romans 13:1", "Corinthians chapter 13", "verse 4"]),
        [vec!["Romans 13:1".to_owned()], vec![], vec![]]
    );
}

#[test]
fn a_verse_of_a_song_is_not_a_bible_verse() {
    for line in ["we sang that chorus verse 2", "the second stanza verse 3"] {
        assert_eq!(
            refs(&["Romans 13:1", line]),
            [vec!["Romans 13:1".to_owned()], vec![]],
            "{line}"
        );
    }
    assert_eq!(
        refs(&["John 3", "and in this verse", "5 men went out"]),
        [Vec::<String>::new(), vec![], vec![]]
    );
}

#[test]
fn hyphens_commas_and_compound_ordinals_still_place_the_reference() {
    assert_eq!(refs(&["1-Samuel 3:4"]), [["1 Samuel 3:4"]]);
    assert_eq!(
        refs(&["Ephesians six, ten to eighteen"]),
        [["Ephesians 6:10"]]
    );
    assert_eq!(refs(&["the twenty first chapter of John"]), [["John 21:1"]]);
    assert_eq!(
        refs(&["John chapter", "three, verse sixteen"]),
        [vec![], vec!["John 3:16".to_owned()]]
    );
    // No cue, so the chapter waits for a verse, and "one" is not it.
    assert_eq!(
        refs(&["Psalm 23, one of my favourites"]),
        [Vec::<String>::new()]
    );
}

#[test]
fn a_reading_cue_shows_the_chapter_past_closing_words() {
    assert_eq!(
        refs(&["let's read Psalm ninety one together"]),
        [["Psalms 91:1"]]
    );
    assert_eq!(
        refs(&["we are reading Jonah chapter two this morning"]),
        [["Jonah 2:1"]]
    );
    // Its own sentence, so it is the text. Said in passing it is a card.
    let sure = [("Jonah 2:1".to_owned(), SURE_CHAPTER)];
    assert_eq!(heard(&["Jonah chapter two this morning"]), [sure]);
    let card = [("Jonah 2:1".to_owned(), GUESS)];
    assert_eq!(
        heard(&["we're in the middle of Jonah chapter two this morning"]),
        [card]
    );
}

#[test]
fn a_bare_number_after_a_one_chapter_book_is_a_guess_unless_cued() {
    let said = heard(&["Jude 24 says it plainly"]);
    assert_eq!(said[0].len(), 1);
    assert!(said[0][0].1 <= GUESS, "{said:?}");
    let cued = heard(&["turn to Jude 24"]);
    assert!(cued[0][0].1 > GUESS, "{cued:?}");
    assert_eq!(refs(&["Jude 3 weeks ago we met"]), [Vec::<String>::new()]);
    assert_eq!(refs(&["I find Mark 2 things here"]), [Vec::<String>::new()]);
}

#[test]
fn a_count_after_a_reference_is_not_another_verse() {
    assert_eq!(
        refs(&["John 3:16 and 20 other places say it"]),
        [["John 3:16"]]
    );
}

#[test]
fn a_dot_between_chapter_and_verse_reads_as_a_colon() {
    assert_eq!(refs(&["John 3.16"]), [["John 3:16"]]);
    assert_eq!(
        refs(&["it cost 3.50 in John's day"]),
        [Vec::<String>::new()]
    );
}

#[test]
fn songs_of_solomon_names_the_book() {
    assert_eq!(refs(&["Songs of Solomon 2:4"]), [["Song of Solomon 2:4"]]);
}

#[test]
fn a_numbered_book_split_after_a_reading_cue_joins_up() {
    assert_eq!(
        refs(&["our text is First", "Corinthians 13:4"]),
        [vec![], vec!["1 Corinthians 13:4"]]
    );
    assert_eq!(
        refs(&["Paul writes in Second", "Timothy 3:16"]),
        [vec![], vec!["2 Timothy 3:16"]]
    );
}

#[test]
fn more_reading_cues_show_the_chapter() {
    assert_eq!(refs(&["go with me to Isaiah 55"]), [["Isaiah 55:1"]]);
    assert_eq!(refs(&["flip over to Romans chapter 8"]), [["Romans 8:1"]]);
    assert_eq!(
        refs(&["please turn to Isaiah", "chapter 55."]),
        [vec![], vec!["Isaiah 55:1"]]
    );
    // "find" alone with no chapter word still waits.
    assert_eq!(refs(&["I find Romans 8 helpful"]), [Vec::<String>::new()]);
}

#[test]
fn a_run_of_numbers_or_a_head_count_is_not_a_verse() {
    assert_eq!(refs(&["Mark 3 4 5"]), [Vec::<String>::new()]);
    assert_eq!(refs(&["Job 3 11 men"]), [Vec::<String>::new()]);
    assert_eq!(refs(&["James 1 2 3 people"]), [Vec::<String>::new()]);
    assert_eq!(refs(&["John 3 16"]), [["John 3:16"]]);
}

#[test]
fn a_book_said_on_its_own_takes_only_a_full_reference_as_a_guess() {
    let found = heard(&["John", "3:16"]);
    assert_eq!(found[1].len(), 1);
    assert_eq!(found[1][0].0, "John 3:16");
    assert!(found[1][0].1 < 0.8, "{}", found[1][0].1);
    for next in ["3", "verse 16", "2 things"] {
        assert_eq!(
            refs(&["John", next]),
            [Vec::<String>::new(), vec![]],
            "{next}"
        );
    }
    assert_eq!(
        refs(&["Thank you John", "3:16"]),
        [Vec::<String>::new(), vec![]]
    );
}

#[test]
fn a_unit_after_a_bare_reference_is_a_count() {
    for said in [
        "Genesis 1 1 year",
        "John 3 1 time",
        "Psalm 23 1 day",
        "Genesis 1 1 person",
        "John 3 16 year olds",
        "Luke 2 10 cedis",
        "Matthew 5 20 pesewas",
        "Mark 3 4 o'clock",
        "Acts 2 4 of them",
    ] {
        assert_eq!(refs(&[said]), [Vec::<String>::new()], "{said}");
    }
}

#[test]
fn talk_between_a_chapter_and_verse_breaks_the_reference() {
    for said in ["Psalm 23 we sang verse 3", "Matthew 5 and the next verse 3"] {
        assert!(
            heard(&[said])[0]
                .iter()
                .all(|(_, confidence)| *confidence < 0.8),
            "{said}"
        );
    }
    assert_eq!(
        refs(&["Romans chapter 8, and I'm reading from verse 28"]),
        [["Romans 8:28"]]
    );
    assert_eq!(refs(&["John 3 16 is the verse"]), [["John 3:16"]]);
    assert_eq!(refs(&["jeremiah 29 v 11"]), [["Jeremiah 29:11"]]);
    assert_eq!(refs(&["john three colon sixteen"]), [["John 3:16"]]);
}

#[test]
fn acts_of_the_apostles_and_down_to() {
    assert_eq!(refs(&["Acts of the Apostles 2:38"]), [["Acts 2:38"]]);
    assert_eq!(
        refs(&["Acts of the Apostles chapter 2 verse 38"]),
        [["Acts 2:38"]]
    );
    let found = DirectDetector::new().detect("Matthew 6 verse 9 down to 13");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].verse_ref.verse_end, Some(13));
}

#[test]
fn a_reference_looked_back_on_is_a_card() {
    let found = heard(&["last week we looked at Romans 8:28"]);
    assert_eq!(found[0].len(), 1);
    assert!(found[0][0].1 <= GUESS, "{found:?}");
    assert!(heard(&["turn to Romans 8:28"])[0][0].1 >= 0.8);
    let found = heard(&["John 3:16 is what we said last week"]);
    assert!(found[0][0].1 <= GUESS, "{found:?}");
    assert!(heard(&["John 3:16 is the verse for this week"])[0][0].1 >= 0.8);
}

/// "One more time" asks for the verse again. It is no wait, no count and no date, where "last
/// time" on its own is one.
#[test]
fn a_reference_asked_for_once_more_is_sure() {
    for said in [
        "Turn to John 3:16 one more time.",
        "Let us read John 3:16 one more time.",
        "Read John 3 verse 16, one more time.",
        "Read John 3:16 one last time.",
        "Let's read John 3 verse 16 two more times.",
    ] {
        assert_eq!(last_heard(&[said]), ["John 3:16 auto"], "{said}");
    }
    assert_eq!(last_heard(&["We read John 3:16 last time."]), ["John 3:16"]);
}

/// What the last fragment gave, as "Book C:V" with a flag when it queues.
fn last_heard(fragments: &[&str]) -> Vec<String> {
    heard(fragments)
        .pop()
        .unwrap_or_default()
        .into_iter()
        .map(|(name, confidence)| {
            if confidence >= 0.8 {
                format!("{name} auto")
            } else {
                name
            }
        })
        .collect()
}

#[test]
fn another_book_named_in_passing_drops_the_old_anchor() {
    for said in [
        &[
            "John 3:16",
            "Paul wrote to the Romans about grace",
            "chapter 5 verse 8",
        ][..],
        &[
            "John 3:16",
            "In Romans, Paul says we are saved by grace",
            "verse 8",
        ],
        &[
            "John 3:16",
            "in the book of Acts the apostles prayed",
            "verse 8",
        ],
        &[
            "John 3:16",
            "Moses in Exodus led the people out",
            "chapter 14 verse 14",
        ],
        &[
            "Romans 8:28",
            "when you read Genesis you see",
            "chapter 1 verse 1",
        ],
        &[
            "Romans 8:28",
            "Jesus said in Matthew that we should not worry",
            "verse 34",
        ],
        &["John 3:16", "the Psalmist in Psalms says", "verse 1"],
        &[
            "John 3:16",
            "as in Luke, the prodigal son",
            "chapter 15 verse 11",
        ],
        &["John 3:16", "David wrote many psalms", "verse 1"],
    ] {
        assert!(last_heard(said).is_empty(), "{said:?}");
    }
}

#[test]
fn a_family_name_in_passing_drops_the_old_anchor() {
    let said = [
        "John 3:16",
        "Paul says to the Corinthians, love is patient",
        "verse 4",
    ];
    assert!(last_heard(&said).is_empty());
    let said = [
        "John 3:16",
        "Paul says to the Corinthians",
        "chapter 13 verse 4",
    ];
    assert!(last_heard(&said).is_empty());
}

#[test]
fn the_anchor_still_works_when_no_other_book_is_named() {
    assert_eq!(last_heard(&["John 3:16", "verse 17"]), ["John 3:17 auto"]);
    assert_eq!(
        last_heard(&["John 3:16", "Jesus told Nicodemus", "chapter 4 verse 24"]),
        ["John 4:24 auto"]
    );
    assert_eq!(
        last_heard(&["John 3:16", "as in John, verse 17"]),
        ["John 3:17 auto"]
    );
    assert_eq!(last_heard(&["John", "3:16"]), ["John 3:16"]);
}

#[test]
fn a_book_that_ends_the_fragment_still_becomes_the_pending_book() {
    assert_eq!(
        last_heard(&["as Paul told the Romans", "chapter 5 verse 8"]),
        ["Romans 5:8 auto"]
    );
    assert_eq!(
        last_heard(&["Romans 8:28", "and in Ephesians", "chapter 2 verse 8"]),
        ["Ephesians 2:8 auto"]
    );
}

#[test]
fn a_short_form_with_no_cue_is_a_card_at_most() {
    assert_eq!(
        last_heard(&["Dan 3 16 is his phone extension"]),
        ["Daniel 3:16"]
    );
    assert_eq!(last_heard(&["Mr 3 16"]), ["Mark 3:16"]);
    assert_eq!(last_heard(&["Phil 2 5"]), ["Philippians 2:5"]);
    assert_eq!(last_heard(&["Daniel 3 16"]), ["Daniel 3:16 auto"]);
    assert_eq!(last_heard(&["turn to Dan 3:16"]), ["Daniel 3:16 auto"]);
}

#[test]
fn a_lowercase_short_form_with_no_cue_gives_nothing() {
    assert!(last_heard(&["testing mic 1 2, 1 2"]).is_empty());
    assert!(last_heard(&["dan 3 16 is his phone extension"]).is_empty());
    assert!(last_heard(&["ps 2 more"]).is_empty());
}

#[test]
fn a_time_after_the_reference_after_past_talk_is_a_card() {
    for said in [
        "we read John 3:16 last week",
        "we read John 3:16 yesterday",
        "we read John 3:16 on Sunday",
        "we read John 3:16 last Sunday",
        "we read John 3:16 last Sabbath",
        "we read John 3:16 on Sabbath",
    ] {
        assert_eq!(last_heard(&[said]), ["John 3:16"], "{said}");
    }
    assert_eq!(last_heard(&["Let us read John 3:16"]), ["John 3:16 auto"]);
}

#[test]
fn a_time_after_one_reference_does_not_date_the_next() {
    let found = heard(&["we read John 3:16 last week, today John 3:17"]);
    assert!(found[0][0].1 <= GUESS, "{found:?}");
    assert!(found[0][1].1 >= 0.8, "{found:?}");
}

#[test]
fn a_verse_after_song_talk_is_the_song_verse() {
    for song in [
        &[
            "Romans 8:28",
            "Please stand and sing hymn 245",
            "verses 1 and 4",
        ][..],
        &["Romans 8:28", "Let us sing Amazing Grace", "verse 3"],
        &["Romans 8:28", "Open your hymnals to number 245", "verse 3"],
        &["Romans 8:28", "Amen", "Let us sing", "verse 1"],
        &["Romans 8:28. Let us sing hymn 245", "verse 3"],
    ] {
        let found = refs(song);
        assert_eq!(found[0], ["Romans 8:28"], "{song:?}");
        assert!(found[1..].iter().all(Vec::is_empty), "{song:?}: {found:?}");
    }
    assert_eq!(
        refs(&["Romans 8:28", "verse 29"]),
        [["Romans 8:28"], ["Romans 8:29"]]
    );
}

#[test]
fn a_person_or_a_time_is_not_a_verse() {
    for talk in [
        "Bible study with Pastor Mark 6:30 on Wednesday",
        "Join Pastor John 7:30 this evening",
        "Bro Mark 1:30",
        "Pastor Mark 4.5 million cedis",
        "Luke 3.30 on Friday",
        "Brother John 3 years ago",
    ] {
        assert!(refs(&[talk])[0].is_empty(), "{talk}");
    }
    assert_eq!(
        refs(&["Let's read Mark 6:30 this morning"]),
        [["Mark 6:30"]]
    );
    assert_eq!(refs(&["Pastor, turn to John 3:16"]), [["John 3:16"]]);
    assert_eq!(refs(&["Pastor John chapter 3 verse 16"]), [["John 3:16"]]);
}

#[test]
fn a_held_reference_runs_out() {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    assert!(detector.detect_at("John 3", t0).is_empty());
    let late = t0 + PENDING_TIMEOUT + Duration::from_secs(1);
    assert!(detector.detect_at("verse 16", late).is_empty());
    let mut detector = DirectDetector::new();
    assert_eq!(detector.detect_at("Romans 8:28", t0).len(), 1);
    let soon = t0 + CONFIRMED_TIMEOUT.saturating_sub(Duration::from_secs(1));
    assert_eq!(detector.detect_at("verse 29", soon).len(), 1);
    let late = soon + CONFIRMED_TIMEOUT + Duration::from_secs(1);
    assert!(detector.detect_at("verse 30", late).is_empty());
}

#[test]
fn through_in_the_next_fragment_extends_the_last_verse() {
    let mut detector = DirectDetector::new();
    assert_eq!(detector.detect("Romans 8:28").len(), 1);
    let range = detector.detect("through 30");
    assert_eq!(range.len(), 1);
    let verse = &range[0].verse_ref;
    assert_eq!(
        (verse.chapter, verse.verse_start, verse.verse_end),
        (8, 28, Some(30))
    );
    assert!(range[0].confidence < 0.8);
    for next in ["29", "to 30 people", "through 50"] {
        let mut detector = DirectDetector::new();
        detector.detect("Romans 8:28");
        assert!(detector.detect(next).is_empty(), "{next}");
    }
}

fn queued(fragments: &[&str]) -> Vec<Vec<String>> {
    heard(fragments)
        .into_iter()
        .map(|found| {
            found
                .into_iter()
                .filter(|(_, score)| *score >= 0.8)
                .map(|(name, _)| name)
                .collect()
        })
        .collect()
}

#[test]
fn song_in_lowercase_is_not_the_book() {
    for talk in [
        &["Let's sing song 3, verse 2"][..],
        &["the song 3 verse 2 is my favourite"],
        &["Let us sing", "song 2 verse 1"],
        &["Let us sing", "Song 2:4"],
        &["Let's sing Song 2:4"],
    ] {
        assert!(heard(talk).iter().all(Vec::is_empty), "{talk:?}");
    }
    for book in [
        "Song of Solomon 2:4",
        "Song of Songs 2:4",
        "turn to Song 2:4",
        "Song 2:4",
    ] {
        assert_eq!(queued(&[book]), [["Song of Solomon 2:4"]], "{book}");
    }
}

#[test]
fn numbers_as_a_count_is_not_the_book() {
    for talk in [
        "ushers numbers 1, 2 and 3 please come forward",
        "the winning numbers 7 12 and 20",
    ] {
        assert!(refs(&[talk])[0].is_empty(), "{talk}");
    }
    assert_eq!(queued(&["turn to Numbers 6:24"]), [["Numbers 6:24"]]);
    assert_eq!(queued(&["the numbers 6:24 blessing"]), [["Numbers 6:24"]]);
    assert_eq!(queued(&["turn to numbers 6 24"]), [["Numbers 6:24"]]);
}

#[test]
fn number_is_not_the_book_when_a_hymn_is_called_or_no_chapter_is_that_high() {
    for call in [
        &["Take your hymnals and turn to number 245."][..],
        &["Take your hymn books and open to number 330."],
        &["Take your hymnals and find number 12."],
        &["Take your hymnals.", "Turn to number 12."],
        &["Turn with me to number 245."],
        &["Turn with me to number two hundred and forty five."],
    ] {
        assert!(refs(call).iter().all(Vec::is_empty), "{call:?}");
    }
    for (call, verse) in [
        ("Turn with me to number 6:24.", "Numbers 6:24"),
        ("Turn with me to number 6, verse 24.", "Numbers 6:24"),
        ("Turn to the book of number 6 verse 24.", "Numbers 6:24"),
        ("Take your hymnals and turn to Numbers 6, verse 24.", "Numbers 6:24"),
        ("Turn with me to number 34.", "Numbers 34:1"),
    ] {
        assert_eq!(refs(&[call])[0], [verse], "{call}");
    }
}

#[test]
fn a_name_then_a_comma_and_a_time_is_a_card() {
    for talk in [
        "John, 7:30 works for me",
        "Mark, 9:45 please",
        "Luke, 8:15 is fine",
    ] {
        let found = heard(&[talk]);
        assert!(
            found[0].iter().all(|(_, score)| *score <= GUESS),
            "{talk}: {found:?}"
        );
    }
    assert_eq!(queued(&["John 3:16"]), [["John 3:16"]]);
    assert_eq!(queued(&["John, chapter 3, verse 16"]), [["John 3:16"]]);
    assert_eq!(queued(&["turn to John, 3:16"]), [["John 3:16"]]);
    assert_eq!(queued(&["turn to Mark 9:45"]), [["Mark 9:45"]]);
}

#[test]
fn a_corrected_reference_keeps_only_the_later_one() {
    for (talk, kept) in [
        ("Romans 8 28, sorry, Romans 8 38", "Romans 8:38"),
        ("John 3 16 no, I mean John 3 17", "John 3:17"),
        ("Psalm 23 1 rather Psalm 23 4", "Psalms 23:4"),
        ("John 3:16 correction Romans 8:28", "Romans 8:28"),
    ] {
        assert_eq!(refs(&[talk]), [[kept]], "{talk}");
    }
    assert_eq!(
        refs(&["Romans 8:28 and then Romans 8:38"]),
        [["Romans 8:28", "Romans 8:38"]]
    );
    let mut detector = DirectDetector::new();
    detector.detect("Romans 8 28, sorry, Romans 8 38");
    assert_eq!(detector.recent_detections().len(), 1);
}

#[test]
fn the_verse_text_does_not_point_back() {
    let found = heard(&["Hebrews 13 8 Jesus Christ the same yesterday today and forever"]);
    assert!(found[0][0].1 >= 0.8, "{found:?}");
    let found = heard(&["Hebrews 13:8 is what we read last week"]);
    assert!(found[0][0].1 <= GUESS, "{found:?}");
    let found = heard(&["Romans 8:28, we looked at it yesterday"]);
    assert!(found[0][0].1 <= GUESS, "{found:?}");
    // A long fragment is only read near the reference, on a char boundary.
    let long = format!("Romans 8:28 {}", "é".repeat(2_000));
    assert!(heard(&[long.as_str()])[0][0].1 >= 0.8);
}

#[test]
fn according_to_holds_the_book() {
    assert_eq!(
        refs(&[
            "Our text this morning is from the Gospel according to John",
            "chapter 15 verse 5",
        ]),
        [vec![], vec!["John 15:5".to_owned()]]
    );
    assert_eq!(
        refs(&[
            "Our reading is from the gospel of Luke",
            "chapter 2 verse 10"
        ]),
        [vec![], vec!["Luke 2:10".to_owned()]]
    );
    assert!(heard(&["according to John, he was late"])[0].is_empty());
    assert!(queued(&["according to Mark, the bus leaves early"])[0].is_empty());
}

#[test]
fn a_sentence_capital_on_numbers_or_song_is_a_card() {
    for talk in [
        "Numbers 1, 2 and 3 please come forward",
        "Song 3, verse 2",
        "Amen. Numbers 1, 2 and 3 please come forward",
        "Thanks! Song 3, verse 2 is next",
    ] {
        let found = heard(&[talk]);
        assert!(
            found[0].iter().all(|(_, score)| *score <= GUESS),
            "{talk}: {found:?}"
        );
    }
    let found = heard(&["Numbers 6 24 says the Lord bless you"]);
    assert_eq!(found[0].len(), 1, "{found:?}");
    assert!(found[0][0].1 <= GUESS, "{found:?}");
    assert!(heard(&["Let us sing", "Song 2 verse 1"])
        .iter()
        .all(Vec::is_empty));
    assert_eq!(
        queued(&["Numbers 6:24 says the Lord bless you"]),
        [["Numbers 6:24"]]
    );
    assert_eq!(
        queued(&["Song of Solomon chapter 2 verse 4"]),
        [["Song of Solomon 2:4"]]
    );
    assert_eq!(queued(&["Moses wrote in Numbers 6 24"]), [["Numbers 6:24"]]);
    assert_eq!(
        queued(&["Moses counted in Numbers 6, 24"]),
        [["Numbers 6:24"]]
    );
}

#[test]
fn a_later_sentence_does_not_rewrite_the_chapter() {
    for (talk, kept) in [
        (
            "John 3:16. What does it mean? Chapter 4 explains it",
            "John 3:16",
        ),
        (
            "John 3:16, what does that mean? Chapter 1 says the Word",
            "John 3:16",
        ),
        (
            "Romans 8:28. What does it mean? Verse 29 says",
            "Romans 8:28",
        ),
    ] {
        assert_eq!(queued(&[talk]), [[kept]], "{talk}");
    }
}

#[test]
fn first_then_john_across_fragments_is_the_epistle() {
    for talk in [
        &["Our text is First", "John 1 9"][..],
        &["Turn with me to First", "John chapter one verse nine"],
    ] {
        assert_eq!(
            queued(talk),
            [vec![], vec!["1 John 1:9".to_owned()]],
            "{talk:?}"
        );
    }
    for (talk, kept) in [
        (&["Our text is Third", "John 1 4"], "3 John 1:4"),
        (&["Our reading is First", "Thessalonians 5, verse 16."], "1 Thessalonians 5:16"),
        (&["The Old Testament reading is Second", "Kings 5, verse 1."], "2 Kings 5:1"),
        (&["Second", "John 1 6"], "2 John 1:6"),
        (&["Turn to First", "John 3:16"], "1 John 3:16"),
        (&["Second", "John 3:16"], "John 3:16"),
    ] {
        assert_eq!(queued(talk)[1], [kept], "{talk:?}");
    }
    assert_eq!(
        queued(&["Our text is First", "Corinthians 13 4"])[1],
        ["1 Corinthians 13:4"]
    );
    assert_eq!(queued(&["Turn to John 3:16"]), [["John 3:16"]]);
}

#[test]
fn a_lone_number_correction_ends_a_fragment_as_a_card() {
    // "sorry, 17" and "sorry, 8" then "38" read the same, so the later verse waits.
    let found = heard(&["John 3:16, sorry, 17"]);
    assert!(found[0].iter().all(|(_, score)| *score < 0.8), "{found:?}");
}

#[test]
fn a_bookless_correction_in_one_fragment_keeps_the_later_verse() {
    for (talk, kept) in [
        ("Romans 8:28, no, 8:38", "Romans 8:38"),
        ("Romans 8 28 no wait 8 38", "Romans 8:38"),
        ("John 3:16, sorry, 3:17", "John 3:17"),
    ] {
        assert_eq!(refs(&[talk]), [[kept]], "{talk}");
        assert_eq!(queued(&[talk]), [[kept]], "{talk}");
    }
}

#[test]
fn a_correction_can_open_its_own_sentence() {
    for (talk, kept) in [
        ("John 3:16. Sorry, 3:17.", "John 3:17"),
        ("John 3:16. Sorry, I mean 3:17.", "John 3:17"),
        ("Psalm 23:4. No, I'm wrong", "Psalms 23:4"),
        ("John 3:16, no, the Lord says", "John 3:16"),
        (
            "John 3:16. What does it mean? Chapter 4 explains it",
            "John 3:16",
        ),
    ] {
        assert_eq!(queued(&[talk]), [[kept]], "{talk}");
    }
}

#[test]
fn talk_to_the_choir_does_not_continue_the_reference() {
    for talk in [
        &["John 3:16", "Choir, take it from verse two"][..],
        &["Romans 8:28", "Musicians, verse 3 please"],
    ] {
        assert!(heard(talk)[1].is_empty(), "{talk:?}");
    }
}

#[test]
fn a_time_after_a_reference_is_a_card_at_most() {
    let found = heard(&["John 9:30 service is cancelled"]);
    assert!(
        found[0].iter().all(|(_, score)| *score <= GUESS),
        "{found:?}"
    );
    let found = heard(&["Mark 6:30 pm tonight"]);
    assert!(
        found[0].iter().all(|(_, score)| *score <= GUESS),
        "{found:?}"
    );
    assert_eq!(
        queued(&["John 9:30 says the man was born blind"]),
        [["John 9:30"]]
    );
}

#[test]
fn a_range_said_with_through_to_verse_keeps_its_end() {
    let mut detector = DirectDetector::new();
    let found = detector.detect("in Matthew 28 from verse 18 through to verse 20");
    assert_eq!(found[0].verse_ref.verse_start, 18);
    assert_eq!(found[0].verse_ref.verse_end, Some(20));
}

#[test]
fn and_a_count_of_something_is_not_a_second_verse() {
    for talk in [
        "Psalm 23:1 and 6 of the sheep were lost",
        "Psalm 23:1 and 6 of us",
    ] {
        assert_eq!(queued(&[talk]), [["Psalms 23:1"]], "{talk}");
        assert_eq!(refs(&[talk]), [["Psalms 23:1"]], "{talk}");
    }
    assert_eq!(refs(&["John 3:16 and 18"]), [["John 3:16", "John 3:18"]]);
    let range = DirectDetector::new().detect("Romans 12:1 and 2");
    assert_eq!(range.len(), 1);
    assert_eq!(range[0].verse_ref.verse_end, Some(2));
}

#[test]
fn verse_then_prose_does_not_queue_under_a_reference() {
    for next in ["verse 2 people were healed", "verse 3 again"] {
        assert_eq!(
            queued(&["Romans 8:28", next])[1],
            Vec::<String>::new(),
            "{next}"
        );
        assert_eq!(
            refs(&["Romans 8:28", next])[1],
            Vec::<String>::new(),
            "{next}"
        );
    }
    assert_eq!(queued(&["Romans 8:28", "verse 29"])[1], ["Romans 8:29"]);
    assert_eq!(
        queued(&["Romans 8:28", "verse 29 says"])[1],
        ["Romans 8:29"]
    );
    assert_eq!(
        queued(&["Romans 8:28", "and verse 31, if God be for us"])[1],
        ["Romans 8:31"]
    );
}

#[test]
fn the_last_verse_in_song_talk_is_not_the_previous_verse() {
    let mut detector = DirectDetector::new();
    detector.detect("John 3:16");
    assert!(detector.detect("let's sing the last verse").is_empty());
    assert!(detector.anchor.is_none());
}

#[test]
fn an_age_is_not_a_verse() {
    assert_eq!(
        refs(&["Happy birthday to Jude, 25 today"]),
        [Vec::<String>::new()]
    );
    assert_eq!(refs(&["Jude 24"]), [["Jude 1:24"]]);
    assert_eq!(queued(&["Turn to Jude 24"]), [["Jude 1:24"]]);
}

fn never_queues(said: &[&str]) -> bool {
    last_heard(said).iter().all(|name| !name.ends_with("auto"))
}

#[test]
fn a_bare_verse_after_unrelated_talk_is_a_card_unless_it_steps_forward() {
    for said in [
        &["Romans 8:28", "let us stand", "verse three"][..],
        &[
            "John 3:16",
            "amazing grace how sweet the sound",
            "verse two",
        ],
        &[
            "Psalm 23",
            "the Lord is my shepherd I shall not want",
            "verse two",
        ],
        &["John 3:16", "we love that one", "verse 16"],
        &["John 3:16", "we love that one", "verse 30"],
        &["Psalm 23", "the Lord is my shepherd", "verse 1"],
    ] {
        assert!(never_queues(said), "{said:?}");
    }
    assert_eq!(
        last_heard(&[
            "John 3:16",
            "amazing grace how sweet the sound",
            "verse two"
        ]),
        ["John 3:2"]
    );
}

#[test]
fn a_bare_verse_that_steps_forward_still_queues_after_the_verse_text() {
    let text = "For God so loved the world that he gave his only begotten Son";
    assert_eq!(
        last_heard(&["John 3:16", text, "verse 17"]),
        ["John 3:17 auto"]
    );
    assert_eq!(
        last_heard(&["John 3:16", text, "verse 21"]),
        ["John 3:21 auto"]
    );
    assert_eq!(last_heard(&["John 3:16", "verse 17"]), ["John 3:17 auto"]);
    assert_eq!(
        last_heard(&["Romans 8:28", "verse 29"]),
        ["Romans 8:29 auto"]
    );
    assert_eq!(
        last_heard(&["John 3:16", "verse 17", "verse 18"]),
        ["John 3:18 auto"]
    );
}

#[test]
fn standing_talk_makes_a_bare_verse_a_card_even_when_it_steps_forward() {
    assert!(never_queues(&[
        "Romans 8:28",
        "please stand with me",
        "verse 29"
    ]));
    assert!(!never_queues(&["Romans 8:28", "verse 29"]));
}

#[test]
fn a_second_correction_word_after_no_takes_back_the_first_reference() {
    for (said, want) in [
        ("John 3:16, no wait, John 3:17", "John 3:17"),
        ("John 3:16 no wait John 3:17", "John 3:17"),
        ("John 3:16, no, wait, John 3:17", "John 3:17"),
    ] {
        assert_eq!(refs(&[said]), [[want]], "{said}");
    }
    assert_eq!(refs(&["John 3:16 and no one else"]), [["John 3:16"]]);
}

#[test]
fn a_bare_number_after_no_wait_replaces_the_verse_just_read() {
    assert_eq!(last_heard(&["John 3:16 no wait 3:17"]), ["John 3:17 auto"]);
    assert_eq!(
        last_heard(&["Romans 8 28 no wait 8 38"]),
        ["Romans 8:38 auto"]
    );
    assert_eq!(
        last_heard(&["John 3:16, no, wait, 3:17"]),
        ["John 3:17 auto"]
    );
}

#[test]
fn a_time_after_a_name_book_with_no_colon_is_a_card_at_most() {
    for said in [
        "tell John nine thirty works for me",
        "meet Luke ten fifteen at the gate",
        "Mark 10 30 on Sunday",
        "we saw Mark 6 30",
        "please call Matthew 7 30",
    ] {
        assert!(never_queues(&[said]), "{said}");
    }
    assert_eq!(queued(&["Let us read John 9 30"]), [["John 9:30"]]);
}

#[test]
fn at_last_and_last_of_all_do_not_point_back() {
    assert_eq!(queued(&["at last, John 3:16 says it all"]), [["John 3:16"]]);
    assert_eq!(queued(&["last of all, John 3:16 says it"]), [["John 3:16"]]);
    for said in [
        "last week John 3:16 said it",
        "last Sunday we read John 3:16",
    ] {
        assert!(never_queues(&[said]), "{said}");
    }
    assert!(never_queues(&["last time, John 3:16 says it"]));
}

#[test]
fn a_cue_ending_a_fragment_calls_for_the_book_that_opens_the_next() {
    let found = heard(&["Our text this morning is taken from", "Psalm 23"]);
    assert_eq!(found[1], [("Psalms 23:1".to_owned(), SURE_CHAPTER)]);
    assert_eq!(
        queued(&["Our reading is from", "John 3 16"])[1],
        ["John 3:16"]
    );
    assert_eq!(refs(&["turn with me to", "Psalm 23"])[1], ["Psalms 23:1"]);
    // No reading talk, or a cue gone stale, leaves only a card.
    for said in [
        &["She went home from", "Psalm 23"][..],
        &["Our reading is from", "let me tell you", "Psalm 23"],
    ] {
        assert!(queued(said).iter().all(Vec::is_empty), "{said:?}");
    }
}

#[test]
fn a_verse_number_that_runs_on_after_a_chapter_is_a_card() {
    let found = heard(&["Romans 8", "28 and we know that all things"]);
    assert_eq!(found[1], [("Romans 8:28".to_owned(), GUESS)]);
    assert_eq!(refs(&["Romans 8", "28 people came"])[1], ["Romans 8:1"]);
}

#[test]
fn and_a_verse_in_the_next_fragment_adds_the_verse_as_a_card() {
    let found = heard(&["John 3 16", "and 17"]);
    assert_eq!(found[1], [("John 3:17".to_owned(), GUESS)]);
    assert_eq!(queued(&["John 3:16 and 18"])[0], ["John 3:16", "John 3:18"]);
    for said in ["and 3 more things", "and 17 people", "and 5", "and then 17"] {
        assert!(refs(&["John 3:16", said])[1].is_empty(), "{said}");
    }
    assert!(refs(&["John 3:16", "let us stand", "and 17"])[2].is_empty());
}

#[test]
fn a_marker_opening_the_next_fragment_queues_the_corrected_verse() {
    for (first, next, fixed) in [
        ("Ephesians 4 12", "no, I mean 4 32", "Ephesians 4:32"),
        ("Ephesians 4 12", "sorry, 4 32", "Ephesians 4:32"),
        ("Ephesians 4 12", "make that 4 32", "Ephesians 4:32"),
        ("Romans 8 28", "I mean 8 38", "Romans 8:38"),
        ("John 3:16", "pardon me, 3:17", "John 3:17"),
    ] {
        let found = heard(&[first, next]);
        assert_eq!(found[1], [(fixed.to_owned(), 1.0)], "{next}");
    }
    // A number with words after it may be a count, so it stays a card.
    let found = heard(&["John 3:16", "no, 17 people came"]);
    assert!(
        found[1].iter().all(|(_, score)| *score <= GUESS),
        "{found:?}"
    );
}

#[test]
fn quoting_a_chapter_is_no_order_to_read_it() {
    for order in ["Our reading this morning is from", "Turn with me to", "Open your Bibles to the book of", "The gospel reading is"] {
        assert!(reading_order(order), "{order}");
    }
    for quote in ["says in", "said in", "writes in", "wrote in"] {
        assert!(!reading_order(&format!("The gospel is what Paul {quote}")), "{quote}");
    }
    assert!(!reading_order("Our reading, according to"));
}

#[test]
fn a_chapter_talked_about_mid_sentence_is_a_card() {
    for (said, chapter) in [
        (
            "Genesis 3 is where sin comes into the story.",
            "Genesis 3:1",
        ),
        ("Acts 2 shows us what happened at Pentecost.", "Acts 2:1"),
        ("Mark 4 has the parable of the sower.", "Mark 4:1"),
        ("Ruth 1 tells how Naomi lost everything.", "Ruth 1:1"),
        ("In John 17 Jesus prays for his disciples.", "John 17:1"),
        ("Hebrews 11 lists the heroes of faith.", "Hebrews 11:1"),
        ("James 2 talks about faith and works.", "James 2:1"),
        (
            "Think about what Paul says in Romans 12 about our bodies.",
            "Romans 12:1",
        ),
        ("Na Matthew 6 we go read now.", "Matthew 6:1"),
        ("Daniel 3 is the story of the furnace.", "Daniel 3:1"),
        ("Na Luke 15 we dey read today.", "Luke 15:1"),
        ("In Mark 4 we see the sower.", "Mark 4:1"),
        ("James 5 speaks of patience.", "James 5:1"),
    ] {
        assert_eq!(heard(&[said])[0], [(chapter.to_owned(), GUESS)], "{said}");
    }
    // A number that counts, ranges or lists something after a name is no chapter.
    for said in [
        "Mark 2 things down before we go.",
        "Ruth 2 cars are blocking the gate.",
        "James 5 years ago was not a member here.",
        "John 3 o'clock is when we start.",
        "Numbers 12 to 20 please come forward.",
        "Numbers 5 and 6 on the form.",
        "Job 1 for the ushers is the car park.",
        "Mark 10 out of 10 for the choir.",
        "John 3 of you need to stay behind.",
        "James 6 feet tall, he can reach the light.",
        "Daniel 2 boxes are in the hall.",
        // A person, a job or a song, not a chapter.
        "Song 5 is the one we sing next.",
        "Our job 1 is the children.",
        "Mark 2 we said last week was full.",
        "James 1 he called yesterday.",
        "John 3 about the parking.",
        "Mark 3 Sarah wants to know.",
        "Mark 4 is of no use to us.",
    ] {
        assert!(refs(&[said])[0].is_empty(), "{said}");
    }
}

#[test]
fn a_chapter_with_any_clause_after_it_is_a_card() {
    // A clean book name and a number that fits make a chapter whatever the clause says.
    for (said, chapter) in [
        ("Nahum 1 announces the fall of Nineveh.", "Nahum 1:1"),
        (
            "Zechariah 9 looks ahead to a king on a donkey.",
            "Zechariah 9:1",
        ),
        ("Ezekiel 37 brings dry bones back to life.", "Ezekiel 37:1"),
        (
            "Lamentations 3 sounds like a man at the end of himself.",
            "Lamentations 3:1",
        ),
        // A name or a word book needs "chapter", or a plain verb or a comma before its clause.
        (
            "James chapter 4 warns against boasting about tomorrow.",
            "James 4:1",
        ),
        (
            "Acts chapter 12 is Peter's escape from prison.",
            "Acts 12:1",
        ),
        ("Luke 24 has two friends walking to Emmaus.", "Luke 24:1"),
    ] {
        assert_eq!(heard(&[said])[0], [(chapter.to_owned(), GUESS)], "{said}");
    }
    for said in [
        "Mark 12 people signed up for the retreat.",
        "James, 3 more chairs please.",
        "Ruth 4 sandwiches went missing from the kitchen.",
        "Ezekiel 2 of them came late.",
        "Hosea 40 minutes is too long.",
        "John 3 is on the door tonight.",
    ] {
        assert!(refs(&[said])[0].is_empty(), "{said}");
    }
}

#[test]
fn a_chapter_announced_with_a_few_words_after_it_is_sure() {
    for (said, chapter) in [
        ("Psalm 46, a song for the sons of Korah.", "Psalms 46:1"),
        ("Isaiah 55, an invitation to come and drink.", "Isaiah 55:1"),
        (
            "Psalm one hundred and three, all twenty two verses.",
            "Psalms 103:1",
        ),
        ("Morning reading, Psalm 141.", "Psalms 141:1"),
        ("Revelation 22, the river of life.", "Revelation 22:1"),
        // A count of its verses says it is about to be read.
        ("Psalm 1, blessed is the man, six verses.", "Psalms 1:1"),
        (
            "Please rise for Isaiah chapter 40, thirty one verses.",
            "Isaiah 40:1",
        ),
    ] {
        assert_eq!(
            heard(&[said])[0],
            [(chapter.to_owned(), SURE_CHAPTER)],
            "{said}"
        );
    }
    // A name is still a card, and talk about a chapter is not the reading.
    for (said, chapter) in [
        ("Daniel 6, the lions' den.", "Daniel 6:1"),
        (
            "We loved Psalm 46, a song for the sons of Korah.",
            "Psalms 46:1",
        ),
        ("Ezekiel 37 brings dry bones back to life.", "Ezekiel 37:1"),
        (
            "We covered Isaiah chapter 40, thirty one verses of comfort, last week.",
            "Isaiah 40:1",
        ),
    ] {
        assert_eq!(heard(&[said])[0], [(chapter.to_owned(), GUESS)], "{said}");
    }
}

#[test]
fn a_verse_after_a_comma_may_lead_a_sentence() {
    for (said, verse) in [
        ("Romans 5, 8 shows how God loves us.", "Romans 5:8"),
        ("Micah 6, 8 is what the Lord asks of us.", "Micah 6:8"),
    ] {
        assert_eq!(refs(&[said])[0], [verse.to_owned()], "{said}");
    }
    for said in [
        "Romans 5, 8 sandwiches are left.",
        "Micah 6, 8 people came.",
    ] {
        assert!(
            refs(&[said])[0]
                .iter()
                .all(|found| found.matches(':').count() == 1 && !found.ends_with(":8")),
            "{said}"
        );
    }
}

#[test]
fn a_book_said_without_numbers_takes_the_chapter_said_next() {
    for (first, then, verse) in [
        ("The prophet Jonah.", "Chapter 2, verse 9.", "Jonah 2:9"),
        ("Our apostle John.", "Chapter 3, verse 16.", "John 3:16"),
        (
            "Haggai is short this morning.",
            "Chapter 1, verse 5.",
            "Haggai 1:5",
        ),
    ] {
        assert_eq!(
            refs(&[first, then])[1],
            [verse.to_owned()],
            "{first} {then}"
        );
    }
    for (first, then) in [
        ("Thank you, Mark.", "12 people stayed for lunch."),
        ("I spoke with Jonah.", "2 more chairs please."),
        ("Pastor Mark.", "Chapter 3 is about the budget."),
        ("Brother John.", "3:16 is when we start."),
        (
            "Acts of kindness matter.",
            "Chapter 2 of the handbook says so.",
        ),
    ] {
        assert!(
            refs(&[first, then]).iter().all(Vec::is_empty),
            "{first} {then}"
        );
    }
    // A person named while a chapter is open leaves the chapter open.
    let found = refs(&["Romans 8:28.", "Thank you, Pastor Mark.", "And verse 29."]);
    assert_eq!(found[2], ["Romans 8:29"]);
}

#[test]
fn the_next_verse_after_a_verse_is_the_one_after_it() {
    for (verse, then, next) in [
        ("Romans 12:1.", "Now the next verse.", "Romans 12:2"),
        ("John 1:1.", "And the verse after that.", "John 1:2"),
        ("Acts 2:38.", "Look at the following verse.", "Acts 2:39"),
        ("Mark 4:3-5.", "Then the next verse.", "Mark 4:6"),
    ] {
        assert_eq!(refs(&[verse, then])[1], [next.to_owned()], "{verse} {then}");
    }
    // One verse on from a range is a single verse, not the old range's end.
    let mut detector = DirectDetector::new();
    detector.detect("Mark 4:3-5.");
    let next = &detector.detect("Then the next verse.")[0].verse_ref;
    assert_eq!((next.verse_start, next.verse_end), (6, None));
    for (verse, then) in [
        ("Psalm 117:2.", "Now the next verse."),
        ("Romans 12:1.", "Let us sing the next verse."),
        ("Romans 12.", "Now the next verse."),
        ("Romans 12:1.", "The next verse, verse 9."),
    ] {
        assert!(
            !refs(&[verse, then])[1]
                .iter()
                .any(|found| found.ends_with(":2") || found.starts_with("Psalms")),
            "{verse} {then}"
        );
    }
}

#[test]
fn the_next_verse_follows_reading_mode() {
    let mut detector = DirectDetector::new();
    detector.detect("Romans 12:1.");
    // Reading mode followed the reader on to verse 3.
    detector.follow_reading(45, 12, 3);
    let found = detector.detect("Now the next verse.");
    let names: Vec<_> = found
        .iter()
        .map(|d| (d.verse_ref.chapter, d.verse_ref.verse_start))
        .collect();
    assert_eq!(names, [(12, 4)]);
    // Reading in another book leaves the newest verse alone.
    detector.follow_reading(43, 3, 16);
    assert_eq!(
        detector.recent_detections().front().map(|v| v.verse_start),
        Some(4)
    );
    // A range named is over once the reading has gone past it.
    detector.detect("Romans 12:1-8.");
    detector.follow_reading(45, 12, 9);
    let front = detector.recent_detections().front().map(|v| (v.verse_start, v.verse_end));
    assert_eq!(front, Some((9, None)));
}

/// Everyday words a few letters away from a book's name.
#[test]
fn words_near_a_book_name_open_no_book() {
    for said in [
        "Those two words, so loved.",
        "In month 3 of the year we fasted.",
        "In generation 3 of this church.",
    ] {
        let found = heard(&["John 3:16.", said, "Verse 17."]);
        assert_eq!(found[1], [], "{said}");
        let names: Vec<_> = found[2].iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["John 3:17"], "{said}");
    }
    // A long name is still known when it is written wrong.
    assert_eq!(last_heard(&["Filipians 4:13."]), ["Philippians 4:13"]);
}

#[test]
fn a_number_that_counts_words_or_lessons_is_no_verse() {
    for said in [
        "Take this verse one word at a time.",
        "From this verse seven lessons can be learnt.",
        "In this verse three points stand out.",
    ] {
        assert_eq!(heard(&["John 3:16.", said])[1], [], "{said}");
    }
    for (said, wanted) in [
        ("Romans 8 28 word for word.", "Romans 8:28 auto"),
        ("Romans 8:28, word for word.", "Romans 8:28 auto"),
        ("Psalm 23 verse 1 word by word.", "Psalms 23:1 auto"),
    ] {
        assert_eq!(last_heard(&[said]), [wanted], "{said}");
    }
}

#[test]
fn a_verse_is_in_the_chapter_reading_mode_opened() {
    let sure = |found: Vec<Detection>| -> Vec<_> {
        found
            .iter()
            .map(|d| (d.verse_ref.chapter, d.verse_ref.verse_start, d.confidence > GUESS))
            .collect()
    };
    // "Next chapter", with its verse still to come.
    let mut detector = DirectDetector::new();
    detector.detect("John 3:16.");
    detector.detect("Next chapter.");
    detector.open_chapter(43, 4);
    assert_eq!(sure(detector.detect("Verse 4.")), [(4, 4, true)]);
    // Reading mode went on to the next chapter by itself.
    detector.follow_reading(43, 5, 1);
    assert_eq!(sure(detector.detect("Verse 5.")), [(5, 5, true)]);
    // A chapter opened in another book leaves the last one named alone.
    detector.open_chapter(45, 8);
    assert_eq!(sure(detector.detect("Verse 6.")), [(5, 6, true)]);
}

#[test]
fn each_verse_said_again_in_a_list_is_heard() {
    assert_eq!(
        refs(&["Deuteronomy 6, verse 4, verse 5 and verse 9."])[0],
        ["Deuteronomy 6:4", "Deuteronomy 6:5", "Deuteronomy 6:9"]
    );
}

#[test]
fn a_bare_chapter_said_alone_is_heard() {
    for (said, chapter, confidence) in [
        ("Revelation 21.", "Revelation 21:1", SURE_CHAPTER),
        ("Acts 4.", "Acts 4:1", SURE_CHAPTER),
        ("Judges seven.", "Judges 7:1", SURE_CHAPTER),
        ("Daniel 2.", "Daniel 2:1", GUESS),
        ("Mark 10.", "Mark 10:1", GUESS),
    ] {
        assert_eq!(
            heard(&[said])[0],
            [(chapter.to_owned(), confidence)],
            "{said}"
        );
    }
    for said in [
        "Mark, 10.",
        "Number 6.",
        "Acts 4 people.",
        "Song 5.",
        "job 3.",
    ] {
        assert!(refs(&[said])[0].is_empty(), "{said}");
    }
}

#[test]
fn a_misheard_gospel_name_with_a_verse_is_a_card() {
    for (said, verse) in [
        ("Mathew 6:33.", "Matthew 6:33"),
        ("Mathew 5:14 says we are the light.", "Matthew 5:14"),
        // The numbers apart, ending the sentence.
        ("Mathew 18 20.", "Matthew 18:20"),
        ("Matthews 11, 28.", "Matthew 11:28"),
        ("Mathew 7 7", "Matthew 7:7"),
    ] {
        assert_eq!(heard(&[said])[0], [(verse.to_owned(), GUESS)], "{said}");
    }
    // The same spelling is a person before a count, a time or a comma.
    for said in [
        "Mathew, 3 more chairs please.",
        "Mathew 6:30 at the gate.",
        "Mathew, 6:33.",
        "Mathew 5 minutes.",
        "Mathew 10 30.",
        "Mathews 2, 3 of them came.",
        "Mathew 3 4 chairs.",
        "Mathew 12 14 and Sarah.",
    ] {
        assert!(refs(&[said])[0].is_empty(), "{said}");
    }
}

#[test]
fn a_service_reading_announced_by_name_is_a_sure_chapter() {
    for (said, chapter) in [
        ("The call to worship is from Psalm 100.", "Psalms 100:1"),
        ("Our responsive reading is Psalm 24.", "Psalms 24:1"),
        ("The Old Testament lesson is Isaiah 40.", "Isaiah 40:1"),
        (
            "Our epistle this morning is Colossians 3.",
            "Colossians 3:1",
        ),
        ("The gospel reading is Luke 15.", "Luke 15:1"),
        ("Our text for today is John 15.", "John 15:1"),
        ("The New Testament reading is Acts 2.", "Acts 2:1"),
        ("Open Galatians 4.", "Galatians 4:1"),
    ] {
        assert_eq!(
            heard(&[said])[0],
            [(chapter.to_owned(), SURE_CHAPTER)],
            "{said}"
        );
    }
    // Nothing names a reading before "is", so a name stays a name.
    for said in [
        "The man at the door is John, 15 minutes early.",
        "Our leader is Mark 2 days a week.",
    ] {
        assert!(refs(&[said])[0].is_empty(), "{said}");
    }
}

#[test]
fn a_verse_to_start_from_after_the_chapter_is_the_verse() {
    for (said, verse) in [
        ("Ruth chapter 1, we start from verse 15.", "Ruth 1:15"),
        ("Acts chapter 9, we'll begin at verse 3.", "Acts 9:3"),
        ("Psalm 91, let us begin from verse 9.", "Psalms 91:9"),
    ] {
        assert_eq!(queued(&[said]), [[verse]], "{said}");
    }
    assert_eq!(
        refs(&["Lesson 4, we start from page 10."])[0],
        Vec::<String>::new()
    );
}

#[test]
fn a_chapter_corrected_to_another_of_its_book_stays_as_a_card() {
    for (first, next, old, fixed) in [
        (
            "Turn to Romans 5.",
            "I mean Romans 6.",
            "Romans 5:1",
            "Romans 6:1",
        ),
        (
            "Open Galatians 4.",
            "Sorry, Galatians 5.",
            "Galatians 4:1",
            "Galatians 5:1",
        ),
        ("Psalm 22.", "No, Psalm 23.", "Psalms 22:1", "Psalms 23:1"),
    ] {
        let found = heard(&[first, next]);
        assert_eq!(found[1][0], (old.to_owned(), GUESS), "{first} {next}");
        assert_eq!(found[1][1].0, fixed, "{first} {next}");
    }
    // Said again, the same chapter goes out once.
    assert_eq!(refs(&["Turn to Romans 5.", "Romans 5."])[1], ["Romans 5:1"]);
}

#[test]
fn a_correction_in_a_later_fragment_replaces_the_verse_as_a_card() {
    for said in [
        &["John 3:16", "sorry", "3:17"][..],
        &["John 3:16", "no wait", "17"],
    ] {
        assert_eq!(
            heard(said).last().unwrap(),
            &[("John 3:17".to_owned(), GUESS)],
            "{said:?}"
        );
    }
    for said in ["5 minutes", "17 people", "we love that"] {
        assert!(refs(&["John 3:16", "sorry", said])[2].is_empty(), "{said}");
    }
    assert!(refs(&["John 3:16", "sorry", "", "5 minutes"])[3].is_empty());
}

/// Every reference found per fragment, ranges as "Book C:V-V", with its score.
fn spans(fragments: &[&str]) -> Vec<Vec<(String, f64)>> {
    let mut detector = DirectDetector::new();
    fragments
        .iter()
        .map(|text| {
            detector
                .detect(text)
                .into_iter()
                .map(|found| {
                    let verse = &found.verse_ref;
                    let end = verse
                        .verse_end
                        .map(|end| format!("-{end}"))
                        .unwrap_or_default();
                    let name = format!(
                        "{} {}:{}{end}",
                        verse.book_name, verse.chapter, verse.verse_start
                    );
                    (name, found.confidence)
                })
                .collect()
        })
        .collect()
}

#[test]
fn a_range_finished_in_the_next_fragment_with_verse_is_a_card_never_the_end_alone() {
    for (first, next, range) in [
        ("Psalm 91 verse 1", "to verse 4", "Psalms 91:1-4"),
        ("Psalm 91:1", "through verse 4", "Psalms 91:1-4"),
        ("John 3:16", "to verse 18", "John 3:16-18"),
        ("John 3:16", "down to verse 21", "John 3:16-21"),
        ("John 3:16", "up to verse 20", "John 3:16-20"),
        ("John 3:16", "on to verse 20", "John 3:16-20"),
        ("John 3:16", "till verse 20", "John 3:16-20"),
        ("John 3:16", "until verses 20", "John 3:16-20"),
        ("John 3:16", "through to verse 18", "John 3:16-18"),
        ("John 3:16", "till 18", "John 3:16-18"),
        ("John 3:16", "until 18", "John 3:16-18"),
        ("John 3:16", "down to 21", "John 3:16-21"),
        ("John 3:16", "up to 20", "John 3:16-20"),
        ("John 3:16", "on to 20", "John 3:16-20"),
        ("John 3:16", "through 18", "John 3:16-18"),
    ] {
        let found = spans(&[first, next]);
        assert_eq!(found[1], [(range.to_owned(), GUESS)], "{first} / {next}");
    }
}

#[test]
fn a_verse_after_a_range_lead_that_cannot_be_a_range_queues_nothing() {
    for next in [
        "to verse 4",
        "to verse 16",
        "to verse 99",
        "to verse 20 and then we sing",
    ] {
        let found = spans(&["John 3:16", next]);
        assert!(found[1].is_empty(), "{next}: {:?}", found[1]);
    }
    let found = spans(&["John 3:16", "to verse 18 let us sing"]);
    assert!(found[1].is_empty());
}

#[test]
fn a_range_said_in_one_fragment_and_a_plain_next_verse_are_unchanged() {
    assert_eq!(
        spans(&["Psalm 91 verse 1 to verse 4"])[0],
        [("Psalms 91:1-4".to_owned(), 1.0)]
    );
    assert_eq!(
        spans(&["John 3:16 through verse 18"])[0],
        [("John 3:16-18".to_owned(), 1.0)]
    );
    assert_eq!(
        spans(&["John 3:16", "verse 17"])[1],
        [("John 3:17".to_owned(), 1.0)]
    );
    assert_eq!(
        spans(&["Romans 8:28", "let us stand", "verse three"])[2],
        [("Romans 8:3".to_owned(), GUESS)]
    );
    // A chapter after "to" is still a chapter.
    assert!(spans(&["John 3:16", "to chapter 5"])[1]
        .iter()
        .all(|(_, score)| *score < 0.8));
}

#[test]
fn a_count_noun_after_book_chapter_verse_with_no_marker_is_a_card() {
    for said in [
        "Matthew 25 10 virgins",
        "In Matthew 25 5 talents were given",
        "Luke 17 10 lepers",
        "Mark 8 7 baskets",
        "Matthew 26 30 pieces of silver",
        "Matthew 14 5 loaves and 2 fishes",
        "Luke 15 4 sheep",
    ] {
        let found = heard(&[said]);
        assert_eq!(found[0].len(), 1, "{said}");
        assert_eq!(found[0][0].1, GUESS, "{said}");
    }
    // After "Matthew" in the last fragment the same count is still a card.
    let found = heard(&["turn to Matthew", "25 10 virgins"]);
    assert!(found[1].iter().all(|(_, score)| *score < 0.8), "{found:?}");
}

#[test]
fn a_verse_with_a_verb_a_name_or_a_stop_after_it_still_queues() {
    for said in [
        "John 3 16 says",
        "Romans 8 28 tells us",
        "Psalm 23 1 reads",
        "John 3 16 teaches us",
        "John 3 16 Jesus said",
        "Genesis 1 1 In the beginning",
        "John 3:16 virgins",
        "Matthew 25 verse 10 virgins",
    ] {
        let found = heard(&[said]);
        assert!(
            found[0].iter().any(|(_, score)| *score >= 0.8),
            "{said}: {found:?}"
        );
    }
}

#[test]
fn more_reading_words_call_for_a_book_that_is_also_a_name() {
    for said in [
        &["The reading is from John", "chapter 3 verse 16"][..],
        &["Our first reading is from Acts", "2:38"],
        &["The scripture reading is from Acts", "chapter 2 verse 38"],
        &["Our scripture is Acts", "chapter 2 verse 38"],
        &["The lesson is from John", "chapter 3 verse 16"],
    ] {
        let last = heard(said).pop().unwrap();
        assert_eq!(last.len(), 1, "{said:?}");
        assert!(last[0].1 >= 0.8, "{said:?}");
    }
    let found = refs(&[
        "The scripture reading is from Acts",
        "chapter two",
        "verse thirty-eight",
    ]);
    assert_eq!(found[2], ["Acts 2:38"]);
    assert_eq!(refs(&["This is taken from Acts 2:38"])[0], ["Acts 2:38"]);
    // Without the cue the same words are talk.
    assert!(refs(&["John is from Ghana", "chapter 3 verse 16"])[0].is_empty());
    assert!(refs(&["Acts of kindness", "chapter 2 verse 38"])[0].is_empty());
}

#[test]
fn a_book_called_with_its_plural_name_shows_the_chapter_said_next() {
    for said in [
        &["taken from the book of Psalms,", "Psalm 23"][..],
        &[
            "Our text this morning is taken from the book of Psalms,",
            "Psalm 23",
        ],
    ] {
        let found = heard(said);
        assert_eq!(
            found[1],
            [("Psalms 23:1".to_owned(), SURE_CHAPTER)],
            "{said:?}"
        );
    }
    // Named alone, as its own sentence, the chapter is the text.
    assert_eq!(
        heard(&["Psalm 23"])[0],
        [("Psalms 23:1".to_owned(), SURE_CHAPTER)]
    );
}

#[test]
fn actually_takes_back_the_reference_before_it_when_a_new_one_follows() {
    assert_eq!(
        queued(&["Let's turn to Romans 8:28. Actually, let's go to Romans 12:1"]),
        [["Romans 12:1"]]
    );
    assert_eq!(
        queued(&["Romans 8:28 actually, Romans 12:1"]),
        [["Romans 12:1"]]
    );
    // Said as plain talk, "actually" takes nothing back.
    assert_eq!(queued(&["Romans 8:28 actually says"]), [["Romans 8:28"]]);
    assert_eq!(
        queued(&["Romans 8:28 is actually our verse"]),
        [["Romans 8:28"]]
    );
    // Nothing says why a second reference follows, so the first is a card.
    assert_eq!(
        queued(&["Romans 8:28 actually echoes Genesis 50:20"]),
        [["Genesis 50:20"]]
    );
}

#[test]
fn a_spoken_epistle_is_never_the_gospel() {
    for (said, book) in [
        ("The first epistle of John, chapter 1 verse 9", "1 John 1:9"),
        ("First letter of John 4:8", "1 John 4:8"),
        ("the first epistle of John chapter 4 verse 8", "1 John 4:8"),
        ("1st John 1:9", "1 John 1:9"),
        ("1ˢᵗ John 1:9", "1 John 1:9"),
        (
            "second letter to the Corinthians 5:17",
            "2 Corinthians 5:17",
        ),
        ("Paul's first letter to Timothy 2:5", "1 Timothy 2:5"),
        ("Peter's second letter 1:3", "2 Peter 1:3"),
        ("the second epistle of Peter 1:3", "2 Peter 1:3"),
        ("the book of First Kings 3:5", "1 Kings 3:5"),
    ] {
        assert_eq!(queued(&[said]), [[book]], "{said}");
    }
    assert_eq!(queued(&["John 3:16"]), [["John 3:16"]]);
    assert_eq!(heard(&["the Gospel of John chapter 3"])[0][0].0, "John 3:1");
}

#[test]
fn an_epistle_with_no_number_drops_john() {
    for said in [
        "the epistle of John 3:16",
        "the letter of John chapter 3 verse 16",
    ] {
        assert!(heard(&[said])[0].is_empty(), "{said}");
    }
}

#[test]
fn more_correction_phrases_replace_the_first_verse() {
    for said in [
        "John 3:16, pardon me, 3:17",
        "John 3:16, my bad, 3:17",
        "John 3:16, oh I'm wrong, it's 3:17",
        "John 3:16, let me correct myself, John 3:17",
    ] {
        assert_eq!(queued(&[said]), [["John 3:17"]], "{said}");
    }
}

#[test]
fn the_phrase_in_the_next_fragment_corrects() {
    for next in [
        "pardon me, 3:17",
        "my bad, 3:17",
        "let me correct myself, 3:17",
    ] {
        let found = heard(&["John 3:16", next]);
        assert_eq!(found[1], [("John 3:17".to_owned(), 1.0)], "{next}");
    }
}

#[test]
fn a_phrase_far_from_the_second_reference_does_not_drop_the_first() {
    for said in [
        "John 3:16 is what Jesus meant when he said Romans 5:8",
        "Read John 3:16. My bad, I skipped Romans 5:8 too",
        "John 3:16, I am wrong about this, Romans 5:8 is clearer",
    ] {
        assert_eq!(queued(&[said]), [["John 3:16", "Romans 5:8"]], "{said}");
    }
    // What the detector read before the shared list still corrects anywhere.
    for said in ["John 3:16 sorry Romans 5:8", "John 3:16 I mean Romans 5:8"] {
        assert_eq!(queued(&[said]), [["Romans 5:8"]], "{said}");
    }
}

#[test]
fn a_letter_word_right_before_john_does_not_drop_it() {
    assert_eq!(
        queued(&["In his letter John 3:16 is quoted"]),
        [["John 3:16"]]
    );
}

#[test]
fn an_epistle_split_across_fragments_is_never_the_gospel() {
    for (first, next, book) in [
        ("the first epistle of", "John 1:9", "1 John 1:9"),
        (
            "the first letter of",
            "John chapter 4 verse 8",
            "1 John 4:8",
        ),
        ("First epistle", "of John 4:8", "1 John 4:8"),
        ("first epistle of", "John 1:9", "1 John 1:9"),
        ("1ˢᵗ", "John 1:9", "1 John 1:9"),
        ("1st", "John 1:9", "1 John 1:9"),
        ("the second letter of", "John 1:5", "2 John 1:5"),
    ] {
        let found = queued(&[first, next]);
        assert_eq!(found[1], [book], "{first} / {next}");
        assert!(found[0].is_empty(), "{first}");
    }
    assert_eq!(queued(&["Let's read", "John 3:16"])[1], ["John 3:16"]);
}

#[test]
fn his_first_letter_leaves_the_gospel() {
    let found = queued(&[
        "in the Gospel of John chapter 3",
        "and in his first letter chapter 4 verse 8",
    ]);
    assert_eq!(found[1], ["1 John 4:8"]);
    assert!(queued(&["in his first epistle, chapter 4 verse 8"])[0].is_empty());
    assert_eq!(queued(&["In his letter John 3:16"]), [["John 3:16"]]);
}

#[test]
fn a_time_after_a_correction_is_not_a_verse() {
    for said in [
        "Luke 15:11, sorry, it's 11 30 already",
        "John 3:16, sorry, it's 9 30, we must close",
        "John 3:16, my bad, it's 9 30",
    ] {
        let found = queued(&[said]);
        assert!(
            found[0].len() == 1 && !found[0][0].ends_with(":30"),
            "{said}: {found:?}"
        );
    }
    assert_eq!(
        queued(&["John 3:16, oh I'm wrong, it's 3:17"]),
        [["John 3:17"]]
    );
    let found = heard(&["Romans 8:28", "I'm wrong.", "It's 8:38"]);
    assert_eq!(found[2][0].0, "Romans 8:38");
}

#[test]
fn pardon_only_corrects_right_before_the_next_reference() {
    assert_eq!(
        queued(&["John 3:16. Pardon me, I skipped Romans 5:8"]),
        [["John 3:16", "Romans 5:8"]]
    );
    assert_eq!(
        queued(&["John 3:16, my bad, that was John 3:17"]),
        [["John 3:17"]]
    );
    assert_eq!(
        queued(&["John 3:16, pardon me, that was John 3:17"]),
        [["John 3:17"]]
    );
}

#[test]
fn a_bare_pair_after_its_is_a_time_but_after_i_mean_a_correction() {
    for said in [
        "John 3:16, sorry, it's 11 30 already",
        "John 3:16, sorry, it's 4 16",
        "John 3:16, it is 4 16",
    ] {
        assert_eq!(queued(&[said]), [["John 3:16"]], "{said}");
    }
    for said in [
        "John 3:16, sorry, I mean 4 16",
        "John 3:16, sorry, 4 16",
        "John 3:16, I meant 4 16",
        "John 3:16, sorry, it's 4:16",
    ] {
        assert_eq!(queued(&[said]), [["John 4:16"]], "{said}");
    }
}

#[test]
fn an_unnumbered_letter_split_across_fragments_is_not_the_gospel() {
    for (first, next) in [
        ("the epistle of", "John 1:9"),
        ("The Letter of", "John 3:16"),
        ("in his epistle", "John 3:16"),
        ("his epistle,", "John 3:16"),
    ] {
        assert!(queued(&[first, next])[1].is_empty(), "{first} / {next}");
    }
    // One fragment says the same, and a plain letter or a full stop is no cue.
    assert!(queued(&["the epistle of John 1:9"])[0].is_empty());
    assert_eq!(
        queued(&["He wrote a letter", "John 3:16 says"])[1],
        ["John 3:16"]
    );
    assert_eq!(queued(&["the epistle.", "John 3:16"])[1], ["John 3:16"]);
}

/// Joins `first`, `mark` and `rest` four ways of punctuating, three ways of
/// splitting fragments, as written and lower case. `check` gets the fragments.
fn grid(first: &str, mark: &str, rest: &str, mut check: impl FnMut(&[&str], usize)) {
    for sep in [", ", ". ", " ", " - "] {
        for split in 0..3 {
            let text = match split {
                0 => format!("{first}{sep}{mark}{sep}{rest}"),
                1 => format!("{first} || {mark}{sep}{rest}"),
                _ => format!("{first}{sep}{mark} || {rest}"),
            };
            for text in [text.clone(), text.to_lowercase()] {
                let fragments: Vec<&str> = text.split(" || ").collect();
                check(&fragments, split);
            }
        }
    }
}

fn all_queued(fragments: &[&str]) -> Vec<String> {
    queued(fragments).into_iter().flatten().collect()
}

#[test]
fn grid_a_correction_queues_the_corrected_verse_or_nothing_new() {
    for (mark, _) in parser::marker_texts() {
        grid("John 3 16", &mark, "4 16", |fragments, _| {
            let got = all_queued(fragments);
            let ok = got.iter().all(|v| v == "John 3:16" || v == "John 4:16");
            assert!(ok, "{fragments:?}: {got:?}");
        });
        grid("John 3:16", &mark, "3:17", |fragments, _| {
            let got = all_queued(fragments);
            let ok = got.iter().all(|v| v == "John 3:16" || v == "John 3:17");
            assert!(ok, "{fragments:?}: {got:?}");
        });
    }
}

#[test]
fn grid_e_a_time_after_a_marker_never_queues() {
    for (mark, _) in parser::marker_texts() {
        for rest in [
            "it's 3 30 already",
            "it's 3:30 now",
            "it's 12:15",
            "it's 10 to 12",
        ] {
            grid("John 3 16", &mark, rest, |fragments, _| {
                let got = all_queued(fragments);
                assert!(
                    got.iter().all(|v| v == "John 3:16"),
                    "{fragments:?}: {got:?}"
                );
            });
        }
    }
}

#[test]
fn grid_f_words_between_a_letter_and_john_are_skipped() {
    let skips = [
        "St",
        "St.",
        "Saint",
        "the apostle",
        "general",
        ",",
        ":",
        "-",
        "um",
        "uh",
        "er",
    ];
    for skip in skips {
        for lead in [
            "The first epistle of",
            "In the first letter",
            "the first letter of",
        ] {
            let text = format!("{lead} {skip} John 4 8");
            for case in [text.clone(), text.to_lowercase()] {
                let got = all_queued(&[&case]);
                assert!(!got.iter().any(|v| v == "John 4:8"), "{case}: {got:?}");
            }
            let apart = [format!("{lead} {skip}"), "John 4 8".to_owned()];
            let got = all_queued(&[&apart[0], &apart[1]]);
            assert!(!got.iter().any(|v| v == "John 4:8"), "{apart:?}: {got:?}");
            let apart = [lead.to_owned(), format!("{skip} John 4 8")];
            let got = all_queued(&[&apart[0], &apart[1]]);
            assert!(!got.iter().any(|v| v == "John 4:8"), "{apart:?}: {got:?}");
        }
    }
}

#[test]
fn a_letter_of_another_author_does_not_carry_to_john() {
    for owner in ["Paul's", "Peter's", "my", "Paul in his"] {
        let said = format!("In {owner} first letter");
        let got = queued(&["John 3:16", &said, "verse 4"]);
        assert!(got[2].is_empty(), "{owner}: {got:?}");
    }
}

#[test]
fn grid_unknown_fillers_between_two_verses_leave_a_card() {
    for word in [
        "uh", "ehm", "eh", "honestly", "listen", "brethren", "church", "or",
    ] {
        let said = format!("John 3 16, {word}, 3 17");
        let got = last_heard(&[&said]);
        assert!(
            !got.iter().any(|name| name.ends_with("auto")),
            "{said}: {got:?}"
        );
    }
    for said in [
        "Romans 8 28 or 8 38",
        "Romans 8 28, maybe 38",
        "Romans 8 28, possibly",
    ] {
        let got = last_heard(&[said]);
        assert!(
            !got.iter().any(|name| name.ends_with("auto")),
            "{said}: {got:?}"
        );
    }
}

#[test]
fn a_hedge_after_a_fixed_verse_keeps_it_a_card() {
    let got = last_heard(&["John 3 16, sorry, 3 17 maybe"]);
    assert!(!got.iter().any(|name| name.ends_with("auto")), "{got:?}");
}

#[test]
fn make_that_and_sorry_church_pick_the_second_verse() {
    for said in ["John 3 16, make that 3 17", "John 3 16, sorry church, 3 17"] {
        assert_eq!(last_heard(&[said]), ["John 3:17 auto"], "{said}");
    }
}

#[test]
fn a_fix_that_names_a_book_holds_the_first_verse_back() {
    let got = heard(&["John 3 16, sorry, Romans", "8 28"]);
    assert!(got[0].iter().all(|(_, score)| *score < 0.8), "{got:?}");
    let romans = got[1]
        .iter()
        .any(|(name, score)| name == "Romans 8:28" && *score >= 0.8);
    assert!(romans, "{got:?}");
}

#[test]
fn plain_verse_calls_keep_their_queue() {
    assert_eq!(
        last_heard(&["Turn with me to John 3 16"]),
        ["John 3:16 auto"]
    );
    assert_eq!(last_heard(&["John 3 16 says"]), ["John 3:16 auto"]);
    assert_eq!(queued(&["John 3:16", "verse 17"])[1], ["John 3:17"]);
    assert!(queued(&["Psalm 91 verse 1", "to verse 4"])[1].is_empty());
}

#[test]
fn a_plan_word_explains_a_second_verse_like_and_does() {
    for (said, first) in [
        ("John 3 16, then 17", "John 3:16"),
        ("Romans 8 28, then 8 29", "Romans 8:28"),
        ("Matthew 6 9 then 6 10", "Matthew 6:9"),
        ("Romans 8 28 followed by 8 29", "Romans 8:28"),
        ("John 3 16, and 3 17", "John 3:16"),
    ] {
        assert_eq!(last_heard(&[said]), [format!("{first} auto")], "{said}");
    }
}

#[test]
fn plain_verse_calls_stay_queued_with_whatever_follows() {
    for (said, first) in [
        ("Turn with me to John 3 16", "John 3:16"),
        ("John 3 16 says", "John 3:16"),
        ("Open your Bibles to Romans 8 28", "Romans 8:28"),
        ("Psalm 23 1 to 6", "Psalms 23:1"),
        ("Romans 8 28 through 39", "Romans 8:28"),
        ("John 3 16 and 17", "John 3:16"),
        ("John 3 16, it's a famous verse", "John 3:16"),
        ("Genesis 1 1, in the beginning God created", "Genesis 1:1"),
        ("John chapter 3 verse 16", "John 3:16"),
        ("Acts 2 38, 2 people were baptised", "Acts 2:38"),
        ("Isaiah 53 5, 7 days later", "Isaiah 53:5"),
        ("John 3 16 at 10 30 we will pray", "John 3:16"),
        ("Matthew 5 3, the beatitudes, 12 of them", "Matthew 5:3"),
        ("John 3 16, please stand", "John 3:16"),
        ("John 3 16, Pastor Mensah will read", "John 3:16"),
        ("First Corinthians 13 4 to 7", "1 Corinthians 13:4"),
        ("John 3 16, page 245", "John 3:16"),
        ("John 3 16, the first and last verse", "John 3:16"),
        ("John 3 16, 3 stanzas", "John 3:16"),
        ("Look at Ephesians 2 8, 3 points", "Ephesians 2:8"),
        ("Romans 5 8, then we pray", "Romans 5:8"),
    ] {
        assert_eq!(last_heard(&[said]), [format!("{first} auto")], "{said}");
    }
    assert_eq!(
        last_heard(&["Read John 3 16, then Romans 5 8"]),
        ["John 3:16 auto", "Romans 5:8 auto"]
    );
    assert_eq!(
        last_heard(&["John 3 16, then Romans 5 8, then Psalm 23 1"]),
        ["John 3:16 auto", "Romans 5:8 auto", "Psalms 23:1 auto"]
    );
}

#[test]
fn a_second_bare_reference_after_unlisted_words_is_only_a_card() {
    for between in ["my friend", "right here", "so quietly", "in the morning"] {
        let one = format!("Romans 8 28, {between}, 8 38");
        assert_eq!(all_queued(&[&one]), Vec::<String>::new(), "{one}");
    }
    for between in ["um", "church", "everyone"] {
        let first = format!("Romans 8 28, {between},");
        let split = [first.as_str(), "8 38"];
        assert!(
            !all_queued(&split).contains(&"Romans 8:28".to_string()),
            "{split:?}"
        );
    }
}

#[test]
fn a_second_reference_that_names_its_book_after_unlisted_words_is_a_card_too() {
    for between in ["my friend", "quietly", "right here"] {
        let one = format!("John 3 16, {between}, Romans 5 8");
        assert_eq!(all_queued(&[&one]), ["Romans 5:8"], "{one}");
    }
    assert_eq!(
        all_queued(&["John 3 16, my brother, Romans 5 8"]),
        ["Romans 5:8"]
    );
}

#[test]
fn a_connector_keeps_both_references_queued() {
    for connector in [
        "and then",
        "then",
        "followed by",
        "after that",
        "next",
        "plus",
        "also",
    ] {
        let named = format!("John 3 16, {connector} Romans 5 8");
        assert_eq!(
            all_queued(&[&named]),
            ["John 3:16", "Romans 5:8"],
            "{named}"
        );
        let bare = format!("John 3 16, {connector} 17");
        assert!(
            all_queued(&[&bare]).contains(&"John 3:16".to_string()),
            "{bare}"
        );
    }
    for connector in ["as well as", "plus"] {
        let named = format!("John 3 16 {connector} Romans 5 8");
        assert_eq!(
            all_queued(&[&named]),
            ["John 3:16", "Romans 5:8"],
            "{named}"
        );
    }
    assert_eq!(
        all_queued(&["read Romans 8 28, then we sing 63"]),
        ["Romans 8:28"]
    );
}

#[test]
fn a_range_or_repeat_keeps_the_reference_queued() {
    for text in ["John 3 16 to 18", "John 3 16 and 17", "John 3 16, 3 16"] {
        assert!(
            all_queued(&[text]).contains(&"John 3:16".to_string()),
            "{text}"
        );
    }
}

#[test]
fn verse_n_after_a_reference_is_a_second_item() {
    for between in ["my friend", "quietly", "church"] {
        let one = format!("Romans 8 28, {between}, verse 38");
        assert!(
            !all_queued(&[&one]).contains(&"Romans 8:28".to_string()),
            "{one}"
        );
        let chapter = format!("Romans 8 28, {between}, chapter 5 verse 8");
        assert!(
            !all_queued(&[&chapter]).contains(&"Romans 8:28".to_string()),
            "{chapter}"
        );
    }
    let split = ["Romans 8 28, church,", "verse 38"];
    assert!(!all_queued(&split).contains(&"Romans 8:28".to_string()));
    let split = ["Romans 8 28, church,", "chapter 5 verse 8"];
    assert!(!all_queued(&split).contains(&"Romans 8:28".to_string()));
    assert!(all_queued(&["Romans 8 28, then verse 38"]).contains(&"Romans 8:28".to_string()));
}

#[test]
fn a_reference_ending_on_a_filler_waits_for_the_next_fragment() {
    for tail in ["um,", "uh,", "church,", "everyone,"] {
        let first = format!("Romans 8 28, {tail}");
        let none = heard(&[&first, "let us pray"]);
        assert!(none[0].iter().all(|(_, score)| *score < 0.8), "{first}");
        assert!(none[1]
            .iter()
            .any(|(name, score)| name == "Romans 8:28" && *score >= 0.8));
    }
    let second = heard(&["Romans 8 28, church,", "8 38"]);
    assert!(second
        .iter()
        .flatten()
        .all(|(name, score)| name != "Romans 8:28" || *score < 0.8));
}

fn steps(detector: &mut DirectDetector, steps: &[(&str, u64)]) -> Vec<Vec<(String, f64)>> {
    let start = Instant::now();
    steps
        .iter()
        .map(|(text, at)| {
            let now = start + Duration::from_secs(*at);
            let found = detector.detect_at(text, now);
            found
                .into_iter()
                .map(|found| (found.verse_ref.book_name, found.confidence))
                .collect()
        })
        .collect()
}

fn full(found: &[(String, f64)], name: &str) -> bool {
    found
        .iter()
        .any(|(said, score)| said.starts_with(name) && *score >= 0.8)
}

#[test]
fn a_held_reference_is_decided_by_a_fragment_until_it_is_too_old() {
    for (second, at, queued) in [
        ("let us pray", 4, true),
        ("let us pray", 9, true),
        ("let us pray", 11, true),
        ("let us pray", 18, true),
        ("let us pray", 25, false),
    ] {
        let got = steps(
            &mut DirectDetector::new(),
            &[("Romans 8 28, um,", 0), (second, at)],
        );
        assert!(!full(&got[0], "Romans"), "{got:?}");
        assert_eq!(full(&got[1], "Romans"), queued, "{at}: {got:?}");
    }
}

fn after_silence(held: &[(&str, u64)], tick: u64) -> Vec<(String, f64)> {
    let mut detector = DirectDetector::new();
    steps(&mut detector, held);
    let now = Instant::now() + Duration::from_secs(tick);
    detector
        .release_held(now)
        .into_iter()
        .map(|found| (found.verse_ref.book_name, found.confidence))
        .collect()
}

#[test]
fn a_trailing_reference_is_released_when_time_passes_with_no_fragment() {
    for first in [
        "Turn to John 3 16, church",
        "Romans 8 28, um,",
        "John 3 16,",
    ] {
        let book = if first.starts_with('R') {
            "Romans"
        } else {
            "John"
        };
        assert!(after_silence(&[(first, 0)], 5).is_empty(), "{first}");
        assert!(full(&after_silence(&[(first, 0)], 11), book), "{first}");
        assert!(full(&after_silence(&[(first, 0)], 18), book), "{first}");
        assert!(after_silence(&[(first, 0)], 25).is_empty(), "{first}");
        // The same detection the next plain fragment releases.
        let next = steps(
            &mut DirectDetector::new(),
            &[(first, 0), ("let us pray", 9)],
        );
        assert_eq!(after_silence(&[(first, 0)], 11), next[1], "{first}");
    }
}

#[test]
fn a_reference_is_released_by_time_only_once() {
    let mut detector = DirectDetector::new();
    detector.detect_at("Turn to John 3 16, church", Instant::now());
    let at = |s| Instant::now() + Duration::from_secs(s);
    assert_eq!(detector.release_held(at(11)).len(), 1);
    assert!(detector.release_held(at(12)).is_empty());
    assert!(detector.detect("let us pray").is_empty());
}

#[test]
fn a_split_no_not_one_quotes_the_verse_and_queues_like_the_joined_form() {
    let mut detector = DirectDetector::new();
    detector.detect("Turn to Romans 3:10, no,");
    let found = detector.detect("not one");
    assert!(found
        .iter()
        .any(|d| d.verse_ref.book_name == "Romans" && d.confidence > GUESS));
    let today = DirectDetector::new().detect("Turn to Romans 3:10, no, not today");
    assert!(today.iter().all(|d| d.confidence <= GUESS));
}

#[test]
fn a_reference_held_by_an_open_refusal_or_correction_is_not_released_by_time() {
    for first in [
        "John 3 16, not",
        "John 3 16, I mean",
        "Romans 8 28, sorry, Romans",
        "Turn to John 3 16, no,",
    ] {
        for tick in [5, 11, 30] {
            let got = after_silence(&[(first, 0)], tick);
            assert!(
                !full(&got, "John") && !full(&got, "Romans"),
                "{first} {tick}: {got:?}"
            );
        }
    }
}

#[test]
fn a_hold_kept_alive_by_connectors_still_ends_a_window_after_it_began() {
    let held = [("Turn to John 3 16, and", 0), ("and", 6)];
    let mut plain = held.to_vec();
    plain.push(("let us pray", 9));
    assert!(full(&steps(&mut DirectDetector::new(), &plain)[2], "John"));
    plain[2] = ("let us pray", 12);
    let got = steps(&mut DirectDetector::new(), &plain);
    assert!(!full(&got[2], "John"), "{got:?}");
    // A bare "and" is still open when time passes, so it stays a card.
    assert!(after_silence(&held, 11).is_empty());
}

#[test]
fn a_stale_hold_is_dropped_not_released_long_after_the_window() {
    assert!(after_silence(&[("Turn to John 3 16, church", 0)], 70).is_empty());
}

#[test]
fn a_filler_keeps_the_hold_but_not_past_the_late_limit() {
    let got = steps(
        &mut DirectDetector::new(),
        &[("Romans 8 28, um,", 0), ("uh", 5), ("let us pray", 8)],
    );
    assert!(full(&got[2], "Romans"), "{got:?}");
    let got = steps(
        &mut DirectDetector::new(),
        &[("Romans 8 28, um,", 0), ("uh", 8), ("let us pray", 12)],
    );
    assert!(full(&got[2], "Romans"), "{got:?}");
    let got = steps(
        &mut DirectDetector::new(),
        &[("Romans 8 28, um,", 0), ("uh", 8), ("let us pray", 70)],
    );
    assert!(!full(&got[2], "Romans"), "{got:?}");
}

#[test]
fn reset_drops_a_held_reference() {
    let mut detector = DirectDetector::new();
    detector.detect("Turn to John 3 16,");
    detector.reset();
    let next = detector.detect("let us pray");
    assert!(next.is_empty(), "{next:?}");
}

#[test]
fn a_released_reference_is_never_held_again() {
    let got = steps(
        &mut DirectDetector::new(),
        &[
            ("Turn to John 3 16,", 0),
            ("for 3 days,", 3),
            ("and so on", 5),
        ],
    );
    assert!(full(&got[1], "John"), "{got:?}");
    assert!(got[2].is_empty(), "{got:?}");
    // A new reference in the releasing fragment is held on its own.
    let got = steps(
        &mut DirectDetector::new(),
        &[
            ("Turn to John 3 16,", 0),
            ("and Romans 5 8,", 3),
            ("let us pray", 5),
        ],
    );
    assert!(full(&got[1], "John") && !full(&got[1], "Romans"), "{got:?}");
    assert!(full(&got[2], "Romans"), "{got:?}");
}

#[test]
fn a_connector_after_the_hold_releases_the_held_reference() {
    for next in [
        "and Romans 5 8",
        "and also Romans 5 8",
        "then 1 John 4 8",
        "and 17",
        "then hymn 120",
        "hymn 120",
    ] {
        let got = steps(
            &mut DirectDetector::new(),
            &[("Read John 3 16,", 0), (next, 3)],
        );
        assert!(full(&got[1], "John"), "{next}: {got:?}");
    }
    // "Read John 3 16, 17" is the range, so the split reads the same.
    let got = steps(
        &mut DirectDetector::new(),
        &[("Read John 3 16,", 0), ("17", 3)],
    );
    assert!(full(&got[1], "John"), "{got:?}");
    // A verse from another chapter with no connector is the newest call, and it goes out
    // alone: the held John is already a card.
    let got = steps(
        &mut DirectDetector::new(),
        &[("Read John 3 16,", 0), ("Romans 5 8", 3)],
    );
    assert!(full(&got[1], "Romans") && !full(&got[1], "John"), "{got:?}");
    let got = steps(
        &mut DirectDetector::new(),
        &[("Read John 3 16,", 0), ("maybe 17", 3)],
    );
    assert!(!full(&got[1], "John"), "{got:?}");
}

#[test]
fn a_range_ending_on_a_book_number_is_only_a_card() {
    let found = DirectDetector::new().detect("Romans 12 1, 2");
    assert_eq!(found[0].verse_ref.verse_end, Some(2));
    assert!(found[0].confidence < 0.8);
}

#[test]
fn a_list_counting_up_by_one_reads_as_a_range() {
    for (said, end) in [
        ("John 3 16, 17 and 18", 18),
        ("Isaiah 40 3, 4 and 5", 5),
        ("John 3:16, 17", 17),
    ] {
        let found = DirectDetector::new().detect(said);
        let verse = &found[0].verse_ref;
        assert!(found[0].confidence >= 0.8, "{said}: {found:?}");
        assert_eq!(verse.verse_end, Some(end), "{said}");
    }
    for said in [
        "Romans 12 1, 3",
        "John 3 16, 17 and 19",
        "Isaiah 40 3, 5 and 6",
    ] {
        let found = DirectDetector::new().detect(said);
        assert!(
            found.iter().all(|found| found.confidence < 0.8),
            "{said}: {found:?}"
        );
    }
}

#[test]
fn a_long_aside_before_a_bare_second_reference_leaves_a_card() {
    for said in [
        "Romans 8 28, as it happens in my own life, 8 38",
        "Psalm 91 1, or so I was taught years ago, verse 2",
        "John 3 16, if I remember well, chapter 5 verse 8",
        "Genesis 1 1, if I recall, John 3 16",
    ] {
        let first = said.split(',').next().unwrap();
        assert!(
            !all_queued(&[said]).iter().any(|v| first.contains(&v[..3])),
            "{said}"
        );
    }
    for said in [
        "John 3 16, we will read it 2 times",
        "Romans 8 28, see you at 7 30",
    ] {
        assert_eq!(all_queued(&[said]).len(), 1, "{said}");
    }
}

#[test]
fn a_comma_after_the_item_holds_it_whatever_the_words_are() {
    for (first, next) in [
        ("Psalm 91 1, ehm,", "verse 2"),
        ("Romans 8 28,", "maybe 8 38"),
        ("John 3 16, well now,", "17"),
    ] {
        let got = heard(&[first, next]);
        assert!(
            got[0].iter().all(|(_, score)| *score < 0.8),
            "{first}: {got:?}"
        );
    }
    let plain = heard(&["Romans 8 28, ehm,", "let us pray"]);
    assert!(plain[1]
        .iter()
        .any(|(name, score)| name == "Romans 8:28" && *score >= 0.8));
    assert_eq!(last_heard(&["Romans 8 28"]), ["Romans 8:28 auto"]);
}

fn nothing_queued(fragments: &[&str]) {
    assert!(queued(fragments).iter().all(Vec::is_empty), "{fragments:?}");
}

#[test]
fn a_time_said_as_a_correction_is_not_a_verse() {
    assert_eq!(
        queued(&["John 3 16", "sorry, it's 11 30"]),
        [vec!["John 3:16"], vec![]]
    );
    assert_eq!(
        queued(&["Romans 8 28", "sorry, it's 12 15"]),
        [vec!["Romans 8:28"], vec![]]
    );
    assert_eq!(queued(&["John 3 16", "sorry, it's 3 17"])[1], ["John 3:17"]);
}

#[test]
fn a_correction_cut_in_two_does_not_queue_its_first_half() {
    for talk in [
        &["Romans 8 28", "sorry, 8", "38"][..],
        &["John 3 16", "no, 3", "17"],
        &["Romans 8 28, sorry, 8", "38"],
    ] {
        let found = queued(talk);
        assert!(
            found.iter().flatten().all(|name| name != "Romans 8:8"),
            "{talk:?}"
        );
        assert!(
            found.iter().flatten().all(|name| name != "John 3:3"),
            "{talk:?}"
        );
    }
    assert!(queued(&["Romans 8 28, sorry, 8", "38"])[0].is_empty());
}

#[test]
fn a_whole_correction_still_queues() {
    assert_eq!(
        queued(&["Ephesians 4 12", "no, I mean 4 32"])[1],
        ["Ephesians 4:32"]
    );
}

#[test]
fn a_lone_number_correction_never_queues_whatever_follows() {
    for talk in [
        &["Isaiah 53 5", "sorry, 6", "6, all we like sheep"][..],
        &["John 3 16", "sorry, 17", "17"],
        &["John 3 16", "sorry, 17", "16"],
        &["John 3 16", "sorry, 17", "let us pray"],
        &["Psalm 91 1", "sorry, 9", "1"],
        &["Romans 8 28, sorry, 8", "let me find it"],
        &["John 3 16, sorry, 3", "let me get there"],
        &["Mark 4 39", "sorry, 4", "let's sing hymn 4"],
        &[
            "Romans 8 28",
            "sorry, 8",
            "people have joined us online, welcome",
        ],
        &["Romans 8 28", "sorry, 8", "38"],
        &["Romans 8 28", "sorry, 8", "um, 38"],
    ] {
        let found = queued(talk);
        let verses = found[1..]
            .iter()
            .flatten()
            .filter(|name| !name.starts_with("Hymn"));
        assert_eq!(verses.count(), 0, "{talk:?} {found:?}");
    }
    // It stays a card for its most likely reading.
    let found = heard(&["John 3 16", "sorry, 17"]);
    assert_eq!(found[1].len(), 1, "{found:?}");
    assert_eq!(found[1][0].0, "John 3:17");
    assert!(found[1][0].1 < 0.8);
}

#[test]
fn a_range_ending_a_fragment_waits_for_a_book_number() {
    for (next, book) in [
        ("Corinthians 5 17", "2 Corinthians 5:17"),
        ("Chronicles 7 14", "2 Chronicles 7:14"),
    ] {
        let found = queued(&["Romans 12 1, 2", next]);
        assert!(found[0].is_empty(), "{next}");
        assert_eq!(found[1], [book], "{next}");
    }
    nothing_queued(&["Romans 12 1, 2 Corinth"]);
    assert_eq!(
        queued(&["Romans 12 1, 2", "let us pray"])[1],
        ["Romans 12:1"]
    );
}

#[test]
fn a_range_waits_only_for_books_that_have_no_plain_form() {
    for next in ["John 1 9", "John chapter 1 verse 9"] {
        assert_eq!(queued(&["Romans 12 1, 2", next])[1], ["John 1:9"], "{next}");
    }
    for (next, book) in [
        ("Corinthians chapter 5 verse 17", "2 Corinthians 5:17"),
        ("Timothy 3 16", "2 Timothy 3:16"),
        ("Peter chapter 2 verse 9", "2 Peter 2:9"),
        ("Samuel 3 4", "2 Samuel 3:4"),
        ("Kings 3 4", "2 Kings 3:4"),
        ("Thessalonians 3 3", "2 Thessalonians 3:3"),
        ("Thessalonians chapter 3 verse 3", "2 Thessalonians 3:3"),
    ] {
        assert_eq!(queued(&["Romans 12 1, 2", next])[1], [book], "{next}");
    }
    // 2 Thessalonians has three chapters, so chapter 4 can't be its own.
    assert_eq!(
        queued(&["Romans 12 1, 2", "Thessalonians 4 16"])[1],
        Vec::<String>::new()
    );
}

#[test]
fn the_look_back_stops_at_the_end_of_a_sentence() {
    assert_eq!(
        queued(&["Last week was hard. Turn to Romans 8:28."]),
        [["Romans 8:28"]]
    );
    assert_eq!(
        queued(&["Jesus Christ the same yesterday, today and forever. Hebrews 13:8."]),
        [["Hebrews 13:8"]]
    );
    assert!(queued(&["Last week we read Romans 8:28"])[0].is_empty());
}

#[test]
fn a_title_or_a_clock_dot_does_not_end_the_sentence_before_a_reference() {
    for said in [
        "Last Sunday, Dr. Owusu taught us John 3:16",
        "Last week Rev. Mensah read John 3:16",
        "Last week at 10.30 we read John 3:16",
        "Last Sunday St. Paul's choir read John 3:16",
    ] {
        assert!(queued(&[said])[0].is_empty(), "{said}");
        assert_eq!(heard(&[said])[0][0].0, "John 3:16", "{said}");
    }
}

#[test]
fn a_real_full_stop_still_ends_the_sentence_before_a_reference() {
    for said in [
        "We read Romans 8:28 last week. Now John 3:16",
        "Last week was good. John 3:16",
    ] {
        let found = heard(&[said]);
        assert!(
            found[0].iter().any(|(n, s)| n == "John 3:16" && *s >= 0.8),
            "{said}"
        );
    }
}

#[test]
fn a_short_title_before_a_name_does_not_end_the_sentence() {
    for said in [
        "Last week Prof. Boateng read John 3:16",
        "Last week Bro. Kofi read John 3:16",
        "Last week Sis. Ama read John 3:16",
        "Last week Pst. Mensah read John 3:16",
        "Last week Sr. Efua read John 3:16",
        "Last week Apst. Mensah read John 3:16",
        "Last week Evang. Mensah read John 3:16",
        "Last week Dcn. Mensah read John 3:16",
    ] {
        assert!(queued(&[said])[0].is_empty(), "{said}");
    }
    // "God." is no title, so the past talk before it says nothing about the new verse.
    let said = "We studied this last week, praise God. Turn to Romans 8:28";
    assert!(!queued(&[said])[0].is_empty(), "{said}");
}

#[test]
fn past_talk_in_the_previous_fragment_keeps_the_verse_a_card() {
    for said in [
        &["Last week we read", "John 3:16"][..],
        &["Last week we looked at", "John 3:16"],
        &["We looked at this last week", "John 3:16"],
        &["last Sunday we read from", "Romans 8:28"],
        &["Last Sunday at 9 am we read John 3:16"],
        &["Last week Mr. and Mrs. Boateng read John 3:16"],
    ] {
        assert!(queued(said).last().unwrap().is_empty(), "{said:?}");
    }
}

#[test]
fn a_past_sentence_split_at_every_word_never_queues() {
    let sentence = "Last week we read from John 3:16";
    let words: Vec<&str> = sentence.split(' ').collect();
    for i in 1..words.len() - 2 {
        let (a, b) = (words[..i].join(" "), words[i..].join(" "));
        assert!(queued(&[&a, &b]).last().unwrap().is_empty(), "{a} || {b}");
    }
}

#[test]
fn a_plain_lead_in_in_the_previous_fragment_still_queues() {
    for said in [
        &["Let us turn to", "John 3:16"][..],
        &["Turn with me to", "Romans 8:28"],
        &["Please open your Bibles to", "John 3:16"],
        &["Last week was great. Turn with me to", "John 3:16"],
    ] {
        assert_eq!(queued(said).last().unwrap().len(), 1, "{said:?}");
    }
}

#[test]
fn past_talk_is_forgotten_when_old_or_after_a_stop() {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    detector.detect_at("Last week we read", t0);
    let late = detector.detect_at("John 3:16", t0 + Duration::from_secs(12));
    assert!(late.iter().any(|d| d.confidence >= 0.8));
    let mut detector = DirectDetector::new();
    detector.detect_at("Last week we read", t0);
    let soon = detector.detect_at("John 3:16", t0 + Duration::from_secs(2));
    assert!(soon.iter().all(|d| d.confidence < 0.8));
    let mut detector = DirectDetector::new();
    detector.detect_at("Last week we read", t0);
    detector.reset();
    let after = detector.detect_at("John 3:16", t0 + Duration::from_secs(2));
    assert!(after.iter().any(|d| d.confidence >= 0.8));
}

#[test]
fn a_time_of_day_before_a_past_sentence_does_not_release_the_verse() {
    for said in [
        &["Last Sunday 9:30 we read John 3:16"][..],
        &["Last week Easter 9:30 we read John 3:16"],
        &["Yesterday at Bible Study 6:30 we read John 3:16"],
        &["Last week Sunday 10:00 Pastor read Psalm 23:1"],
    ] {
        assert!(queued(said).last().unwrap().is_empty(), "{said:?}");
    }
}

#[test]
fn the_second_verse_of_a_past_list_is_a_card() {
    for said in [
        &["Last year in Matthew 5:3 and Matthew 5:4 we saw the beatitudes"][..],
        &["Last week we read Romans 8:28 and John 3:16"],
        &["Last week we read Romans 8:28 then John 3:16"],
        &["Last week we read Romans 8:28", "and John 3:16"],
        &["Last week we read Philippians 4:13 and Romans 8:28"],
    ] {
        assert!(queued(said).iter().all(Vec::is_empty), "{said:?}");
    }
}

#[test]
fn a_word_for_now_ends_the_look_back() {
    for said in [
        &["We read John 3:16 last week. Today turn to Romans 8:28"][..],
        &["Last week we read Romans 8 and today turn to John 3:16"],
        &["Last week we read", "Romans 8 and today turn to John 3:16"],
        &["Last week we read Romans 8 and this morning turn to John 3:16"],
        &["Last week we read Romans 8 and tonight turn to John 3:16"],
        &[
            "Last week we read",
            "Romans 8 and today",
            "turn to John 3:16",
        ],
    ] {
        assert_eq!(queued(said).last().unwrap().len(), 1, "{said:?}");
    }
    assert_eq!(
        queued(&["John 3:16 last week, today John 3:17"])[0].len(),
        1
    );
}

#[test]
fn a_lead_in_does_not_end_past_talk() {
    // A lead-in does not end past talk, only a time for now does. These are cards.
    for said in [
        &[
            "We thank God for those who came last week",
            "please turn with me to John 3:16",
        ][..],
        &["I didn't preach last week", "turn with me to John 3:16"],
        &["Last week I said", "turn to John 3:16"],
        &[
            "last week the pastor told us to",
            "turn with me to john 3 16",
        ],
        &["Last Sunday we were asked to", "open to Romans 8:28"],
        &["Last week, as we now know, we read John 3:16."],
        &["Last week we looked at, now where was it, Romans 8:28."],
        &["Last week we looked at now where was it Romans 8:28"],
        &["Last week we read", "now let me see", "John 3:16"],
        &["Last Sunday, and I remember it like it was today, we read John 3:16."],
        &["Last week we read, and I said it then as I say it now, John 3:16"],
        &["Earlier this week we read John 3:16."],
        &["Two weeks ago we read John 3:16."],
        &["This past week we read John 3:16 in Bible study."],
    ] {
        assert!(queued(said).last().unwrap().is_empty(), "{said:?}");
    }
    assert_eq!(
        queued(&[
            "last week we talked about grace",
            "and this morning I want us to",
            "turn to John 3:16",
        ])
        .last()
        .map(Vec::len),
        Some(1)
    );
    for said in [
        &["Last week we read", "John 3:16"][..],
        &["Last week we read from", "Romans 8:28"],
        &[
            "We thank God for those who came last week",
            "we read John 3:16",
        ],
    ] {
        assert!(queued(said).last().unwrap().is_empty(), "{said:?}");
    }
}

#[test]
fn this_week_turns_the_talk_to_now() {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    let mut last = Vec::new();
    for text in [
        "Last week we read",
        "John 3:16",
        "and this week",
        "John 3:17",
    ] {
        last = detector.detect_at(text, t0);
    }
    assert!(last.iter().any(|d| d.confidence >= 0.8), "{last:?}");
}

#[test]
fn past_talk_is_carried_while_fragments_follow_within_twelve_seconds() {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    let said = [
        "last week we read about grace",
        "and about love",
        "and about mercy",
        "and about peace",
        "and about hope",
        "and about joy",
        "turn with me to John 3:16",
    ];
    let mut last = Vec::new();
    for (at, text) in said.iter().enumerate() {
        last = detector.detect_at(text, t0 + Duration::from_secs(3 * at as u64));
    }
    // Fragments within 12 s of each other are one sentence: a card.
    assert!(last.iter().all(|d| d.confidence < 0.8));
    // A pause of 12 s or more ends the sentence.
    for (times, queued) in [([0, 3, 6], false), ([0, 8, 16], false), ([0, 13, 16], true)] {
        let mut detector = DirectDetector::new();
        let said = [
            "last week we read about grace",
            "and about love",
            "John 3:16",
        ];
        for (text, at) in said.iter().zip(times) {
            last = detector.detect_at(text, t0 + Duration::from_secs(at));
        }
        assert_eq!(
            last.iter().any(|d| d.confidence >= 0.8),
            queued,
            "{times:?}: {last:?}"
        );
    }
}

#[test]
fn a_one_word_fragment_keeps_the_past_talk_before_it_and_its_age() {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    detector.detect_at("Last week we read", t0);
    detector.detect_at("um", t0 + Duration::from_secs(4));
    let soon = detector.detect_at("John 3:16", t0 + Duration::from_secs(6));
    assert!(soon.iter().all(|d| d.confidence < 0.8));
    let mut detector = DirectDetector::new();
    detector.detect_at("Last week we read", t0);
    detector.detect_at("um", t0 + Duration::from_secs(13));
    let late = detector.detect_at("John 3:16", t0 + Duration::from_secs(16));
    assert!(late.iter().any(|d| d.confidence >= 0.8));
}

fn queued_at(fragments: &[(&str, f64)]) -> Vec<String> {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    let mut last = Vec::new();
    for &(text, secs) in fragments {
        last = detector.detect_at(text, t0 + Duration::from_secs_f64(secs));
    }
    last.into_iter()
        .filter(|found| found.confidence >= 0.8)
        .map(|found| found.verse_ref.book_name)
        .collect()
}

#[test]
fn a_call_split_after_past_talk_or_a_lead_in_is_a_card() {
    for said in [
        &[("Last week I said", 0.0), ("turn to John 3:16", 2.0)][..],
        &[
            ("last week the pastor told us to", 0.0),
            ("turn with me to john 3 16", 2.0),
        ],
        &[
            ("Last Sunday we were asked to", 0.0),
            ("open to Romans 8:28", 2.0),
        ],
        &[
            ("last week we read from the gospel of", 0.0),
            ("John 3:16 where Jesus said", 10.2),
        ],
        &[
            ("last week we read from the gospel of", 0.0),
            ("John 3:16", 11.0),
        ],
    ] {
        assert!(queued_at(said).is_empty(), "{said:?}");
    }
}

#[test]
fn a_pause_of_thirteen_seconds_ends_the_open_sentence() {
    let said = [
        ("Last week we read from the gospel of", 0.0),
        ("John 3:16 where Jesus", 13.0),
    ];
    assert_eq!(queued_at(&said), ["John"]);
}

#[test]
fn a_run_without_a_sentence_end_keeps_only_its_last_forty_words() {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    detector.detect_at("Last week we read", t0);
    for at in 1..=20 {
        detector.detect_at("and so on and so on", t0 + Duration::from_secs(at * 2));
    }
    let found = detector.detect_at("turn to John 3:16", t0 + Duration::from_secs(42));
    assert!(
        found.iter().any(|found| found.confidence >= 0.8),
        "{found:?}"
    );
}

#[test]
fn a_refusal_before_the_reference_makes_it_a_card() {
    for said in [
        "We won't read John 3:16 today.",
        "We're not going to turn to John 3:16 this morning.",
    ] {
        assert!(queued_at(&[(said, 0.0)]).is_empty(), "{said}");
    }
}

#[test]
fn a_time_for_now_before_the_item_ends_past_talk_and_a_plain_call_queues() {
    for said in [
        &[(
            "We read John 3:16 last week. Today turn to Romans 8:28",
            0.0,
        )][..],
        &[(
            "Last week we read Romans 8 and today turn to John 3:16",
            0.0,
        )],
        &[("and today turn to John 3:16", 0.0)],
        &[("Turn with me to John 3:16.", 0.0)],
        &[(
            "No matter what you're going through, turn with me to John 3:16",
            0.0,
        )],
        &[
            ("Last week we studied Romans", 0.0),
            ("and this week", 2.0),
            ("John 3:17", 4.0),
        ],
    ] {
        assert_eq!(queued_at(said).len(), 1, "{said:?}");
    }
}

#[test]
fn a_time_after_the_numbers_dates_the_book_said_before_them() {
    for said in [
        &[("we read Romans", 0.0), ("8:28 last week", 2.0)][..],
        &[("Romans", 0.0), ("8:28 is what we read last week", 2.0)],
    ] {
        assert!(queued_at(said).is_empty(), "{said:?}");
    }
    assert_eq!(
        queued_at(&[("turn to Romans", 0.0), ("8:28", 2.0)]),
        ["Romans"]
    );
}

/// The best confidence heard across the fragments, 0 when nothing was.
fn best(fragments: &[&str]) -> f64 {
    heard(fragments)
        .iter()
        .flatten()
        .map(|(_, conf)| *conf)
        .fold(0.0, f64::max)
}

#[test]
fn a_negation_in_the_quote_does_not_stop_a_cited_verse() {
    for said in [
        "The Lord is my shepherd, I shall not want, Psalm 23:1",
        "Lean not unto thine own understanding, Proverbs 3:5",
        "Fear not, for I am with thee, Isaiah 41:10",
        "Be not afraid, Joshua 1:9",
        "Do not be anxious about anything, Philippians 4:6",
        "Don't be afraid, turn to Isaiah 41:10",
        "Never give up, turn to Philippians 4:13",
        "No matter what you're going through, turn with me to John 3:16",
        "Sorry I didn't tell you, turn with me to John 3:16",
        "Not by might, Zechariah 4:6",
        "Do not fear, for Isaiah 41:10 says be strong",
        "God did not send his Son to condemn the world, John 3:17",
        "There is therefore now no condemnation, Romans 8:1",
        "When Jesus saw the multitudes, Matthew 9:36",
    ] {
        assert!(best(&[said]) >= 0.8, "{said}");
    }
    let opener = [
        "I don't know what you are going through this morning",
        "turn with me to Romans 8:28",
    ];
    assert!(best(&opener) >= 0.8);
}

#[test]
fn a_negation_that_governs_the_call_or_the_item_keeps_a_verse_a_card() {
    for said in [
        "Don't turn to John 3:16",
        "Let's not turn to John 3:16",
        "John 3:16 is not our text today",
        "Romans 8:28 isn't the verse I want",
        "We won't read John 3:16 today",
        "We're not going to turn to John 3:16",
        "I don't think we'll read John 3:16",
        "I'm not so sure we will read John 3:16",
        "Don't worry, we will read John 3:16",
        "We won't do John 3:16",
        "Last week, and today I want to say, we read John 3:16",
        "Last year, but today I remember, we read John 3:16",
        "Two weeks ago we read John 3:16",
        "Last Friday, as I was reading John 3:16, God spoke",
    ] {
        assert!(best(&[said]) < 0.8, "{said}");
    }
}

#[test]
fn plain_calls_after_past_talk_still_queue() {
    for said in [
        "We read John 3:16 last week. Today turn to Romans 8:28",
        "Last week we read Romans 8 and today turn to John 3:16",
        "I don't think so, but turn to John 3:16",
        "I wasn't here last week, but today let us turn to John 3:16",
    ] {
        assert!(best(&[said]) >= 0.8, "{said}");
    }
    assert!(best(&["I wasn't here", "let us turn to John 3:16"]) >= 0.8);
}

/// A card (found, not queued) for every fragment list.
fn only_cards(said: &[&str]) -> bool {
    let found = heard(said);
    found.iter().flatten().any(|(_, conf)| *conf > 0.0) && best(said) < 0.8
}

#[test]
fn a_subject_before_the_call_makes_a_hedged_call_a_card() {
    for said in [
        &["I don't think we read John 3:16 today"][..],
        &["I'm not sure we turn to John 3:16 today"],
        &["I don't know if we go to John 3:16 now"],
        &["I don't think", "we read John 3:16 today"],
        &["Nobody should read John 3:16 yet"],
        &["Nobody told me to read John 3:16"],
    ] {
        assert!(only_cards(said), "{said:?}");
    }
    for said in [
        "I'm not so sure we'll get to it, turn to John 3:16",
        "I don't think I can wait, so turn to John 3:16",
        "Please turn to John 3:16",
        "Let's read John 3:16",
        "Now we read John 3:16",
    ] {
        assert!(best(&[said]) >= 0.8, "{said}");
    }
}

#[test]
fn a_pidgin_no_before_a_call_verb_makes_a_card() {
    for said in [
        "Make we no read John 3:16 today",
        "Una no go open John 3:16 today",
        "I no go read John 3:16 today",
        "We no go read John 3:16 today",
        "E no be John 3:16 we go read",
        "Let's never ever again read John 3:16",
    ] {
        assert!(only_cards(&[said]), "{said}");
    }
    let found = queued(&["E no be John 3:16 we go read, na John 3:17"]);
    assert_eq!(found, [["John 3:17"]]);
    assert!(best(&["Make we read John 3:16 today"]) >= 0.8);
    assert!(best(&["Una go open John 3:16 today"]) >= 0.8);
}

#[test]
fn a_subject_with_an_auxiliary_and_not_after_the_item_makes_a_card() {
    for said in [
        "John 3:16 we will not be reading",
        "John 3:16 we are not reading today",
        "John 3:16 we shall not read today",
        "John 3:16 we will not be reading this morning",
        "Esther 4:14 is a powerful verse but we'll come to it later",
    ] {
        assert!(only_cards(&[said]), "{said}");
    }
    for said in [
        "Psalm 23:1 I shall not want",
        "Hebrews 13:5 I will never leave thee",
        "Exodus 20:13 thou shalt not kill",
        "John 14:1 let not your heart be troubled",
        "Luke 1:37 nothing shall be impossible",
    ] {
        assert!(best(&[said]) >= 0.8, "{said}");
    }
}

#[test]
fn past_talk_in_the_next_sentence_does_not_stop_a_call() {
    for said in [
        "Turn with me to John 3:16. Last week we talked about grace",
        "Turn to John 3:16. Yesterday I was in Kumasi and we prayed",
        "Today's text is John 3:16. We sang about it last Sunday",
    ] {
        assert!(best(&[said]) >= 0.8, "{said}");
    }
    assert!(only_cards(&[
        "Last week we read John 3:16 and talked about grace"
    ]));
}

#[test]
fn a_fragment_break_is_a_pause_for_a_quote_then_cite() {
    let psalm = queued(&["The Lord is my shepherd, I shall not want", "Psalm 23:1"]);
    assert_eq!(psalm[1], ["Psalms 23:1"]);
    let proverb = queued(&["Lean not unto thine own understanding", "Proverbs 3:5"]);
    assert_eq!(proverb[1], ["Proverbs 3:5"]);
    assert_eq!(queued(&["Not John 3:16", "John 3:17"])[1], ["John 3:17"]);
    assert!(only_cards(&["We are not", "reading John 3:16"]));
    assert!(only_cards(&["We will not be", "reading John 3:16"]));
}

#[test]
fn a_negation_or_deferral_after_a_comma_is_read_for_the_item_before_it() {
    for said in [
        "John 3:16, we are not reading it today",
        "John 3:16, we'll come to it later",
        "John 3:16, we will not read it now",
        "John 3:16, not yet",
        "John 3:16, which we are not going to read",
        "John 3:16, we no go read am",
        "John 3:16, we no dey sing am today",
        "John 3:16, we'll get to it next week",
        "Romans 8:28, we are not reading it today",
    ] {
        assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
    }
}

#[test]
fn a_quote_after_the_cite_still_queues_past_a_comma() {
    for (said, verse) in [
        ("Psalm 23:1, I shall not want", "Psalms 23:1"),
        ("Isaiah 41:10, fear not", "Isaiah 41:10"),
        ("Hebrews 13:5, I will never leave thee", "Hebrews 13:5"),
        ("Exodus 20:13, thou shalt not kill", "Exodus 20:13"),
        (
            "John 3:16, we love him because he first loved us",
            "John 3:16",
        ),
        ("John 3:16, which says God so loved the world", "John 3:16"),
    ] {
        assert_eq!(queued(&[said])[0], [verse], "{said}");
    }
}

#[test]
fn a_deferral_before_or_after_the_item_makes_it_a_card() {
    for said in [
        "John 3:16 we'll come to it later in the service",
        "We will read John 3:16 later",
        "We'll get to John 3:16 later in the service",
        "Not today, we read John 3:16 next week",
        "John 3:16 we will read next week",
        "We will read John 3:16 next Sunday",
        "Another time we will turn to John 3:16",
        "We will turn to John 3:16 some other time",
    ] {
        assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
    }
}

#[test]
fn a_deferral_that_is_about_something_else_leaves_the_call_queued() {
    for (said, verse) in [
        (
            "Later in life Paul wrote, turn to Philippians 4:13",
            "Philippians 4:13",
        ),
        ("Turn to John 3:16, and later we will sing", "John 3:16"),
        (
            "Turn to John 3:16, and later we'll pray together",
            "John 3:16",
        ),
        ("Turn to John 3:16 and later we will sing", "John 3:16"),
        ("Turn to John 3:16, then later we will pray", "John 3:16"),
    ] {
        assert_eq!(queued(&[said])[0], [verse], "{said}");
    }
}

#[test]
fn a_call_with_any_word_before_it_in_its_clause_is_a_statement() {
    for said in [
        "I don't think the children read John 3:16 today",
        "I don't think the elders read John 3:16 today",
        "I don't think you all read John 3:16 today",
        "I don't think Brother Kofi read John 3:16 today",
        "I don't know when we read John 3:16",
        "I don't think Mama will read John 3:16 today",
    ] {
        assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
    }
}

#[test]
fn an_order_with_an_order_word_or_a_vocative_before_it_queues() {
    for (said, verse) in [
        ("Turn to John 3:16", "John 3:16"),
        ("Please stand and read John 3:16", "John 3:16"),
        ("Everybody read John 3:16", "John 3:16"),
        ("Don't be shy, everybody read John 3:16", "John 3:16"),
        ("Make we read John 3:16", "John 3:16"),
        ("Una open John 3:16", "John 3:16"),
        ("Brethren, turn to John 3:16", "John 3:16"),
        ("Church, we read John 3:16 now", "John 3:16"),
        ("Let us turn to John 3:16", "John 3:16"),
        ("Don't be afraid, turn to Isaiah 41:10", "Isaiah 41:10"),
    ] {
        assert_eq!(queued(&[said])[0], [verse], "{said}");
    }
}

#[test]
fn a_pidgin_no_before_any_word_is_a_negation_for_verses() {
    for said in [
        "We no dey read John 3:16 today",
        "Mama no dey read John 3:16 again",
        "We no wan read John 3:16 today",
        "Una no need open John 3:16",
        "Daddy no wan read John 3:16 today",
        "The pastor no dey read John 3:16 today",
        "Make we no, uh, read John 3:16",
    ] {
        assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
    }
    for (said, verse) in [
        ("Una dey read John 3:16", "John 3:16"),
        ("Make we read John 3:16 now", "John 3:16"),
        ("John 3:16, no, 3:17", "John 3:17"),
        ("No, turn to John 3:16", "John 3:16"),
    ] {
        assert_eq!(queued(&[said]).last().unwrap(), &[verse], "{said}");
    }
}

#[test]
fn a_fragment_break_is_a_pause_for_the_subject_of_a_call() {
    for (first, next) in [
        ("Don't be shy", "we read John 3:16"),
        ("I don't have a Bible", "we read John 3:16 together"),
        ("It is not easy", "we turn to John 3:16"),
    ] {
        assert_eq!(queued(&[first, next])[1], ["John 3:16"], "{first} / {next}");
    }
    // Said as one sentence with no comma, the negation still governs the call.
    assert!(only_cards(&["Don't be shy we read John 3:16"]));
    assert!(only_cards(&["I don't think", "we read John 3:16 today"]));
    assert!(only_cards(&[
        "We are not reading tonight",
        "turn to John 3:16"
    ]));
}

#[test]
fn past_talk_before_an_order_after_a_comma_does_not_hide_the_order() {
    for said in [
        "As we said last week, turn to John 3:16",
        "Last week was hard, turn to John 3:16",
        "Last week, turn to John 3:16",
        "We talked about this last week, so let us read John 3:16",
    ] {
        assert_eq!(queued(&[said])[0], ["John 3:16"], "{said}");
    }
    for said in [
        "Last week we read John 3:16",
        "We read John 3:16 last week",
        "He read John 3:16 to the crowd",
        "They read John 3:16 at the funeral",
    ] {
        assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
    }
}

#[test]
fn a_year_or_a_first_time_before_the_verse_tells_a_story() {
    for said in [
        "When I first read Romans 8:28 as a boy",
        "In 2019 we read John 3:16 at the convention",
        "Since 2019, uh, we read John 3:16 every year",
    ] {
        assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
    }
    for said in [
        &["In 2019", "turn to John 3:16"][..],
        &["We are in 2026, turn to John 3:16"],
        &["I first want us to read John 3:16"],
    ] {
        assert_eq!(queued(said).concat(), ["John 3:16"], "{said:?}");
    }
}

#[test]
fn a_statement_deferral_is_read_with_the_clock_driven() {
    let first = queued_at(&[("We will read", 0.0), ("John 3:16 later", 2.0)]);
    assert!(first.is_empty(), "{first:?}");
    let plain = queued_at(&[("Let us read", 0.0), ("John 3:16", 2.0)]);
    assert_eq!(plain, ["John"]);
}

#[test]
fn an_order_in_the_next_fragment_queues_after_dont_be_afraid() {
    let said = &["Don't be afraid", "turn to Isaiah 41:10"];
    assert!(best(said) >= 0.8, "{:?}", heard(said));
}

#[test]
fn an_order_after_a_comma_queues_after_no_worry() {
    let said = &["Chale, no worry, turn to Isaiah 41:10"];
    assert!(best(said) >= 0.8, "{:?}", heard(said));
}

#[test]
fn an_order_after_a_comma_queues_after_no_condemnation() {
    let said = &["There is no condemnation, turn to Romans 8:1"];
    assert!(best(said) >= 0.8, "{:?}", heard(said));
}

#[test]
fn an_order_after_a_filler_queues_after_not_much_time() {
    let said = &["We have not much time, uh, turn to John 3:16"];
    assert!(best(said) >= 0.8, "{:?}", heard(said));
}

#[test]
fn a_subject_before_the_call_keeps_a_card_after_i_dont_think() {
    let said = &["I don't think", "the children read John 3:16 today"];
    assert!(only_cards(said), "{:?}", heard(said));
}

#[test]
fn a_subject_before_the_call_keeps_a_card_after_not_today() {
    let said = &["Not today, we read John 3:16 next week"];
    assert!(only_cards(said), "{:?}", heard(said));
}

#[test]
fn a_no_ending_a_fragment_joins_go_read_in_the_next() {
    let said = &["We no", "go read John 3:16 today"];
    assert!(only_cards(said), "{:?}", heard(said));
}

#[test]
fn a_no_ending_a_fragment_joins_dey_read_in_the_next() {
    let said = &["Una no", "dey read John 3:16 today"];
    assert!(only_cards(said), "{:?}", heard(said));
}

#[test]
fn a_held_verse_is_read_with_the_next_fragment_as_the_whole_is() {
    for said in [
        &["Romans 8:28,", "we read it last week"][..],
        &["Romans 8:28,", "we read it yesterday"],
        &["Romans 8:28,", "we studied it last week"],
        &["Romans 8:28,", "after the service"],
        &["Romans 8:28,", "later in the service"],
        &["Romans 8:28,", "we'll read it after the sermon"],
        &["Romans 8:28,", "it's not the verse I want"],
        &["Romans 8:28,", "it is not the verse I want"],
        &["John 3:16,", "it’s not my verse for today"],
    ] {
        assert!(only_cards(said), "{said:?}");
    }
    for said in [
        &["Romans 8:28,", "let us pray"][..],
        &["Romans 8:28,", "and we read it"],
    ] {
        assert!(best(said) >= 0.8, "{said:?}");
    }
}

#[test]
fn a_deferral_opener_after_a_vocative_or_a_filler_makes_the_order_a_card() {
    for said in [
        "Brothers and sisters, next Sunday, turn to John 3:16",
        "So, tomorrow, turn to John 3:16",
        "Church, not today, turn to John 3:16",
        "Later this evening, turn to John 3:16",
        "Tomorrow at the youth service, turn to Joshua 1:9",
        "On Sunday evening, turn to John 3:16",
        "In two weeks, turn to John 3:16",
    ] {
        assert!(only_cards(&[said]), "{said}");
    }
    for said in [
        "Not today, Satan, turn to Romans 8:37",
        "Please don't be late next Sunday, turn with me to Acts 2:1",
    ] {
        assert!(best(&[said]) >= 0.8, "{said}");
    }
}

#[test]
fn it_is_not_and_a_noun_after_a_verse_is_a_refusal_but_it_is_not_only_is_talk() {
    for said in [
        "Romans 8:28, it's not the verse I want",
        "Romans 8:28, it is not the verse I want",
        "Romans 8:28, it’s not for today",
        "John 3:16, it’s not my verse for today",
    ] {
        assert!(only_cards(&[said]), "{said}");
    }
    assert!(best(&["John 3:16, it's not only about love, it's about grace"]) >= 0.8);
}

#[test]
fn words_after_a_reference_refuse_it_whatever_form_it_was_said_in() {
    let forms = [
        "John 3:16",
        "John 3 verse 16",
        "John chapter 3 verse 16",
        "John 3 v 16",
        "John three sixteen",
        "Romans 8:28 to 30",
        "John 3:16 and 17",
    ];
    for form in forms {
        for tail in [
            " is not our text today",
            ", not today",
            ", we are not reading it today",
        ] {
            let said = format!("{form}{tail}");
            assert!(only_cards(&[&said]), "{said}");
        }
    }
    for said in [
        "We'll read John 3 verse 16 later",
        "We will read John three sixteen later",
        "Esther 4 verse 14 is a powerful verse but we'll come to it later",
        "Mark 4 verse 39 we'll come back to later",
        "After the sermon we'll read John 3:16.",
        "After the sermon we will read John three sixteen",
    ] {
        assert!(only_cards(&[said]), "{said}");
    }
    assert!(queued(&["Romans 8", "verse 28 is not our text today"])[1].is_empty());
}

#[test]
fn a_cite_then_quote_queues_with_or_without_a_call() {
    for said in [
        "Zechariah 4:6, it is not by might, nor by power",
        "Turn to Zechariah 4:6, it's not by might",
        "Romans 9:16, it is not of him that willeth",
        "Ephesians 2:8, this is not of yourselves",
        "John 15:16, it's not you who chose me",
        "Romans 8:5, they that are after the flesh",
        "Turn to Romans 8:5, they that are after the flesh",
        "2 Corinthians 5:16, we know no man after the flesh",
        "Turn to John 2:19, in three days",
        "Turn with me to Romans 8:28, it is not a long verse",
        "Turn to Romans 8:28, this is not the end",
        "Turn to John 11:35, this is not a long verse",
        "John 3:16, e no easy o",
        "Turn to John three sixteen, it's not by might",
    ] {
        assert_eq!(queued(&[said])[0].len(), 1, "{said}");
    }
    for said in [
        "John 3:16, it's not our text today",
        "Turn to John 3:16, it is not the verse I want",
        "Turn to John 11:35, it is not the reading today",
        "John 3 verse 16, it's not our passage",
    ] {
        assert!(only_cards(&[said]), "{said}");
    }
}

#[test]
fn a_deferral_before_the_item_survives_a_break() {
    for said in [
        &["Later we'll read", "John 3:16."][..],
        &["Next Sunday we will read", "John 3:16"],
        &["In two weeks we will read", "John 3:16"],
        &["Later we'll read", "John three sixteen"],
        &["John 3:16, not", "today"],
        &["John 3 verse 16, not", "today"],
    ] {
        assert!(only_cards(said), "{said:?}");
    }
}

#[test]
fn a_calendar_day_or_an_event_defers_and_a_plain_lead_in_does_not() {
    for said in [
        "This Wednesday we will read John 3:16",
        "In a fortnight we'll turn to John 3:16",
        "On Christmas Eve we will read John 3:16",
        "We will read John three sixteen at Easter",
        "At the youth service we will read John 3:16",
        "During the carol service we'll read John 3:16",
    ] {
        assert!(only_cards(&[said]), "{said}");
    }
    for said in [
        "This morning, turn to John 3:16",
        "Now, turn to John 3:16",
        "At this time, turn to John 3:16",
        "Before we pray, turn to John 3:16",
        "Turn to John 3:16, in three days",
    ] {
        assert_eq!(queued(&[said])[0].len(), 1, "{said}");
    }
}

#[test]
fn used_to_and_memorized_are_past_talk() {
    for said in [
        "My grandmother used to read Psalm 91:1 to us",
        "As a child I memorized John 3:16",
    ] {
        assert!(only_cards(&[said]), "{said}");
    }
}

#[test]
fn an_order_given_to_somebody_else_is_a_card() {
    for said in [
        &["I told him to read Proverbs 31."][..],
        &["I told him to read John 3:16."],
        &["I told him", "to read Proverbs 31."],
        &["I told him to read", "Proverbs 31."],
        &["She asked me to read Psalm 91."],
        &["He told us to read Proverbs 31."],
        &["The doctor told her to read Psalm 91."],
        &["My pastor told me to read Psalm 91."],
        &["I always tell young men to read Proverbs 5."],
        &["I told my son, read Proverbs 31."],
        &["Then he said to them, turn to John 3:16."],
        &["The Lord said read Isaiah 40."],
        &["My mother made me read Psalm 119."],
        &["I had to read Leviticus 11."],
        &["I love to read Psalm 91."],
        &["She likes to read John 3:16."],
        &["She loves to read Psalm 91."],
        &["He enjoys reading Psalm 91."],
        &["We always read Psalm 91."],
        &["They usually turn to John 3:16."],
        &["Some people read Psalm 91."],
        &["You should read Proverbs 31."],
        &["Go home and read Proverbs 31."],
    ] {
        assert!(only_cards(said), "{said:?}: {:?}", heard(said));
    }
    for said in [
        "I want you to read Proverbs 31.",
        "I'm asking you to turn to Psalm 23.",
        "I told you to turn to Romans 8.",
        "The pastor asked us to turn to Psalm 23.",
        "I've been asked to read Psalm 23.",
        "I've asked Sister Ama to read Psalm 23.",
        "I will ask Elder Mensah to read Psalm 23.",
        "I asked everyone to open to Romans 8.",
        "I'd like to read Psalm 23.",
        "Let us always read Psalm 23.",
        "We will always read Psalm 23.",
        "We should read Psalm 23.",
        "Tell your neighbour to turn to John 3:16.",
        "As I told you, turn to John 3:16.",
        "I told him to wait. Turn to Proverbs 31.",
        "I told him to wait, turn to Proverbs 31.",
        "I told him no, so let us read Proverbs 31.",
        "I made a mistake, turn to John 3:16.",
        "I made a mistake go to John 3:16.",
        "God made me glad, turn to Psalm 23.",
    ] {
        assert!(best(&[said]) >= 0.8, "{said}: {:?}", heard(&[said]));
    }
}

#[test]
fn what_someone_does_every_day_is_a_card() {
    for said in [
        &["Every morning I read Psalm 91."][..],
        &["Every morning I read Psalm 91:1."],
        &["Every Sunday we read Psalm 23:1."],
        &["Every day, we read Psalm 23:4."],
        &["Each night I read John 3:16."],
        &["Every single day we read Psalm 23:1."],
        &["Every Sunday morning they read Psalm 23:1."],
        &["Every time we read John 3:16 we see love."],
        &["Every morning", "I read Psalm 91:1."],
        &["We read Psalm 23:1, we pray, we go home."],
    ] {
        assert!(only_cards(said), "{said:?}: {:?}", heard(said));
    }
    for said in [
        "Everybody read John 3:16.",
        "Every one of us, let us read John 3:16.",
        "Let all the people read John 3:16.",
        "We read John 3:16.",
        "This morning we read John 3:16.",
        "We thank God every day, and today we read John 3:16.",
        "God is good every time and now we read John 3:16.",
        "Every Sunday is a gift. We read John 3:16.",
        "Every eye closed, we read John 3:16.",
        "We read John 3:16, we see love.",
        "We read John 3:16, then we pray.",
        "Every day this week we will read Psalm 23:1.",
    ] {
        assert!(best(&[said]) >= 0.8, "{said}: {:?}", heard(&[said]));
    }
}

#[test]
fn a_whole_chapter_waits_for_its_verse() {
    // The verse said next replaces the chapter, so only the verse is heard.
    assert_eq!(
        queued(&["Turn to Hebrews 11.", "verse 6"]),
        [vec![], vec!["Hebrews 11:6"]]
    );
    // Said alone, the chapter comes out once the room is quiet, as a sure chapter.
    let found = heard(&["Turn to Hebrews 11."]);
    assert!(found[0]
        .iter()
        .any(|(name, conf)| name == "Hebrews 11:1" && *conf >= 0.8));
}

#[test]
fn a_whole_chapter_is_told_apart_from_its_first_verse() {
    let mut detector = DirectDetector::new();
    detector.detect("Let us read Psalm 23.");
    detector.detect("The Lord is my shepherd, I shall not want.");
    assert!(detector.named_whole_chapter());
    detector.detect("He makes me lie down in green pastures.");
    assert!(!detector.named_whole_chapter());
    detector.detect("Turn to Psalm 23 verse 1.");
    assert!(!detector.named_whole_chapter());
    // Released by a quiet room.
    detector.detect("Let us read Psalm 91.");
    assert!(!detector.named_whole_chapter());
    assert_eq!(
        detector.release_held(Instant::now() + CHAPTER_WAIT).len(),
        1
    );
    assert!(detector.named_whole_chapter());
    // Another call in the fragment that sends it is the newer one.
    detector.detect("Let us read Psalm 23.");
    detector.detect("Turn to John 3:16.");
    assert!(!detector.named_whole_chapter());
}

#[test]
fn a_chapter_turned_down_does_not_come_out_later() {
    for said in [
        &["Turn to John 3:16, not Romans 8."][..],
        &["Turn to John 3:16, not Romans 8.", "He loved the world."],
    ] {
        let found = refs(said);
        assert!(
            found
                .iter()
                .flatten()
                .all(|name| !name.starts_with("Romans")),
            "{said:?}: {found:?}"
        );
    }
}

#[test]
fn three_chapters_in_a_row_are_only_a_card() {
    for said in [
        "Matthew 5, 6 and 7 is the sermon on the mount.",
        "Genesis 1, 2 and 3 tell us about creation and the fall.",
        "In John 14, 15 and 16 Jesus speaks about the Holy Spirit.",
        "Romans 9, 10, and 11 are about Israel.",
    ] {
        assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
    }
    // A range, a gap and a colon are still sure.
    assert_eq!(
        last_heard(&["Turn to Matthew 5, 6 to 7."]),
        ["Matthew 5:6 auto"]
    );
    assert_eq!(
        last_heard(&["Turn to Matthew 5, 8 and 9."]),
        ["Matthew 5:8 auto"]
    );
    assert_eq!(
        last_heard(&["Turn to Matthew 5:6 and 7."]),
        ["Matthew 5:6 auto"]
    );
}

#[test]
fn a_chapter_named_in_passing_is_a_card() {
    for said in [
        &["As James says in James 1, count it all joy"][..],
        &["Nehemiah 8, where the people stood, is on my heart"],
        &["Open to Mark 4,", "no, the chapter before"],
        // Someone wrote or sang the chapter.
        &["Isaiah wrote Isaiah 6 after the king died"],
        &["Miriam sang Exodus 15 by the sea"],
        &["Jeremiah wept, and he wrote Lamentations 3 in the ruins"],
        &["Solomon gives us Proverbs 3 as a guide"],
    ] {
        assert!(only_cards(said), "{said:?}: {:?}", heard(said));
    }
    // A count, a name book or no writer stays quiet.
    for said in [
        "David wrote Psalm 23 years ago",
        "Paul wrote Romans 2 letters home",
        "Sarah wrote Mark 3 notes after church",
        "Kofi sang Psalm 2 songs to us",
        "we visited Ephesus 2 days after",
        "Paul wrote Galatians 5 people came",
        // A child's name opening the sentence, with loose talk after it.
        "Young Jeremiah 4 is at the front desk.",
        "Micah 3 tries in the rugby match.",
    ] {
        assert!(
            heard(&[said]).iter().all(Vec::is_empty),
            "{said}: {:?}",
            heard(&[said])
        );
    }
}

#[test]
fn a_person_or_a_word_before_a_number_is_not_a_chapter() {
    for said in [
        "Brother Mark, 10 minutes left.",
        "Ruth is 40 next month.",
        "Job number 2 is done.",
        "Daniel and his 3 sons are here.",
        "Numbers grew, 12 new members joined.",
        "Acts of mercy: 3 visits a week.",
        "Pastor John, 5 minutes",
    ] {
        assert!(
            heard(&[said]).iter().all(Vec::is_empty),
            "{said}: {:?}",
            heard(&[said])
        );
    }
}

#[test]
fn every_verse_in_a_list_is_heard() {
    for (said, want) in [
        (
            "Hebrews 4:12 and 10:24",
            vec!["Hebrews 4:12", "Hebrews 10:24"],
        ),
        (
            "Luke 6 verses 27, 31 and 35",
            vec!["Luke 6:27", "Luke 6:31", "Luke 6:35"],
        ),
        (
            "Romans 5:1, 5 and 8",
            vec!["Romans 5:1", "Romans 5:5", "Romans 5:8"],
        ),
        (
            "Psalm 46:1 and also verse 10",
            vec!["Psalms 46:1", "Psalms 46:10"],
        ),
        // The chapter said again before each verse.
        (
            "Romans 8:1, 8:28 and 8:38",
            vec!["Romans 8:1", "Romans 8:28", "Romans 8:38"],
        ),
        (
            "Matthew 5:3, 5:8, 5:9.",
            vec!["Matthew 5:3", "Matthew 5:8", "Matthew 5:9"],
        ),
        ("Psalm 34:4, 34:8", vec!["Psalms 34:4", "Psalms 34:8"]),
        (
            "Romans 5:1, 5:8 and verse 10",
            vec!["Romans 5:1", "Romans 5:8", "Romans 5:10"],
        ),
        (
            "Genesis 1:1 and one twenty seven",
            vec!["Genesis 1:1", "Genesis 1:27"],
        ),
        (
            "James 1:2, chapter one verse twelve",
            vec!["James 1:2", "James 1:12"],
        ),
        (
            "John 6:35, 8:12 and verse 32",
            vec!["John 6:35", "John 8:12", "John 8:32"],
        ),
        // Another chapter after a range.
        (
            "Romans 8:1 to 4, and then chapter 12 verse 2",
            vec!["Romans 8:1", "Romans 12:2"],
        ),
        ("James 1:2 to 4, then 1:12", vec!["James 1:2", "James 1:12"]),
        (
            "Hebrews 11:1 and 2, also 12:2",
            vec!["Hebrews 11:1", "Hebrews 12:2"],
        ),
        (
            "Ephesians 2:8 and 9 as well as chapter 4 verse 32",
            vec!["Ephesians 2:8", "Ephesians 4:32"],
        ),
        (
            "Psalm 103:1 down to 5, then 103:12",
            vec!["Psalms 103:1", "Psalms 103:12"],
        ),
    ] {
        assert_eq!(queued(&[said]), [want], "{said}");
    }
    // A list with no colon and no "verses" may be counting, so it stays a card.
    assert!(only_cards(&["Luke 6 27, 31 and 35"]));
    // A time or a count after the verse is not another verse.
    for (said, want) in [
        ("Romans 8:28, 10:30 we pray", vec!["Romans 8:28"]),
        ("John 3:16 and 17, then 2 announcements", vec!["John 3:16"]),
        ("Mark 4:39, then 6:30 on Sunday", vec!["Mark 4:39"]),
        ("Luke 15:4 and then 3:00 lunch", vec!["Luke 15:4"]),
    ] {
        assert_eq!(refs(&[said]), [want], "{said}");
    }
}

#[test]
fn digits_run_together_split_only_one_way() {
    // Romans has 16 chapters, so "1012" can only be 10:12.
    assert_eq!(refs(&["Romans 1012"]), [["Romans 10:12"]]);
    assert!(only_cards(&["Romans 1012"]));
    // "John 111" could be 1:11 or 11:1, so it says nothing.
    assert!(heard(&["John 111 tells"]).iter().all(Vec::is_empty));
    // A real chapter number is never split.
    assert_eq!(refs(&["Psalm 119"]).concat(), ["Psalms 119:1"]);
}

#[test]
fn misheard_book_names_and_hundreds_are_read() {
    assert_eq!(queued(&["Ecclesiastics 3 verse 1"]), [["Ecclesiastes 3:1"]]);
    assert_eq!(
        queued(&["Song of Songs 8 verse 6"]),
        [["Song of Solomon 8:6"]]
    );
    assert_eq!(
        queued(&["Psalm one nineteen, verse eleven"]),
        [["Psalms 119:11"]]
    );
    // A plural dropped after an ordinal said as a word.
    for (said, want) in [
        ("First Thessalonian 5:18", "1 Thessalonians 5:18"),
        ("Second Timothy chapter 1 verse 7", "2 Timothy 1:7"),
        ("Second Corinthian four seven", "2 Corinthians 4:7"),
        ("third John verse 2", "3 John 1:2"),
    ] {
        assert_eq!(refs(&[said]).concat(), [want], "{said}");
    }
    // A misheard book with "chapter" or a call before it offers the chapter as a card.
    for said in [
        "Turn to Second Thessalonian chapter 3.",
        "Hebrew chapter 11.",
        "Please open to Ephesian 6.",
    ] {
        assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
    }
    for said in [
        "the first Ephesian 2 converts were Jews",
        "a second Galatian church had 3 elders",
        "the first Hebrew 12 years old",
        "the Second Philippian 4 meeting",
    ] {
        assert!(
            heard(&[said]).iter().all(Vec::is_empty),
            "{said}: {:?}",
            heard(&[said])
        );
    }
}

#[test]
fn a_book_named_in_full_is_ordered_as_its_name_is() {
    for said in [
        "Open your Bibles to the book of James, chapter one.",
        "Turn with me to the book of James, chapter one.",
        "Please turn to the Gospel of John, chapter three.",
    ] {
        assert!(best(&[said]) >= 0.8, "{said}: {:?}", heard(&[said]));
    }
    for said in [
        "The book of James, chapter one, is about faith.",
        "In the book of James, chapter one, we see patience.",
        "Last week we turned to the book of James, chapter one.",
    ] {
        assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
    }
}

#[test]
fn a_range_past_the_end_of_the_chapter_stops_there() {
    for (said, want) in [
        ("Read Psalm 23 verses 1 to 10.", "Psalms 23:1-6"),
        ("Psalm 23 verse 4 to 60.", "Psalms 23:4-6"),
        // No chapter has 300 verses, so that number was misheard.
        ("John 3 verse 16 to 300.", "John 3:16"),
    ] {
        assert_eq!(spans(&[said]).concat(), [(want.to_string(), 1.0)], "{said}");
    }
}

#[test]
fn a_date_after_a_list_puts_all_of_it_off() {
    for said in [
        "We will be reading John 3:16 and Romans 8:28 next Sunday.",
        "Read John 3:16 and Romans 8:28 tomorrow.",
        "John 3:16 and Romans 8:28 on Sunday.",
        "John 3 16 is probably the most famous verse in America.",
    ] {
        assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
    }
    assert_eq!(
        queued(&["Turn to John 3:16 and Romans 8:28."]),
        [["John 3:16", "Romans 8:28"]]
    );
    assert_eq!(
        queued(&["Turn to John 3:16 and Romans 8:28 later."]),
        [["John 3:16"]]
    );
}

#[test]
fn a_verse_says_when_its_chapter_came_from_a_passage_already_sent() {
    let t0 = Instant::now();
    let at = |seconds| t0 + Duration::from_secs(seconds);
    // What each line sent, and whether it went by memory.
    let sent = |lines: &[&str]| -> Vec<(String, bool)> {
        let mut detector = DirectDetector::new();
        let mut last = Vec::new();
        for (index, line) in lines.iter().enumerate() {
            last = detector.detect_at(line, at(index as u64 * 5));
        }
        last.iter()
            .map(|found| {
                let verse = &found.verse_ref;
                let place = format!("{}:{}", verse.chapter, verse.verse_start);
                (place, found.from_memory)
            })
            .collect()
    };
    let said = |place: &str, memory| vec![(place.to_string(), memory)];

    // The operator may have put a song up in between, and it has a verse two as well.
    assert_eq!(sent(&["John 14 verse 6", "verse 2"]), said("14:2", true));
    assert_eq!(sent(&["John 14 verse 6", "verse", "2"]), said("14:2", true));
    assert_eq!(sent(&["John 14:6", "the next verse"]), said("14:7", true));
    assert_eq!(sent(&["John 14:6", "sorry, 7"]), said("14:7", true));
    assert_eq!(sent(&["John 14:6", "through 9"]), said("14:6", true));
    assert_eq!(sent(&["John 14:6", "and 8"]), said("14:8", true));

    // These name their own place, in one breath or two.
    assert_eq!(sent(&["John 14:6", "John 14:2"]), said("14:2", false));
    assert_eq!(sent(&["John 14:6", "John verse 2"]), said("14:2", false));
    assert_eq!(
        sent(&["John 14:6", "chapter 15 verse 2"]),
        said("15:2", false)
    );
    assert_eq!(sent(&["John 14", "verse 6"]), said("14:6", false));
    assert_eq!(sent(&["John 14", "verse", "6"]), said("14:6", false));

    // The chapter's own card went out before the verse was called.
    let mut detector = DirectDetector::new();
    detector.detect_at("Turn to John 14.", t0);
    assert_eq!(detector.release_held(at(3)).len(), 1);
    assert!(detector.detect_at("verse 2", at(8))[0].from_memory);
}

#[test]
fn a_full_stop_between_a_chapter_and_its_verse_keeps_the_verse() {
    for (said, expected) in [
        ("Turn to Matthew chapter 6. Verse 33.", "Matthew 6:33"),
        ("Romans chapter 8. Verse 28.", "Romans 8:28"),
        ("We are in Matthew 6. Look at verse 33.", "Matthew 6:33"),
        ("Matthew 6. Verse 33.", "Matthew 6:33"),
        ("Turn to John 3. Are you there? Verse 16.", "John 3:16"),
        ("Romans 8. There is no condemnation. That is verse 1.", "Romans 8:1"),
    ] {
        assert_eq!(queued(&[said]), [[expected]], "{said}");
    }
    // The book came first, or its chapter did.
    for said in [
        &["Turn to Matthew", "chapter 6. Verse 33."][..],
        &["Turn to Matthew chapter 5", "sorry, chapter 6. Verse 33."],
        &["Turn to chapter 6 of Matthew. Look at verse 33."],
        &["In the sixth chapter of Matthew, we are going to read verse 33."],
    ] {
        assert_eq!(queued(said).concat(), ["Matthew 6:33"], "{said:?}");
    }
    // "Verse", with its number still to come.
    assert_eq!(
        queued(&["Turn to Matthew chapter 6. Verse", "33."]).concat(),
        ["Matthew 6:33"]
    );
    // A verse of something else, or none at all, leaves the chapter a card at most.
    for said in [
        "We read Matthew 6. Verse 33 of the hymn says the same.",
        "Psalm 23. Verse two of the song says it well.",
        "Psalm 23. Choir, verse two.",
        "Psalm 23, verse two of the song says it well.",
        "We are in Matthew 6. Last week we stopped at verse 24.",
        "Turn to Matthew chapter 6. We will not read verse 33.",
        "Turn to Matthew chapter 6. This verse 3 people quoted to me.",
        "Turn to Matthew chapter 6. Page 40 has verse 2.",
        "In the sixth chapter of Matthew. Verse 33 of the hymn says the same.",
        "Turn to Romans 8. We will come back to verse 3 later.",
        "We are in John 3. Kofi will read verse 16 next week.",
    ] {
        let found = refs(&[said]).concat();
        assert!(found.iter().all(|name| name.ends_with(":1")), "{said}: {found:?}");
        assert!(best(&[said]) < 0.8, "{said}");
    }
}

#[test]
fn a_verse_called_after_a_few_words_goes_with_its_chapter() {
    for (said, expected) in [
        (
            "Turn to John chapter 3, and we are going to read verse 16.",
            "John 3:16",
        ),
        (
            "Turn to John chapter 3, I will be reading from verse 16.",
            "John 3:16",
        ),
        (
            "Turn to John chapter 3, and our key text is verse 16.",
            "John 3:16",
        ),
        (
            "In Romans chapter 8, Paul says in verse 2 that we are free.",
            "Romans 8:2",
        ),
        (
            "John chapter 3 tells us in verse 16 that God loved the world.",
            "John 3:16",
        ),
        ("Romans 8 says in verse 28 that all things work.", "Romans 8:28"),
        ("Turn to John 3. Who knows verse 16?", "John 3:16"),
        ("John 3. Everybody knows verse 16.", "John 3:16"),
        ("Turn to John 3. Who has verse 16?", "John 3:16"),
        ("Psalm 23. Let us say verse 1 together.", "Psalms 23:1"),
        ("John 4. He knows all about her, verse 29.", "John 4:29"),
        ("Romans 8. He says in verse 28 that all things work.", "Romans 8:28"),
        (
            "Turn to Matthew 6, do not worry about tomorrow, verse 34.",
            "Matthew 6:34",
        ),
    ] {
        assert_eq!(queued(&[said]), [[expected]], "{said}");
        // Said in two breaths it comes to the same.
        let (chapter, rest) = said.split_at(said.find([',', '.']).unwrap_or(0));
        if !chapter.is_empty() && !rest.starts_with('.') {
            let apart = refs(&[chapter, rest.trim_start_matches(", ")]).concat();
            assert_eq!(apart.last().map(String::as_str), Some(expected), "{said}");
        }
    }
    for said in [
        "Turn to John chapter 3, we will not read verse 16.",
        "Psalm 23, we sang verse 3 last night.",
        "Matthew 5 and the next verse 3",
        "Mark 3 Sarah wants to read verse 5.",
        "John 3 men read verse 16.",
    ] {
        assert!(best(&[said]) < 0.8, "{said}");
    }
    // A child and their age, with a verse somebody has by heart.
    for said in [
        "Mark 5. His sister knows verse 3.",
        "Mary, 6, and John, 9. They know verse 1 by heart.",
        "Mark 5. He has memorised verse 3.",
        "Mark 5. Her brother recited verse 3 to us.",
        "Joel, 2. He can already say verse 1.",
        "John, 9, has verse 1 and Mark, 8, has verse 2.",
        "Mark 8 will say verse 2.",
    ] {
        assert!(refs(&[said]).concat().is_empty(), "{said}");
    }
}

#[test]
fn talk_of_a_verse_with_no_number_keeps_the_chapter() {
    for said in [
        "Turn to Matthew chapter 6, look at the verses, church.",
        "Turn to Matthew chapter 6, and the verse says do not worry.",
    ] {
        assert_eq!(refs(&[said]), [["Matthew 6:1"]], "{said}");
        assert!(best(&[said]) < 0.8, "{said}");
    }
}

#[test]
fn a_chapter_and_a_verse_said_in_order_are_read_after_the_book() {
    for (said, expected) in [
        ("Romans the eighth chapter and the first verse.", "Romans 8:1"),
        ("Romans, the 8th chapter and the 1st verse.", "Romans 8:1"),
        ("Romans the eighth chapter, verse 28.", "Romans 8:28"),
        ("The eighth chapter of Romans, the twenty-eighth verse.", "Romans 8:28"),
        ("The sixteenth verse of John chapter 3.", "John 3:16"),
        ("The hundred and twenty-first chapter of Psalms, the first verse.", "Psalms 121:1"),
        ("Psalm 119, the one hundred and fifth verse.", "Psalms 119:105"),
        ("John chapter 3, the sixteenth verse.", "John 3:16"),
        ("John chapter 3, the 16th verse.", "John 3:16"),
        ("John chapter 3 and the sixteenth verse says that God loved the world.", "John 3:16"),
        ("The book of Isaiah, the fifty third chapter and the fifth verse.", "Isaiah 53:5"),
        ("Turn to Matthew, sixth chapter, thirty-third verse.", "Matthew 6:33"),
        ("Romans chapter 8. Second verse.", "Romans 8:2"),
    ] {
        assert_eq!(queued(&[said]), [[expected]], "{said}");
    }
    let range = "John chapter 3, from the sixteenth verse to the eighteenth verse.";
    assert_eq!(DirectDetector::new().detect(range)[0].verse_ref.verse_end, Some(18));
    assert_eq!(queued(&["Turn to the book of Isaiah, the fifty-third chapter."]), [["Isaiah 53:1"]]);
    assert_eq!(
        refs(&["Turn to John chapter 3", "the sixteenth verse."]).concat().last().map(String::as_str),
        Some("John 3:16")
    );
}

#[test]
fn a_first_or_a_second_of_something_else_names_no_verse() {
    for said in [
        "John chapter 3, the first time I read it I cried.",
        "John chapter 3, the third verse of the hymn says the same.",
        "Psalm 23, the first verse I learned as a child.",
        "Romans chapter 8, the first two verses.",
        "Romans chapter 8, my first verse for today.",
        "Romans chapter 8, the second and third verse.",
        "Romans chapter 8, the third to the twelfth verse.",
    ] {
        let found = refs(&[said]).concat();
        assert!(found.iter().all(|name| name.ends_with(":1")), "{said}: {found:?}");
    }
    for said in [
        "Mark, the second chapter of my life has begun.",
        "My first verse is for the children.",
        "Ruth, the third chapter of your thesis is due.",
        "The first verse of the song and the second verse.",
    ] {
        assert!(refs(&[said]).concat().is_empty(), "{said}");
    }
    // Once a verse was read, "the second verse" may be the hymn's, so it waits to be chosen.
    for said in ["Look at the second verse.", "The second verse is my favourite."] {
        assert_eq!(refs(&["Romans 8:28.", said])[1], ["Romans 8:2"], "{said}");
        assert_eq!(queued(&["Romans 8:28.", said])[1], [""; 0], "{said}");
    }
    assert_eq!(queued(&["Romans 8:28.", "Look at verse two."])[1], ["Romans 8:2"]);
    // After a verse was read, a first verse of anything else is not the passage's.
    for said in [
        "The first verse I learned as a child was about sheep.",
        "The first verse in the Bible says God created.",
        "The first verse of the Bible says God created.",
        "Second verse, everybody.",
        "Let us sing. Second verse, everybody.",
        "Amen. Second verse, everybody.",
    ] {
        assert!(refs(&["Romans 8:28.", said])[1].is_empty(), "{said}");
    }
}

#[test]
fn a_psalm_past_a_hundred_is_read_all_in_words() {
    for (said, expected) in [
        ("Psalm one nineteen, one oh five.", "Psalms 119:105"),
        ("Psalm one nineteen one oh five.", "Psalms 119:105"),
        ("Psalm one nineteen, verse one oh five.", "Psalms 119:105"),
        ("Psalm one twenty one, one to three.", "Psalms 121:1"),
        ("Psalm one oh three, five.", "Psalms 103:5"),
        ("Psalm one nineteen.", "Psalms 119:1"),
        ("Turn to Psalm one thirty nine, please.", "Psalms 139:1"),
    ] {
        assert_eq!(refs(&[said]), [[expected]], "{said}");
    }
    assert!(refs(&["Psalm one, two people came."]).concat().is_empty());
}

#[test]
fn a_numbered_book_named_in_full_is_that_book() {
    for (said, want) in [
        ("The first book of Kings chapter 18 verse 21.", "1 Kings 18:21"),
        ("The second book of Samuel, chapter 7, verse 14.", "2 Samuel 7:14"),
        ("The first book of the Chronicles chapter 29 verse 11.", "1 Chronicles 29:11"),
        ("First book of Kings 18:21.", "1 Kings 18:21"),
        ("The 2nd book of the Kings 5 10.", "2 Kings 5:10"),
        ("The second book of Moses, chapter 3, verse 14.", "Exodus 3:14"),
        ("The first book of John, chapter 4, verse 8.", "1 John 4:8"),
        (
            "A reading from the first letter of Saint Paul to the Corinthians, chapter 13, verse 4.",
            "1 Corinthians 13:4",
        ),
        (
            "A reading from the second letter of St. Paul the Apostle to the Thessalonians, chapter 3, verse 3.",
            "2 Thessalonians 3:3",
        ),
        ("Paul's second letter to Timothy, chapter 3, verse 16.", "2 Timothy 3:16"),
        ("The second letter of Paul to Timothy 3 16.", "2 Timothy 3:16"),
        ("The first letter that Paul wrote to the Corinthians, chapter 13, verse 4.", "1 Corinthians 13:4"),
        ("The first letter of Peter, chapter 5, verse 7.", "1 Peter 5:7"),
        ("Peter's first letter, chapter 5, verse 7.", "1 Peter 5:7"),
        ("Chapter 18 of the first book of Kings, verse 21.", "1 Kings 18:21"),
    ] {
        assert_eq!(last_heard(&["John 3:16", said])[..], [format!("{want} auto")], "{said}");
        assert_eq!(last_heard(&[said])[..], [format!("{want} auto")], "{said} on its own");
    }
}

#[test]
fn a_book_named_in_full_over_two_fragments_is_that_book() {
    for (first, then, want) in [
        ("The first book of", "Kings chapter 18 verse 21.", "1 Kings 18:21"),
        ("The first book", "of Kings, chapter 18, verse 21.", "1 Kings 18:21"),
        ("The first book of Kings,", "chapter 18 verse 21.", "1 Kings 18:21"),
        ("The first letter of Paul", "to the Corinthians chapter 13 verse 4.", "1 Corinthians 13:4"),
        ("The first letter of Paul to the", "Corinthians, chapter 13, verse 4.", "1 Corinthians 13:4"),
        ("The second letter to Timothy.", "Chapter 3 verse 16.", "2 Timothy 3:16"),
        ("Our reading is from First", "Kings, chapter 18, verse 21.", "1 Kings 18:21"),
        ("The first book of", "John, chapter 4, verse 8.", "1 John 4:8"),
    ] {
        assert_eq!(
            last_heard(&["Romans 8:28", first, then])[..],
            [format!("{want} auto")],
            "{first} | {then}"
        );
    }
    // Paul wrote no letter of John, and "the first book" on its own is any book.
    for first in ["The first letter of Paul", "The first book"] {
        assert_eq!(last_heard(&[first, "John 4:8."])[..], ["John 4:8 auto"], "{first}");
    }
}

#[test]
fn a_number_the_book_has_not_got_names_no_book() {
    for said in [
        "The third book of Kings chapter 2 verse 3.",
        "The sixth book of Moses chapter 2 verse 3.",
        "The book of Kings chapter 18 verse 21.",
        "One of the kings, chapter 18 verse 21.",
        "The first of the kings was Saul.",
        "The first letter I wrote to Timothy was long.",
    ] {
        assert_eq!(last_heard(&[said]), [""; 0], "{said}");
    }
}
