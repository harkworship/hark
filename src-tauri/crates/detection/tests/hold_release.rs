//! Holds, releases by time, and the small readings around them: what a held item does when the
//! room stays silent, when it is refused, and what plain orders still queue.

use std::time::{Duration, Instant};

use hark_detection::{DetectionMerger, DirectDetector, SongQuery, SongSpotter};

/// What reached the island: auto-queues and cards, as short strings.
#[derive(Debug, Default, PartialEq, Eq)]
struct Seen {
    autos: Vec<String>,
    cards: Vec<String>,
}

/// Plays `text@secs` fragments and `tick@secs` releases, as the app's detect queue would.
fn play(steps: &[(&str, u64)]) -> Seen {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    let mut merger = DetectionMerger::new();
    merger.set_cooldown_ms(0);
    let mut songs = SongSpotter::new();
    let mut seen = Seen::default();
    for (text, secs) in steps {
        let now = t0 + Duration::from_secs(*secs);
        let (verses, queries) = if *text == "tick" {
            (detector.release_held(now), songs.release_held(now))
        } else {
            (detector.detect_at(text, now), songs.spot_at(text, now))
        };
        for merged in merger.merge(verses, vec![]) {
            let verse = &merged.detection.verse_ref;
            let said = match verse.verse_end {
                Some(end) if end != verse.verse_start => {
                    format!("{} {}:{}-{}", verse.book_name, verse.chapter, verse.verse_start, end)
                }
                _ => format!("{} {}:{}", verse.book_name, verse.chapter, verse.verse_start),
            };
            if merged.auto_queued { seen.autos.push(said) } else { seen.cards.push(said) }
        }
        for query in queries {
            let (queued, said) = match query {
                SongQuery::HymnNumber { number, .. } => (true, format!("hymn {number}")),
                SongQuery::HymnCard { number, .. } => (false, format!("hymn {number}")),
                SongQuery::Title(title) => (title.cued, format!("title {}", title.text)),
                SongQuery::HymnCode { code, sure, .. } => (sure, format!("code {code}")),
            };
            if queued { seen.autos.push(said) } else { seen.cards.push(said) }
        }
    }
    seen
}

fn autos(steps: &[(&str, u64)]) -> Vec<String> {
    play(steps).autos
}

/// The fragments said 2 s apart.
fn said(fragments: &str) -> Seen {
    let steps: Vec<(&str, u64)> =
        fragments.split(" || ").enumerate().map(|(at, text)| (text, 2 * at as u64)).collect();
    play(&steps)
}

// Releases by time

#[test]
fn a_held_verse_is_released_by_a_tick_only_after_the_hold_window() {
    for (silence, want) in [(5, 0), (9, 0), (11, 1), (18, 1), (25, 0)] {
        let got = autos(&[("Turn to John 3:16, church,", 0), ("tick", silence)]);
        assert_eq!(got.len(), want, "after {silence} s: {got:?}");
    }
}

#[test]
fn a_held_hymn_number_is_released_after_silence() {
    for silence in [11, 18] {
        assert_eq!(autos(&[("Let us sing hymn 300", 0), ("tick", silence)]), ["hymn 300"]);
        let spelled = autos(&[("Hymn number four hundred and fifty", 0), ("tick", silence)]);
        assert_eq!(spelled, ["hymn 450"], "after {silence} s");
    }
    assert!(autos(&[("Let us sing hymn 300", 0), ("tick", 5)]).is_empty());
}

#[test]
fn a_spelled_hymn_number_ending_on_and_is_never_released_by_time() {
    for silence in [11, 30, 70] {
        let got = play(&[("Hymn number four hundred and", 0), ("tick", silence)]);
        assert!(got.autos.is_empty(), "after {silence} s: {got:?}");
    }
    // The tick did not take 400, so a late "fifty" can no longer cost the right number.
    let open = "Let us sing hymn number four hundred and";
    let late = autos(&[(open, 0), ("tick", 11), ("fifty", 12)]);
    assert!(!late.contains(&"hymn 400".to_string()), "{late:?}");
    let soon = autos(&[(open, 0), ("tick", 3), ("fifty", 4)]);
    assert_eq!(soon, ["hymn 450"]);
}

#[test]
fn a_refusal_after_the_hold_still_wins_when_no_tick_fell_between() {
    let got = said("Turn to John 3:16, church, || we are not reading it now");
    assert!(got.autos.is_empty(), "{got:?}");
    let got = said("Let us sing hymn 450, || but not now, after the announcements");
    assert!(got.autos.is_empty(), "{got:?}");
}

// Song of Solomon

#[test]
fn song_of_solomon_is_a_book_and_not_song_talk() {
    let fixed = autos(&[("Turn to Song of Solomon 2:4, I mean", 0), ("2:5", 2)]);
    assert_eq!(fixed, ["Song of Solomon 2:5"]);
    let got = said("Turn to Song of Solomon 2:4, church || we are not reading it now");
    assert!(got.autos.is_empty(), "{got:?}");
}

// Fixes after a correction word

#[test]
fn only_a_fix_is_read_as_a_verse_after_a_correction_word() {
    for (fix, want) in [
        ("3:17", "John 3:17"),
        ("3:17 and 18", "John 3:17-18"),
        ("17 to 19", "John 3:17-19"),
        ("3:17.", "John 3:17"),
    ] {
        let got = autos(&[("John 3:16, I mean", 0), (fix, 2)]);
        assert_eq!(got, [want], "{fix}");
        let joined = autos(&[(&format!("John 3:16, I mean {fix}"), 0)]);
        assert_eq!(joined, [want], "joined {fix}");
    }
}

#[test]
fn times_and_counts_after_a_correction_word_are_not_verses() {
    for text in ["10:30 is when we meet.", "4, 5", "4 and 5 things", "3 of you"] {
        let got = said(&format!("John 3:16, I mean || {text}"));
        assert!(!got.autos.iter().any(|a| a != "John 3:16"), "{text}: {got:?}");
        let joined = said(&format!("John 3:16, I mean {text}"));
        assert!(!joined.autos.iter().any(|a| a != "John 3:16"), "joined {text}: {joined:?}");
    }
}

// Not

#[test]
fn a_denied_reference_after_a_verse_leaves_the_verse_queued() {
    assert_eq!(autos(&[("Turn to John 3:16, not John 3:17.", 0)]), ["John 3:16"]);
    assert_eq!(autos(&[("Turn to John 3:16, not 3:17", 0)]), ["John 3:16"]);
}

#[test]
fn a_no_not_correction_queues_the_new_verse_only() {
    assert_eq!(autos(&[("Turn to John 3:16, no, not 3:16, 3:17.", 0)]), ["John 3:17"]);
}

#[test]
fn a_bare_verse_number_after_a_correction_word_gives_a_card_in_one_fragment_or_two() {
    for text in ["John 3:16, I mean 17", "John 3:16, I mean || 17"] {
        let got = said(text);
        assert!(got.autos.is_empty(), "{text}: {got:?}");
        assert_eq!(got.cards.last().map(String::as_str), Some("John 3:17"), "{text}");
    }
}

// Smaller readings

#[test]
fn a_chapter_followed_by_an_address_word_still_gives_the_chapter() {
    // A whole chapter waits for a verse, so the quiet tick after it sends it.
    for (text, chapter) in [
        ("Turn to Psalm 121, brethren", "Psalms 121:1"),
        ("Turn to Psalm 23, church.", "Psalms 23:1"),
        ("Turn to Psalm 23 church", "Psalms 23:1"),
        ("Let us take Psalm one hundred and twenty one.", "Psalms 121:1"),
        ("Make una turn go Psalm 23.", "Psalms 23:1"),
    ] {
        let got = said(&format!("{text} || tick"));
        assert_eq!(got.autos, [chapter], "{text}: {got:?}");
        assert!(got.cards.is_empty(), "{text}: {got:?}");
    }
}

#[test]
fn a_lowercase_tail_after_a_weak_song_cue_is_not_cued() {
    for text in [
        "Our last song is done, please be seated.",
        "The next song is going to be a fast one.",
        "Our next song is coming up",
        "Our last song is || done, let us pray",
    ] {
        assert!(said(text).autos.is_empty(), "{text}");
    }
    // Lowercase in the transcript is still looked up, uncued.
    assert_eq!(said("Our next song is amazing grace").cards, ["title amazing grace"]);
    assert_eq!(said("Our next song is Amazing Grace.").autos, ["title Amazing Grace"]);
}

#[test]
fn a_reading_cut_short_is_still_a_plain_order() {
    for text in [
        "Turn to Romans 8:28, we will not read the whole chapter.",
        "Turn to John 3:16, we are not going to read the whole chapter, just this verse.",
    ] {
        assert_eq!(said(text).autos.len(), 1, "{text}");
    }
    let refused = said("Turn to Romans 8:28, we will not read it now.");
    assert!(refused.autos.is_empty(), "{refused:?}");
}

#[test]
fn a_pidgin_deferral_before_the_item_is_a_card_at_most() {
    for text in ["We go read am later, John 3:16", "Una go read am for house, John 3:16"] {
        let got = said(text);
        assert!(got.autos.is_empty(), "{text}: {got:?}");
    }
    assert_eq!(said("Make we open Bible go John 3:16").autos, ["John 3:16"]);
}

// A split fix reads like the joined line

/// The fragments said as one.
fn joined(fragments: &str) -> Seen {
    play(&[(&fragments.replace(" || ", " "), 0)])
}

#[test]
fn a_split_fix_with_words_after_it_queues_the_fix() {
    for (pieces, want) in [
        ("Turn to John 3:16, I mean || 3:17, sorry about that", "John 3:17"),
        ("Turn to John 3:16, I mean || 3:17, please", "John 3:17"),
        ("Turn to John 3:16, I mean || 3:17 church", "John 3:17"),
        ("Turn to John 3:16, sorry, || 3:17, church.", "John 3:17"),
        ("Turn to John 3:16, sorry, || 17, please.", "John 3:17"),
        ("Turn to John 3:16, I mean || 3:17 and verse 18", "John 3:17-18"),
        ("Turn to John 3:16, I mean || 3:17, 18", "John 3:17-18"),
        ("Turn to John 3:16, I mean || it's 3:17", "John 3:17"),
    ] {
        assert_eq!(said(pieces).autos, [want], "{pieces}");
        assert_eq!(joined(pieces).autos, [want], "joined {pieces}");
    }
}

#[test]
fn a_split_fix_sends_the_verses_before_the_held_one_only_once() {
    for (first, next, fix) in [
        ("Turn to Romans 8:28 and John 3:16,", "no, not 3:16, 3:17", "John 3:17"),
        ("Turn to Romans 8:28 and John 3:16, I mean", "3:17", "John 3:17"),
        ("Turn to Romans 8:28 and John 3:16,", "and verse 17", "John 3:16-17"),
    ] {
        let got = play(&[(first, 0), (next, 2)]);
        assert_eq!(got.autos, ["Romans 8:28", fix], "{first} / {next}");
    }
}

#[test]
fn a_split_lone_number_after_a_correction_is_a_card_like_the_joined_line() {
    for (first, next, card) in [
        ("Turn to John 3:16, I mean", "17", "John 3:17"),
        ("Turn to John 3:16, I mean", "2", "John 3:2"),
        ("Turn to John 3:16, sorry,", "17.", "John 3:17"),
        ("Romans 8 28, sorry,", "8", "Romans 8:8"),
    ] {
        let got = play(&[(first, 0), (next, 2)]);
        assert!(got.autos.is_empty(), "{first} / {next}: {got:?}");
        assert!(got.cards.contains(&card.to_owned()), "{first} / {next}: {got:?}");
        let one = play(&[(&format!("{first} {next}"), 0)]);
        assert!(one.autos.is_empty(), "joined {first} {next}: {one:?}");
        assert_eq!(got.cards.last(), one.cards.last(), "{first} / {next}");
    }
    let got = play(&[("Turn to John 3:16, sorry,", 0), ("3:17", 2)]);
    assert_eq!(got.autos, ["John 3:17"]);
}

#[test]
fn a_correction_the_next_fragment_does_not_fix_stays_a_card() {
    for next in ["10:30 is when we meet", "4, 5", "3 people came", "5 o'clock"] {
        let steps = [("Turn to Romans 8:28, I mean", 0), (next, 2), ("tick", 30)];
        let got = play(&steps);
        assert!(got.autos.is_empty(), "{next}: {got:?}");
        assert_eq!(got.cards, ["Romans 8:28"], "{next}");
    }
}

#[test]
fn a_split_not_reads_like_the_joined_line() {
    for (pieces, want) in [
        ("Turn to John 3:16, || no, not 3:16, 3:17.", vec!["John 3:17"]),
        ("Turn to Romans 8:28, || sorry, not 8:28, 8:38", vec!["Romans 8:38"]),
        ("Turn to John 3:16, || not John 3:17.", vec!["John 3:16"]),
        ("Turn to John 3:16, || not 3:17", vec!["John 3:16"]),
        ("Turn to Romans 3:10, no, || not one", vec!["Romans 3:10"]),
    ] {
        assert_eq!(said(pieces).autos, want, "{pieces}");
        assert_eq!(joined(pieces).autos, want, "joined {pieces}");
    }
}

// Not, in an order and elsewhere

#[test]
fn x_not_y_keeps_x_only_in_an_order_that_ends_with_y() {
    for text in [
        "Was it John 3:16 not John 3:17?",
        "Is it John 3:16 not John 3:17?",
        "John 3:16 not John 3:17 is what Paul quoted",
        "It was John 3:16, not John 3:17, that Luther called his favourite",
        "She said John 3:16, not John 3:17.",
        "Turn to John 3:16, not John 3:17 and then we will pray.",
        "Should we turn to John 3:16, not John 3:17?",
    ] {
        let got = play(&[(text, 0)]);
        assert!(got.autos.is_empty(), "{text}: {got:?}");
        assert_eq!(got.cards.len(), 2, "{text}: {got:?}");
    }
    for text in [
        "Turn to John 3:16, not John 3:17.",
        "Turn to John 3:16, not John 3:17",
        "Turn to John 3:16, not 3:17, church.",
        "Let us read John 3:16 not John 3:17 please.",
    ] {
        assert_eq!(autos(&[(text, 0)]), ["John 3:16"], "{text}");
    }
    // The 3:18 is an order of its own, and the first two are not.
    assert_eq!(autos(&[("Turn to John 3:16 not John 3:17 but John 3:18.", 0)]), ["John 3:18"]);
}

// A late next fragment

#[test]
fn a_late_fragment_decides_a_hold_the_tick_did_not_release() {
    // The room was not quiet, so no tick fired, and the next words came after the window.
    for (pieces, want) in [
        ("Turn to John 3:16, church, || for God so loved the world", vec!["John 3:16"]),
        ("Turn to Romans 8:28, || and verse 29 as well.", vec!["Romans 8:28-29"]),
        ("Let us sing hymn 450, || all of us stand up and sing", vec!["hymn 450"]),
        ("Turn to John 3:16, church, || we are not reading it today", vec![]),
        ("Let us sing hymn 450, || but not now, after the announcements", vec![]),
    ] {
        for at in [12, 18, 19] {
            let (first, second) = pieces.split_once(" || ").unwrap();
            let got = autos(&[(first, 0), (second, at)]);
            assert_eq!(got, want, "{pieces} at {at}");
        }
        assert_eq!(joined(pieces).autos, want, "joined {pieces}");
    }
}

#[test]
fn a_fragment_after_the_late_limit_decides_nothing() {
    let got = play(&[("Turn to John 3:16, church,", 0), ("for God so loved the world", 25)]);
    assert!(got.autos.is_empty(), "{got:?}");
    // A hold that waits on more words ("and", "I mean") is stale after the window, as before.
    let got = autos(&[("Turn to John 3:16, I mean", 0), ("let us pray", 12)]);
    assert!(got.is_empty(), "{got:?}");
}

// What the tick asks about

#[test]
fn only_a_hold_the_tick_could_release_counts_as_holding() {
    let t0 = Instant::now();
    for (text, holding) in [
        ("Turn to John 3:16, church,", true),
        ("Turn to John 3:16, um,", true),
        ("Turn to John 3:16, and", true),
        ("Turn to John 3:16, I mean", false),
        ("Turn to Romans 8:28, sorry,", false),
        ("Turn to John 3:16, not", false),
        ("Turn to John 3:16.", false),
    ] {
        let mut detector = DirectDetector::new();
        detector.detect_at(text, t0);
        assert_eq!(detector.is_holding(), holding, "{text}");
    }
    let mut detector = DirectDetector::new();
    detector.detect_at("Turn to John 3:16, church,", t0);
    detector.release_held(t0 + Duration::from_secs(11));
    assert!(!detector.is_holding());

    for (text, holding) in [
        ("Let us sing hymn 300", true),
        ("Let us sing hymn number four hundred and", false),
        ("Hymn number four hundred and", false),
        ("Let us sing", false),
    ] {
        let mut songs = SongSpotter::new();
        songs.spot_at(text, t0);
        assert_eq!(songs.is_holding(), holding, "{text}");
    }
    let mut songs = SongSpotter::new();
    songs.spot_at("Let us sing hymn 300", t0);
    songs.release_held(t0 + Duration::from_secs(11));
    assert!(!songs.is_holding());
}

// A split reads as its joined line

/// Plays the pieces `gap` seconds apart, and says what they auto-queued.
fn split_autos(pieces: &str, gap: u64) -> Vec<String> {
    let steps: Vec<(&str, u64)> =
        pieces.split(" || ").enumerate().map(|(at, text)| (text, gap * at as u64)).collect();
    play(&steps).autos
}

/// Checks that the pieces, 2 s and 12 s apart, auto-queue `want` and what the joined line does.
fn reads_as_joined(pieces: &str, want: &[&str]) {
    assert_eq!(joined(pieces).autos, want, "joined {pieces}");
    for gap in [2, 12] {
        assert_eq!(split_autos(pieces, gap), want, "{pieces} at {gap} s");
    }
}

#[test]
fn a_refusal_without_a_number_leaves_the_held_verse_a_card() {
    for refusal in [
        "no, sorry, not that one",
        "not that one",
        "oh sorry, that's wrong",
        "wait, wrong verse",
        "no, that's not it",
        "No. Wrong verse.",
        "Not that one, sorry.",
    ] {
        reads_as_joined(&format!("Turn to John 3:16, || {refusal}"), &[]);
    }
}

#[test]
fn a_bare_number_after_not_is_read_like_a_named_one() {
    for pieces in [
        "Turn to Romans 8:28, not || 8:38, sorry",
        "Turn to John 3:16, not || 3:17, I mean",
        "Was it John 3:16, || not 3:17?",
        "Was it John 3:16, not 3:17?",
        "John 3:16, not 3:17, is what Paul quoted",
    ] {
        reads_as_joined(pieces, &[]);
    }
    reads_as_joined("Turn to John 3:16, not 3:17", &["John 3:16"]);
    reads_as_joined("Turn to John 3:16, || not 3:17", &["John 3:16"]);
}

#[test]
fn a_correction_with_words_and_no_fix_is_a_card() {
    reads_as_joined("Turn to John 3:16, I mean the one before it", &[]);
    reads_as_joined("Turn to John 3:16, I mean || the one before it", &[]);
    reads_as_joined("Turn to John 3:16, I mean || it is 17", &[]);
    let steps = [("Turn to John 3:16, I mean", 0), ("3:17 we are not reading today", 2)];
    assert_eq!(play(&steps).autos, ["John 3:17"]);
    assert_eq!(joined("Turn to John 3:16, I mean || 3:17 we are not reading today").autos,
        ["John 3:17"]);
}

#[test]
fn pauses_and_a_repeated_no_before_not_still_fix_the_verse() {
    for opener in [
        "No. Not 3:16, 3:17.",
        "no - not 3:16, 3:17",
        "no... not 3:16, 3:17",
        "No, no, not 3:16, 3:17",
        "no, not 3:16, 3:17",
    ] {
        reads_as_joined(&format!("Turn to John 3:16, || {opener}"), &["John 3:17"]);
    }
    // Without a "no" the 3:17 is only a card, and 3:16 is not queued again.
    reads_as_joined("Turn to John 3:16, || Not 3:16. 3:17.", &[]);
}

#[test]
fn a_hymn_held_on_a_word_reads_as_its_joined_line() {
    reads_as_joined("Let us sing hymn 23, not || 24, sorry", &[]);
    reads_as_joined("Let us sing hymn 23, || maybe later", &[]);
    reads_as_joined("Let us sing hymn 23, || not that one", &[]);
    reads_as_joined("Let us sing hymn 23, || no, sorry, not that one", &[]);
    reads_as_joined("Hymn 72, || please stand", &["hymn 72"]);
    reads_as_joined("Hymn 72, || we sang it last week", &[]);
}

#[test]
fn a_dash_is_a_pause_before_a_title_correction() {
    reads_as_joined("Let's sing Amazing Grace, || \u{2014} no, sorry \u{2014}", &[]);
    reads_as_joined("Let's sing Amazing Grace, || no, sorry", &[]);
    reads_as_joined("Let's sing Amazing Grace, \u{2014} no, sorry \u{2014}", &[]);
}

#[test]
fn a_comma_hold_is_decided_by_the_next_fragment_only_for_twenty_seconds() {
    let first = "Turn to John 3:16, church,";
    assert_eq!(autos(&[(first, 0), ("let us pray", 19)]), ["John 3:16"]);
    assert!(autos(&[(first, 0), ("let us pray", 21)]).is_empty());
    let hymn = "Let us sing hymn 450,";
    assert_eq!(autos(&[(hymn, 0), ("let us stand", 19)]), ["hymn 450"]);
    assert!(autos(&[(hymn, 0), ("let us stand", 21)]).is_empty());
}

// A filler or an address between a verse and the next one

#[test]
fn a_filler_or_address_before_and_a_verse_reads_as_if_it_were_not_said() {
    for line in [
        "Romans 8:28, and verse 29",
        "Romans 8:28, um, and verse 29",
        "Romans 8:28, uh, and verse 29",
        "Romans 8:28, ehm, and verse 29",
        "Romans 8:28, church, and verse 29",
        "Romans 8:28 church and verse 29",
        "Romans 8:28, um, church, and verse 29",
        "Romans 8:28, beloved, and 29",
    ] {
        assert_eq!(said(line).autos, ["Romans 8:28-29"], "{line}");
    }
    assert_eq!(said("Psalm 91 1, um, and 2").autos, ["Psalms 91:1-2"]);
    assert_eq!(said("John 3:16, um, 17").autos, ["John 3:16-17"]);
}

#[test]
fn a_split_before_and_a_verse_with_a_filler_or_address_in_it_joins_the_verses() {
    for line in [
        "Romans 8:28, um, || and verse 29",
        "Romans 8:28, || um, and verse 29",
        "Romans 8:28, church, || and 29",
        "Proverbs 3:5, church || and verse 6",
    ] {
        let got = said(line);
        let want = if line.starts_with("Proverbs") { "Proverbs 3:5-6" } else { "Romans 8:28-29" };
        assert_eq!(got.autos, [want], "{line}");
    }
}

#[test]
fn a_verse_said_after_a_pause_or_filler_with_no_and_is_the_one_asked_for() {
    for (line, auto, card) in [
        ("Romans 8 28, verse 38", "Romans 8:38", "Romans 8:28"),
        ("Romans 8 28, um, verse 38", "Romans 8:38", "Romans 8:28"),
        ("Psalm 91 1, verse 2", "Psalms 91:2", "Psalms 91:1"),
        ("Romans 8 28, um, || verse 38", "Romans 8:38", "Romans 8:28"),
        ("Psalm 91 1, ehm, || verse 2", "Psalms 91:2", "Psalms 91:1"),
    ] {
        let got = said(line);
        assert_eq!(got.autos, [auto], "{line}");
        assert_eq!(got.cards, [card], "{line}");
    }
}

#[test]
fn another_chapter_or_a_correction_after_a_filler_keeps_its_reading() {
    assert!(said("John 3:16, uh, 3:17").autos.is_empty());
    assert!(said("John 3:16, um, chapter 4 verse 2").autos.is_empty());
    assert!(said("John 3:16, um, not verse 17").autos.is_empty());
    assert!(said("John 3:16, um, || not verse 17").autos.is_empty());
    assert!(said("Romans 8:28, um, verse 38 says").autos.is_empty());
    assert_eq!(said("John 3:16, um, sorry, verse 17").autos, ["John 3:17"]);
}

#[test]
fn a_deferred_item_is_never_released_by_time() {
    for text in [
        "Later in the service we will sing hymn 100",
        "After the offering we will sing hymn 100",
        "When we come back we'll sing hymn 100",
        "Next week we will sing hymn 100",
        "At the evening service we will sing hymn 100",
        "Tomorrow at the youth meeting, hymn 100",
        "Later in the service, hymn 100",
        "Later in the service we will sing hymn four hundred",
        "Later in the service we will read John 3:16",
        "After the offering we will read John 3:16",
        "Next week we will read John 3:16",
    ] {
        let seen = play(&[(text, 0), ("tick", 11), ("tick", 14)]);
        assert!(seen.autos.is_empty(), "{text}: {seen:?}");
        assert!(!seen.cards.is_empty(), "{text}: {seen:?}");
    }
    // The next fragment grows a deferred number into a card, never a queue.
    let seen = play(&[("Later in the service we will sing hymn four", 0), ("hundred and six", 2)]);
    assert!(seen.autos.is_empty(), "{seen:?}");
    // An item with no deferral is still released by time.
    assert_eq!(autos(&[("Let us sing hymn 100", 0), ("tick", 11)]), ["hymn 100"]);
}

#[test]
fn a_verse_range_end_said_after_a_hold_is_kept() {
    for gap in [2, 12] {
        let seen = play(&[("Turn to John 3:16 and", 0), ("17, for God so loved the world", gap)]);
        let all: Vec<&String> = seen.autos.iter().chain(&seen.cards).collect();
        assert!(all.iter().any(|name| name.ends_with("3:16-17") || name.ends_with("3:17")),
            "gap {gap}: {seen:?}");
    }
}

#[test]
fn a_hymn_put_off_by_the_next_fragment_is_not_queued() {
    for pieces in [
        "Let us sing hymn 100 || no, wait",
        "Let us sing hymn 100 || sorry, not that one",
        "Let us sing hymn 100 || no",
        "Let us sing hymn 100 || not yet",
        "Let us sing hymn 100 || not now",
        "Let us sing hymn 100 || hold on",
        "Let us sing hymn 100 || actually, later",
        "Let us sing hymn 100 || let's wait for the choir",
        "Let us sing hymn 45, church || hold on",
    ] {
        reads_as_joined(pieces, &[]);
    }
    let quiet = [("Let us sing hymn 100", 0), ("no, wait", 2), ("tick", 13)];
    assert!(autos(&quiet).is_empty());
}

#[test]
fn an_item_said_in_place_of_the_first_is_the_only_one_queued() {
    reads_as_joined("Let us sing hymn 100 || let's sing hymn 200 instead", &["hymn 200"]);
    reads_as_joined("Turn to John 3:16, || Romans 8:28 instead", &["Romans 8:28"]);
    reads_as_joined("Turn to John 3:16, church, || wait", &[]);
    assert!(autos(&[("Let us sing Amazing Grace", 0), ("It Is Well instead", 2)])
        .iter()
        .all(|said| !said.contains("Amazing Grace")));
}

#[test]
fn a_call_the_next_fragment_goes_on_from_still_queues() {
    reads_as_joined("Let us sing hymn 100 || please stand", &["hymn 100"]);
    assert_eq!(joined("Let us sing hymn 100 and twenty").autos, ["hymn 120"]);
    assert_eq!(split_autos("Let us sing hymn 100 || and twenty", 2), ["hymn 120"]);
}

#[test]
fn a_put_off_the_word_lists_missed_is_a_card() {
    for said in [
        "We'll sing hymn 45 at the close",
        "We will sing hymn 100 at the end of the service",
        "The choir will sing hymn 45 during the offering",
        "During the offering we will sing hymn 45",
        "During the offering we will read John 3:16",
        "As soon as the choir is done, we will sing hymn 45",
        "John 3:16 is the verse everyone knows, but today we will not read it",
        "When you get home, read Psalm 91:1",
        "When David was afraid he wrote Psalm 56:3",
    ] {
        assert!(said_autos(said).is_empty(), "{said}");
    }
    for said in ["Let us close with hymn 45", "We'll close with hymn 45"] {
        assert_eq!(said_autos(said), ["hymn 45"], "{said}");
    }
    // The whole service is now, so it puts nothing off.
    assert_eq!(said_autos("During the service we will read John 3:16"), ["John 3:16"]);
}

fn said_autos(text: &str) -> Vec<String> {
    play(&[(text, 0)]).autos
}

#[test]
fn a_split_event_clause_reads_like_the_joined_line() {
    let joined = said_autos("Once the offering is done, turn to John 3:16");
    assert!(joined.is_empty());
    assert!(autos(&[("Once the offering is done,", 0), ("turn to John 3:16", 2)]).is_empty());
}

#[test]
fn nah_with_a_pause_says_no_and_is_not_nahum() {
    for said in ["Turn to John 3:16. Nah, 3:18", "Turn to John 3:16, nah, 3:18"] {
        assert_eq!(said_autos(said), ["John 3:18"], "{said}");
    }
    assert_eq!(said_autos("Turn to Nahum 3:18"), ["Nahum 3:18"]);
}

#[test]
fn a_round_number_goes_out_when_the_next_fragment_adds_no_number() {
    let steps = [("Let us sing hymn number 100", 0), ("and let us all stand", 12)];
    assert_eq!(autos(&steps), ["hymn 100"]);
    let steps = [("Let us sing hymn number 100", 0), ("and twenty", 2)];
    assert_eq!(autos(&steps), ["hymn 120"]);
    let steps = [("Let us sing hymn number 100", 0), ("and twenty five", 2)];
    assert_eq!(autos(&steps), ["hymn 125"]);
}

#[test]
fn a_verse_left_on_a_lone_and_is_released_as_the_plain_verse() {
    assert_eq!(autos(&[("Turn to John 3:16 and", 0), ("tick", 11)]), ["John 3:16"]);
    assert!(autos(&[("Turn to John 3:16 and", 0), ("tick", 3)]).is_empty());
}

#[test]
fn a_wait_word_about_god_after_an_item_still_keeps_it_a_card() {
    for said in ["wait on the Lord", "hold on to Jesus", "let us wait upon the Lord as we sing"] {
        let seen = play(&[("Let us sing hymn 100", 0), (said, 2), ("tick", 13)]);
        assert_eq!((seen.autos.len(), seen.cards.len()), (0, 1), "{said}: {seen:?}");
    }
    let seen = play(&[("Turn to John 3:16, church,", 0), ("Wait upon the Lord.", 2), ("tick", 13)]);
    assert_eq!((seen.autos.len(), seen.cards.len()), (0, 1), "{seen:?}");
    let got = autos(&[("Turn to John 3:16,", 0), ("instead of fear, we have love", 2), ("tick", 13)]);
    assert_eq!(got, ["John 3:16"]);
}

#[test]
fn a_put_off_said_in_any_voice_keeps_the_item_a_card() {
    for (first, put_off) in [
        ("Turn to John 3:16, church,", "Abeg wait."),
        ("Turn to John 3:16, church,", "Brethren, wait."),
        ("Turn to John 3:16, church,", "Ah, wait."),
        ("Turn to John 3:16, church,", "Make we wait small."),
        ("Let us sing hymn 100", "Pastor, wait."),
        ("Turn to John 3:16,", "one moment."),
        ("Turn to John 3:16,", "just a second."),
        ("Turn to John 3:16,", "give me a minute."),
        ("Turn to John 3:16,", "hang on a sec"),
        ("Let us sing hymn 45,", "one moment."),
        ("Let us sing hymn 45,", "give me a minute."),
        ("Let us sing Amazing Grace,", "one moment."),
    ] {
        let seen = play(&[(first, 0), (put_off, 2), ("tick", 13)]);
        assert!(seen.autos.is_empty(), "{first} / {put_off}: {seen:?}");
    }
}

#[test]
fn wait_in_a_sermon_sentence_does_not_put_the_item_off() {
    for said in [
        "Hold up your Bibles.",
        "God gave his son for us instead.",
        "be transformed instead.",
        "stop and think about this.",
        "Stop! God so loved the world.",
    ] {
        let got = autos(&[("Turn to John 3:16, church,", 0), (said, 2), ("tick", 13)]);
        assert_eq!(got, ["John 3:16"], "{said}");
    }
    let got = autos(&[("Let us sing hymn 45", 0), ("Hold up your hymn books.", 2), ("tick", 13)]);
    assert_eq!(got, ["hymn 45"]);
}

#[test]
fn instead_cuts_whole_words_off_a_title() {
    for said in ["Instead, It Is Well.", "Instead It Is Well", "Instead, éé.", "It Is Well instead."] {
        let seen = play(&[("Let us sing Amazing Grace,", 0), (said, 2)]);
        for item in seen.cards.iter().chain(&seen.autos) {
            assert!(!item.contains("Instea") && !item.contains("Instead It"), "{said}: {item}");
        }
    }
    let seen = play(&[("Let us sing Amazing Grace,", 0), ("It Is Well instead.", 2)]);
    assert!(seen.cards.contains(&"title It Is Well".to_string()), "{seen:?}");
    // Lead words and a call are no part of the title, and the word "instead" is never in one.
    for said in [
        "Sorry, It Is Well instead.",
        "Actually, It Is Well instead.",
        "Sorry, instead, It Is Well.",
        "Let's sing It Is Well instead.",
        "No, It Is Well instead.",
        "Let's do It Is Well instead.",
    ] {
        let seen = play(&[("Let us sing Amazing Grace,", 0), (said, 2)]);
        let all: Vec<_> = seen.cards.iter().chain(&seen.autos).collect();
        assert!(all.iter().any(|item| **item == "title It Is Well"), "{said}: {seen:?}");
        assert!(all.iter().all(|item| !item.to_lowercase().contains("instead")), "{said}: {seen:?}");
    }
    let seen = play(&[("Let us sing Amazing Grace,", 0), ("No, Hosanna.", 2)]);
    assert!(seen.cards.contains(&"title Hosanna".to_string()), "{seen:?}");
    assert!(!seen.autos.contains(&"title Amazing Grace".to_string()), "{seen:?}");
    let seen = play(&[("Let us sing Amazing Grace", 0), ("Instead, Jesus said come to me.", 2)]);
    assert!(seen.autos.iter().chain(&seen.cards).all(|item| item != "title Amazing Grace Instead"));
}

#[test]
fn instead_after_a_held_item_names_an_item_or_it_is_talk() {
    for (held, said, item) in [
        ("Let us sing Amazing Grace,", "Instead, Hosanna.", "title Hosanna"),
        ("Let us sing Amazing Grace,", "Hosanna instead.", "title Hosanna"),
        ("Let us sing Amazing Grace,", "Majesty instead.", "title Majesty"),
        ("Let us sing hymn 45, choir,", "Hosanna instead.", "hymn 45"),
    ] {
        let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
        if item == "hymn 45" {
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
        } else {
            assert!(!seen.autos.contains(&"title Amazing Grace".to_string()), "{said}: {seen:?}");
            assert!(seen.cards.contains(&item.to_string()), "{said}: {seen:?}");
        }
    }
    for said in [
        "Peter and John ran instead.",
        "God chose David instead.",
        "God sent Jesus instead.",
        "Jesus Christ died for us instead.",
        "Mary and Martha served instead.",
        "He gave 1 son instead.",
        "Abraham and Sarah waited instead.",
        "Instead, Jesus said come to me.",
    ] {
        let got = autos(&[("Turn to John 3:16, church,", 0), (said, 2), ("tick", 13)]);
        assert_eq!(got, ["John 3:16"], "{said}");
        let got = autos(&[("Let us sing Amazing Grace,", 0), (said, 2)]);
        assert_eq!(got, ["title Amazing Grace"], "{said}");
    }
    let seen = play(&[("Turn to John 3:16, church,", 0), ("Instead.", 2), ("tick", 13)]);
    assert!(seen.autos.is_empty(), "{seen:?}");
}

#[test]
fn any_wait_that_is_not_the_sermon_holds_the_item() {
    let waits = [
        "Wait a bit.", "Hold on, hold on.", "Oh wait, the projector is off.", "Wait wait wait.",
        "Wait, wait.", "Wait small.", "Hold on small.", "Wait a little.", "Hold on first.",
        "Wait, let me finish.", "Hold on, let me finish this point.", "Wait till the choir is done.",
        "Wait, make the choir finish.", "Hold on, the choir still dey sing.",
        "Sorry, wait for the lights.", "Abeg hold on small.", "Ah ah, wait first",
        "Make we hold on small", "Pastor say make we wait", "E be like say we go wait small",
        "Give us a moment", "Give us one moment please", "Give me two minutes", "Give us a minute",
        "Bear with me", "One minute, church.", "Just a moment, please, church.",
        "Let the choir finish first", "Let me just pray first", "Wait for the end of the sermon.",
        "Hold on for the reading.", "1 minute please", "Pastor say, make we wait.",
    ];
    for said in waits {
        for held in ["Turn to John 3:16, church,", "Let us sing hymn 45, choir,", "Let us sing Amazing Grace,"] {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
            assert!(seen.cards.iter().all(|card| !card.contains("Wait")), "{said}: {seen:?}");
        }
    }
    for said in [
        "Hold up your Bibles.",
        "Stop! God so loved the world.",
        "25 minutes is all we have.",
        "In a moment, in the twinkling of an eye.",
    ] {
        let got = autos(&[("Let us sing Amazing Grace,", 0), (said, 2)]);
        assert_eq!(got, ["title Amazing Grace"], "{said}");
    }
}

#[test]
fn an_item_said_again_after_a_put_off_queues() {
    let got = autos(&[("Let us sing hymn 100", 0), ("not yet", 2), ("Okay, hymn 100.", 4)]);
    assert_eq!(got, ["hymn 100"]);
    let got = autos(&[("Turn to John 3:16, church,", 0), ("not now", 2), ("Now turn to John 3:16.", 4)]);
    assert_eq!(got, ["John 3:16"]);
}

#[test]
fn during_a_part_with_an_order_is_now_and_without_one_is_a_plan() {
    assert_eq!(said_autos("During the offering, let us sing hymn 45."), ["hymn 45"]);
    assert_eq!(said_autos("During the offering, turn to John 3:16."), ["John 3:16"]);
    for plan in [
        "During the offering we will sing hymn 45",
        "The choir will sing hymn 45 during the offering",
        "During the offering we will read John 3:16",
    ] {
        assert!(said_autos(plan).is_empty(), "{plan}");
    }
}

#[test]
fn nah_after_turn_to_is_the_book() {
    assert_eq!(said_autos("Turn to Nah. 3:18"), ["Nahum 3:18"]);
    assert_eq!(said_autos("Turn to Nah 3:18"), ["Nahum 3:18"]);
}

const HELD: [(&str, &str); 3] = [
    ("Turn to John 3:16, church,", "John 3:16"),
    ("Let us sing hymn 45, choir,", "hymn 45"),
    ("Let us sing Amazing Grace,", "title Amazing Grace"),
];

#[test]
fn every_put_off_holds_and_every_sermon_line_releases_all_three_kinds() {
    let put_offs = [
        "Kindly hold on.", "Could we wait a bit?", "We need to wait for the pastor.",
        "Wait for the pastor.", "Wait for my signal.", "Wait for the organist.", "Stop, stop.",
        "Stop! Let me pray first.", "Pause.", "Hold it.", "Hold that.", "Hang tight.",
        "Hold your horses.", "A minute please.", "1 minute please.", "Give me small time.",
        "Please exercise patience.", "Let me first welcome our visitors.",
        "Let me first say something.", "Let's hold that thought.", "Let's not do that yet.",
        "We'll come back to that.", "Let's all wait.", "Ehen, wait.", "I said wait.",
        "Make una wait.", "Let's keep that for later.", "Excuse me, one moment.", "Ɛyɛ, wait",
        "ẹ wait", "Ẹ jọ̀ọ́, hold on",
        "Wait on the Lord, church.", "Wait for the Lord.", "Hold on to Jesus.",
        "Hold fast to Jesus.",
    ];
    let sermon = [
        "Hope in God.", "Hold up your Bible.", "Stop and think.",
        "25 minutes is all we have.", "5 minutes from now we will stand.",
        "2 minutes ago he spoke.",
        "We wait upon him.",
    ];
    for (held, item) in HELD {
        for said in put_offs {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
        }
        for said in sermon {
            let got = autos(&[(held, 0), (said, 2)]);
            assert_eq!(got, [item], "{held} / {said}");
        }
    }
}

#[test]
fn a_put_off_cut_in_two_keeps_the_item_held() {
    let cases = [
        ("Turn to John 3:16, church,", "wait for", "the choir to finish."),
        ("Let us sing hymn 45,", "hold", "on, the pianist."),
        ("Let us sing hymn 45, choir,", "give", "me a minute."),
        ("Let us sing Amazing Grace,", "let me", "pray first"),
        ("Turn to John 3:16, church,", "wait on", "the pianist."),
    ];
    for (held, cut, rest) in cases {
        let seen = play(&[(held, 0), (cut, 2), (rest, 3), ("tick", 14)]);
        assert!(seen.autos.is_empty(), "{held} / {cut} / {rest}: {seen:?}");
    }
}

#[test]
fn instead_in_lowercase_names_an_item_and_never_queues_the_held_one() {
    let named = [
        "We'll do hosanna instead.", "let's do it is well instead.",
        "way maker instead.", "The next one instead.",
        "the third one instead.", "The next verse instead.", "Psalm 23 instead.",
        "Verse 17 instead.", "forty six instead.", "let's sing instead",
    ];
    for (held, _) in HELD {
        for said in named {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
            assert!(
                seen.cards.iter().all(|card| !card.contains("instead") && !card.contains("We'll")),
                "{held} / {said}: {seen:?}"
            );
        }
    }
    // A story about someone is the sermon, so the held item is read.
    for said in ["God chose David instead.", "Peter and John ran instead."] {
        for (held, item) in HELD {
            assert_eq!(autos(&[(held, 0), (said, 2)]), [item], "{held} / {said}");
        }
    }
}

#[test]
fn a_title_of_put_off_words_is_no_title() {
    for said in ["let's sing instead", "Excuse me, one moment.", "The next one instead."] {
        let seen = play(&[("Let us sing Amazing Grace,", 0), (said, 2), ("tick", 13)]);
        assert!(seen.autos.is_empty(), "{said}: {seen:?}");
        assert!(seen.cards.iter().all(|card| card.contains("Amazing")), "{said}: {seen:?}");
    }
}

#[test]
fn pidgin_no_be_dis_or_dat_one_refuses_the_held_item() {
    for said in ["no be dis one", "no be dat one", "no be that one"] {
        for (held, _) in HELD {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
        }
    }
    let got = autos(&[("Let us sing hymn 45, choir,", 0), ("no be dat one, na 46", 2)]);
    assert_eq!(got, ["hymn 46"]);
}

#[test]
fn no_then_the_right_reference_in_one_fragment_queues_only_the_right_one() {
    for said in [
        "John 3:16? No. John 3:17.", "John 3:16? No, John 3:17.", "John 3:16? No! John 3:17",
        "Turn to John 3:16? No. John 3:17.",
    ] {
        assert_eq!(said_autos(said), ["John 3:17"], "{said}");
    }
}


#[test]
fn everyday_sermon_lines_with_wait_words_still_queue_every_held_kind() {
    let sermon = [
        "We wait for the blessed hope.",
        "Yet God so loved the world.",
        "And yet he loved us.",
        "Though he slay me, yet will I trust him.",
        "Love is patient, love is kind.",
        "Be patient in affliction.",
        "Three days later he rose again.",
        "Years later Joseph saw his brothers.",
        "In a moment, in the twinkling of an eye.",
        "At that moment the veil was torn.",
        "Hold your neighbour's hand.",
        "They waited in the upper room.",
        "Jesus told them to wait in Jerusalem.",
        "Stop the world, I said.",
        "The bus did not stop for him.",
        "Patience is a fruit of the Spirit.",
        "He paused and looked up to heaven.",
        "Hang your burdens at the cross.",
        "I will come back again, Jesus said.",
        "Bear with one another in love.",
        "Let me tell you a story.",
        "Give thanks to the Lord.",
        "One second of doubt cost Peter.",
        "Hold me close, Lord.",
        "We are waiting on God.",
        "Some time later the prophet came.",
        "The Lord is not slack concerning his promise.",
        "He gave his only begotten son.",
    ];
    for (held, item) in HELD {
        for said in sermon {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert_eq!(seen.autos, [item], "{held} / {said}: {seen:?}");
        }
    }
    for said in [
        "Give me a minute.", "Hold on.", "Wait.", "Not yet.", "Later.", "Stop.",
        "Let me first say thank you.",
    ] {
        for (held, _) in HELD {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
        }
    }
}

#[test]
fn sermon_lines_that_use_a_wait_word_in_talk_still_queue() {
    for said in [
        "Just a moment in His presence changes everything.",
        "You must wait for your season.",
        "He said wait, and they waited.",
        "Let your light shine first in your home.",
        "for a moment, imagine the shepherds",
    ] {
        for (held, item) in HELD {
            assert_eq!(autos(&[(held, 0), (said, 2), ("tick", 13)]), [item], "{held} / {said}");
        }
    }
}

#[test]
fn short_pidgin_and_dangling_put_offs_hold() {
    let said_all = [
        "Make we pray first.", "Wait ẹ́ for the choir", "Bear with", "make first", "We must wait.",
        "We must wait for the pastor.",
    ];
    for said in said_all {
        for (held, _) in HELD {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
        }
    }
}

#[test]
fn a_replacement_with_its_own_sing_cue_is_cued() {
    let held_all = [HELD[2].0, "Let us sing hymn 45,", HELD[0].0];
    for held in held_all {
        let seen = play(&[(held, 0), ("Let's sing way maker instead.", 2), ("tick", 13)]);
        assert_eq!(seen.autos, ["title way maker"], "{held}: {seen:?}");
    }
    let seen = play(&[("Let us sing Amazing Grace,", 0), ("way maker instead.", 2), ("tick", 13)]);
    assert!(seen.autos.is_empty(), "{seen:?}");
}

// Round 59: review 51

#[test]
fn a_cued_title_keeps_every_word_after_the_call() {
    let titles = [
        ("Let's sing Let Us Break Bread Together.", "Let Us Break Bread Together"),
        ("We will sing Make Me a Channel of Your Peace.", "Make Me a Channel of Your Peace"),
        ("Let us sing Let It Rise.", "Let It Rise"),
        ("Let's sing Make Way.", "Make Way"),
        ("Let us sing Let Us Love.", "Let Us Love"),
        ("Let us sing Let All Mortal Flesh Keep Silence.", "Let All Mortal Flesh Keep Silence"),
        ("Let's sing Let It Be.", "Let It Be"),
    ];
    for (said, title) in titles {
        assert_eq!(autos(&[(said, 0)]), [format!("title {title}")], "{said}");
    }
}

#[test]
fn a_repeated_stop_holds_and_a_stop_before_the_sermon_does_not() {
    for said in ["Stop. Stop.", "Stop! Stop!", "Stop. Stop. Stop."] {
        for (held, _) in HELD {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
        }
    }
    let seen = play(&[(HELD[0].0, 0), ("Stop! God so loved the world", 2), ("tick", 13)]);
    assert!(!seen.autos.is_empty(), "{seen:?}");
}

#[test]
fn more_put_offs_hold_every_kind() {
    let said_all =
        ["Not so fast.", "Be patient with me, church.", "Make una hold am.", "Ehen, chill small."];
    for said in said_all {
        for (held, _) in HELD {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
        }
    }
}

#[test]
fn nine_sermon_lines_with_a_wait_word_queue_every_kind() {
    let said_all = [
        "Love is patient.", "Don't wait until it's too late.", "God is not finished with you yet.",
        "Come back home, the father is waiting.", "Let God be first in your life.",
        "We have 5 minutes left, so sing with joy.", "Freely you have received, freely give.",
        "Moses said, wait here.", "Moment by moment I'm kept in his love.",
    ];
    for said in said_all {
        for (held, _) in HELD {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert_eq!(seen.autos.len(), 1, "{held} / {said}: {seen:?}");
        }
    }
}

#[test]
fn the_put_offs_the_tightened_rules_keep() {
    let said_all = [
        "Not yet.", "Not just yet.", "Let's not do that yet.", "Please be patient.", "Patience.",
        "Let me give", "Give", "Come back later.", "Come back to that.", "Come back",
        "Let me first welcome our visitors.", "Chill.", "Make we chill.",
    ];
    for said in said_all {
        for (held, _) in HELD {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
        }
    }
}

#[test]
fn a_lowercase_sermon_line_ending_in_instead_keeps_the_held_item() {
    let said_all = [
        "overcome evil with good instead.", "love your enemies instead.",
        "he died in our place instead.",
    ];
    for said in said_all {
        for (held, _) in HELD {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert_eq!(seen.autos.len(), 1, "{held} / {said}: {seen:?}");
        }
    }
    for said in ["hosanna instead.", "way maker instead."] {
        let seen = play(&[(HELD[0].0, 0), (said, 2), ("tick", 13)]);
        assert!(seen.autos.is_empty(), "{said}: {seen:?}");
    }
}

#[test]
fn a_held_hymn_then_a_held_verse_both_queue() {
    let seen = play(&[("Hymn 72,", 0), ("Turn to John 3:16,", 2), ("tick", 17)]);
    assert!(seen.autos.contains(&"hymn 72".to_owned()), "{seen:?}");
    assert!(seen.autos.contains(&"John 3:16".to_owned()), "{seen:?}");
}

#[test]
fn a_sung_name_instead_is_cued_and_a_sentence_after_instead_is_not() {
    let seen = play(&[("Let us sing Amazing Grace,", 0), ("make we sing hosanna instead.", 2)]);
    assert_eq!(seen.autos, ["title hosanna"], "{seen:?}");
    for (held, item) in [
        ("Turn to John 3:16, church,", "John 3:16"),
        ("Let us sing hymn 45,", "hymn 45"),
        ("Let us sing Amazing Grace,", "title Amazing Grace"),
    ] {
        let seen = play(&[(held, 0), ("Instead, God made a way.", 2), ("tick", 13)]);
        assert_eq!(seen.autos, [item], "{held}: {seen:?}");
        assert!(!seen.cards.iter().any(|card| card.contains("God made")), "{seen:?}");
        assert!(autos(&[(held, 0), ("Let first", 2), ("tick", 13)]).is_empty(), "{held}");
    }
}

#[test]
fn a_booth_yet_a_bare_dont_wait_and_the_pastors_word_hold_every_kind() {
    for said in [
        "Don't put it up yet.", "Don't show it yet.", "Media, don't show it yet.",
        "We are not there yet.", "Don't start yet.", "Band, don't play it yet.", "Don't wait.",
        "Don't, wait.", "No, don't, wait.", "The pastor said wait.", "Pastor says hold on.",
        "Media, the pastor said hold on.", "Usher, the pastor says wait.",
    ] {
        for (held, _) in HELD {
            assert!(autos(&[(held, 0), (said, 2), ("tick", 13)]).is_empty(), "{held} / {said}");
        }
    }
    for said in ["God is not finished with you yet.", "Don't wait until it's too late."] {
        let got = autos(&[("Turn to John 3:16, church,", 0), (said, 2), ("tick", 13)]);
        assert_eq!(got, ["John 3:16"], "{said}");
    }
}

// Round 60: review 52

const PUT_OFF_TAILS: [&str; 8] = [
    "wait.", "hold on.", "stop.", "one moment.", "just a second.", "wait, wait.",
    "hold on, hold on.", "abeg wait.",
];

#[test]
fn a_put_off_in_the_same_fragment_gives_what_the_split_form_gives() {
    for (call, held) in [
        ("Turn to John 3:16", HELD[0].0),
        ("Let us sing hymn 45", HELD[1].0),
        ("Let us sing Amazing Grace", HELD[2].0),
    ] {
        let split_held = format!("{call},");
        for tail in PUT_OFF_TAILS {
            let joined = play(&[(&format!("{call}, {tail}"), 0), ("tick", 13)]);
            let split = play(&[(&split_held, 0), (tail, 2), ("tick", 13)]);
            assert!(split.autos.is_empty(), "{held} / {tail}: {split:?}");
            assert_eq!(joined.autos, split.autos, "{call}, {tail}: {joined:?}");
        }
        let stop = play(&[(&format!("{call}. Wait."), 0), ("tick", 13)]);
        assert!(stop.autos.is_empty(), "{call}. Wait.: {stop:?}");
    }
}

#[test]
fn plain_talk_after_an_item_in_the_same_fragment_still_queues() {
    let said_all = [
        "Turn to John 3:16, for God so loved the world.",
        "Let us sing hymn 45, all four verses.",
        "Let us sing Amazing Grace, church, stand up.",
    ];
    for said in said_all {
        assert_eq!(autos(&[(said, 0)]).len(), 1, "{said}");
    }
}

#[test]
fn a_fix_after_a_wait_in_one_fragment_still_wins() {
    assert_eq!(autos(&[("Let us sing hymn 45, no, wait, 46", 0)]), ["hymn 46"]);
    assert_eq!(autos(&[("Turn to John 3:16, wait, 3:17", 0)]), ["John 3:17"]);
}

#[test]
fn more_put_offs_hold_every_kind_and_their_sermon_neighbours_queue() {
    let put_offs = [
        "Wait for it.", "Forget that.", "Leave it.", "Take it off.", "Easy, easy.", "Slow down.",
        "Don't put it up.", "Ẹ dákun, ẹ dúró.",
    ];
    for said in put_offs {
        for (held, _) in HELD {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert!(seen.autos.is_empty(), "{held} / {said}: {seen:?}");
        }
    }
    for said in ["Leave it all at the cross.", "Take it to the Lord in prayer."] {
        for (held, _) in HELD {
            let seen = play(&[(held, 0), (said, 2), ("tick", 13)]);
            assert_eq!(seen.autos.len(), 1, "{held} / {said}: {seen:?}");
        }
    }
}

#[test]
fn a_long_or_curly_put_off_in_the_same_fragment_holds_as_the_split_form_does() {
    for (item, tail) in [
        ("John 3:16,", "hold on, let me find it first."),
        ("John 3:16,", "wait, the pastor is not ready."),
        ("Turn to John 3:16,", "wait, the choir is still singing."),
        ("John 3:16,", "wait, don't, I'm not ready."),
        ("John 3:16", "wait, don’t."),
        ("John 3:16", "hold on, it’s early."),
    ] {
        let joined = autos(&[(&format!("{item} {tail}"), 0), ("tick", 13)]);
        assert!(joined.is_empty(), "{item} {tail}: {joined:?}");
    }
}

#[test]
fn a_long_sermon_line_with_a_wait_word_in_it_holds_the_item_and_one_without_queues() {
    for line in [
        "Turn to Psalm 46:10, be still and know that I am God.",
        "Read Romans 8:25. We wait for it with patience.",
    ] {
        let got = autos(&[(line, 0), ("tick", 13)]);
        assert_eq!(got.len(), 1, "{line}: {got:?}");
    }
    for line in [
        "Turn to Isaiah 40:31, they that wait upon the Lord shall renew their strength.",
        "Read Psalm 27:14. Wait on the Lord, be of good courage.",
        "Let us sing hymn 45, hold on to Jesus.",
        "Let us sing Amazing Grace, wait on the Lord.",
    ] {
        let seen = play(&[(line, 0), ("tick", 13)]);
        assert!(seen.autos.is_empty() && seen.cards.len() == 1, "{line}: {seen:?}");
    }
}

// Structural round: the newest item wins, and one reader decides what a put-off means

/// Plays the sentence in one fragment, then split after `head`, each followed by a tick.
fn joined_and_split(head: &str, tail: &str) -> (Seen, Seen) {
    let joined = play(&[(&format!("{head} {tail}"), 0), ("tick", 13)]);
    let split = play(&[(head, 0), (tail, 2), ("tick", 15)]);
    (joined, split)
}

#[test]
fn a_put_off_word_that_is_itself_scripture_holds_joined_and_split() {
    for (head, tail) in [
        ("Turn to Hosea 12:6,", "wait on thy God continually."),
        ("Turn to Isaiah 40:31,", "Wait on your God, church."),
        ("Turn to John 3:16,", "Later Jesus said it is finished."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        assert!(joined.autos.is_empty(), "{head} {tail}: {joined:?}");
        assert!(split.autos.is_empty(), "{head} / {tail}: {split:?}");
    }
}

#[test]
fn an_unsure_clause_after_a_put_off_word_is_a_card_joined_and_split() {
    // Sermon lines that no narrow phrase vouches for: a card costs a key press, and a wrong
    // queue costs the room.
    for (head, tail) in [
        ("Psalm 30:5,", "Hold on, weeping may endure for a night."),
        ("Romans 8:28,", "Hold on, church, God is working it out."),
        ("Psalm 23:1,", "Hold on, my brother, my sister, the Lord is your shepherd."),
        ("Let us read Romans 12:2,", "Stop, look at your life."),
        ("Turn to James 1:12,", "Hold on, church, the crown is coming."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        for (form, got) in [("joined", &joined), ("split", &split)] {
            assert!(got.autos.is_empty() && got.cards.len() == 1, "{form} {head} {tail}: {got:?}");
        }
    }
}

#[test]
fn booth_talk_with_a_name_or_an_address_in_it_is_never_queued_joined_and_split() {
    for (head, tail) in [
        ("Turn to John 3:16,", "wait, Lord have mercy, that's not it."),
        ("Hymn 72,", "Wait, Lord, not this one."),
        ("Hymn 72,", "hold on, church, the organist is still coming."),
        ("Hymn 72,", "wait, praise the Lord, the hymnbooks are not here."),
        ("Turn to John 3:16,", "Hold on, the deacon may have the other Bible."),
        ("Turn to John 3:16,", "hang on, brothers, the elders are still praying."),
        ("Turn to John 3:16,", "wait, church, he is not done praying."),
        ("Turn to John 3:16,", "hold on, church, my glasses are in the car."),
        ("Turn to John 3:16,", "wait, saints, the ushers are still coming in."),
        ("Turn to John 3:16,", "Stop, think, is that John or Romans?"),
        ("Let's sing Blessed Assurance,", "hold on, church, the band is changing the key."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        assert!(joined.autos.is_empty(), "joined {head} {tail}: {joined:?}");
        assert!(split.autos.is_empty(), "split {head} / {tail}: {split:?}");
    }
}

#[test]
fn an_open_put_off_gives_a_card_and_never_a_queue_joined_and_split() {
    for (head, tail, card) in [
        ("Turn to John 3:16,", "hold on, let me find it", "John 3:16"),
        ("Hymn 45,", "wait a minute", "hymn 45"),
        ("Let us sing Way Maker,", "hold on, let me check", "title Way Maker"),
        ("Hymn 72,", "hold on.", "hymn 72"),
        ("Let us sing hymn 45,", "hold on, the pianist is coming.", "hymn 45"),
        ("Let us sing hymn 45,", "later in the week we have choir practice.", "hymn 45"),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        for (form, got) in [("joined", &joined), ("split", &split)] {
            assert!(got.autos.is_empty(), "{form} {head} {tail}: {got:?}");
            assert_eq!(got.cards, [card], "{form} {head} {tail}: {got:?}");
        }
    }
}

#[test]
fn the_newest_item_wins_over_a_held_one_of_the_same_kind() {
    let got = said("Turn to John 3:16, church, || Romans 8:28.");
    assert_eq!(got.autos, ["Romans 8:28"], "{got:?}");
    assert_eq!(got.cards, ["John 3:16"], "{got:?}");
    let got = said("Let us sing hymn 300 || hymn 45.");
    assert_eq!(got.autos, ["hymn 45"], "{got:?}");
    assert_eq!(got.cards, ["hymn 300"], "{got:?}");
    let got = autos(&[("Hymn 72,", 0), ("hold on, hymn 73.", 2), ("tick", 15)]);
    assert_eq!(got, ["hymn 73"]);
    let got = autos(&[("Hymn 45,", 0), ("no, not 45, 46.", 2), ("tick", 15)]);
    assert_eq!(got, ["hymn 46"]);
    // A connector says both are wanted.
    let got = autos(&[("Hymn 4", 0), ("and let us sing Amazing Grace.", 2), ("tick", 15)]);
    assert_eq!(got.len(), 2, "{got:?}");
}

#[test]
fn a_closed_hymn_sentence_then_a_put_off_sentence_in_one_fragment_gives_a_card() {
    let line = "Let us sing hymn 45. Later in the week we have choir practice.";
    let got = play(&[(line, 0), ("tick", 13)]);
    assert!(got.autos.is_empty() && got.cards == ["hymn 45"], "{got:?}");
}

#[test]
fn booth_talk_after_a_put_off_word_holds_even_when_it_names_jesus_or_the_church() {
    for (head, tail) in [
        ("Turn to John 3:16,", "wait, Jesus, the slide is wrong."),
        ("Turn to John 3:16,", "stop, look, that is the wrong verse."),
        ("Turn to John 3:16,", "hold on, church, the projector is off."),
        ("Turn to John 3:16,", "hold on, brethren, the screen is blank."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        for (form, got) in [("joined", &joined), ("split", &split)] {
            assert!(got.autos.is_empty(), "{form} {head} {tail}: {got:?}");
        }
    }
}

#[test]
fn an_as_well_as_connector_keeps_both_items() {
    let got = autos(&[("Turn to John 3:16,", 0), ("as well as Romans 5:8.", 3), ("tick", 13)]);
    assert_eq!(got, ["John 3:16", "Romans 5:8"]);
    let got = autos(&[("Turn to John 3:16, as well as Romans 5:8.", 0), ("tick", 13)]);
    assert_eq!(got, ["John 3:16", "Romans 5:8"]);
    let got = autos(&[("Hymn 72,", 0), ("as well as hymn 73.", 3), ("tick", 13)]);
    assert_eq!(got, ["hymn 72", "hymn 73"]);
}

#[test]
fn that_is_not_it_refuses_the_held_item_joined_and_split() {
    for (head, tail) in [
        ("Turn to John 3:16,", "that's not it."),
        ("Turn to John 3:16,", "that is not it."),
        ("Hymn 72,", "Lord, not this one."),
        ("Hymn 72,", "church, not that one."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        assert!(joined.autos.is_empty(), "joined {head} {tail}: {joined:?}");
        assert!(split.autos.is_empty(), "split {head} / {tail}: {split:?}");
    }
}

#[test]
fn a_two_word_put_off_at_the_end_holds_the_item_joined_and_split() {
    for (head, tail) in [
        ("Turn to John 3:16, hold on", "not that one."),
        ("Romans 8:28, hold on", "not that one."),
        ("Turn to John 3:16, hang on", "not that one."),
    ] {
        let joined = play(&[(&format!("{head} {tail}"), 0), ("tick", 13)]);
        let split = play(&[(head, 0), (tail, 2), ("tick", 15)]);
        assert!(joined.autos.is_empty() && split.autos.is_empty(), "{head}: {joined:?} {split:?}");
        assert_eq!(joined.cards.len(), 1, "{head}: {joined:?}");
        assert_eq!(split.cards.len(), 1, "{head}: {split:?}");
    }
}

#[test]
fn a_cued_title_after_a_comma_held_hymn_is_the_newest_and_goes_alone() {
    for held in ["Hymn 72,", "Let's sing hymn 72,"] {
        let got = autos(&[(held, 0), ("Let us sing Amazing Grace.", 3), ("tick", 13)]);
        assert_eq!(got, ["title Amazing Grace"], "{held}");
    }
    let got = autos(&[("Hymn 72,", 0), ("and let us sing Amazing Grace.", 3), ("tick", 13)]);
    assert_eq!(got, ["hymn 72", "title Amazing Grace"]);
}

#[test]
fn a_put_off_with_a_comma_or_a_small_object_holds_joined_and_split() {
    for (head, tail) in [
        ("Turn to John 3:16,", "hold on, Jesus, where is my Bible?"),
        ("Turn to John 3:16,", "hold on, Father is still praying."),
        ("Turn to John 3:16,", "hold on, Jesus is coming soon."),
        ("Turn to John 3:16,", "wait for Father Michael to come up."),
        ("Hymn 72,", "wait for Father Michael to come up."),
        ("Turn to Romans 8:28,", "wait for his signal."),
        ("Turn to John 3:16,", "wait for him, he's coming with the microphone."),
        ("Turn to John 3:16,", "wait for him to finish praying."),
        ("Turn to John 3:16,", "wait for it, the projector is slow."),
        ("Hymn 72,", "wait for it, the screen is not ready."),
        ("Hymn 72,", "hold fast, the organist is not here."),
        ("Turn to John 3:16,", "hold fast, let me find my glasses."),
        ("Hymn 72,", "wait patiently, the organist is not here."),
        ("Turn to John 3:16,", "hold on to your Bibles, God bless you, we come back to it after the offering."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        assert!(joined.autos.is_empty(), "joined {head} {tail}: {joined:?}");
        assert!(split.autos.is_empty(), "split {head} / {tail}: {split:?}");
    }
}

#[test]
fn a_wait_word_with_its_object_straight_after_holds_the_item() {
    for (head, tail) in [
        ("Turn to Isaiah 40:31,", "they that wait upon the Lord shall renew their strength."),
        ("Turn to Psalm 27:14,", "wait on the Lord, be of good courage."),
        ("Turn to Hebrews 10:23,", "hold fast to Jesus, he is our high priest."),
        ("Let us sing hymn 45,", "hold on to Jesus."),
        ("Turn to Acts 1:4,", "wait for the Holy Spirit."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        assert!(joined.autos.is_empty(), "joined {head} {tail}: {joined:?}");
        assert!(split.autos.is_empty(), "split {head} / {tail}: {split:?}");
    }
}

#[test]
fn that_is_not_it_with_an_address_refuses_joined_and_split() {
    for (head, tail) in [
        ("Turn to John 3:16,", "that's not it, church."),
        ("Turn to John 3:16,", "that's not it, sorry."),
        ("Turn to John 3:16,", "That is not it, Pastor."),
        ("Hymn 72,", "that's not it o."),
        ("Let us sing Amazing Grace,", "that's not it, brethren."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        assert!(joined.autos.is_empty(), "joined {head} {tail}: {joined:?}");
        assert!(split.autos.is_empty(), "split {head} / {tail}: {split:?}");
    }
    let got = play(&[("Turn to John 3:16, that's not it, church.", 0), ("tick", 13)]);
    assert!(got.autos.is_empty(), "{got:?}");
}

#[test]
fn a_hymn_refused_by_a_pointing_back_phrase_gives_the_number_named_after_it() {
    let got = autos(&[("Hymn 72,", 0), ("not this one, 73.", 3), ("tick", 13)]);
    assert_eq!(got, ["hymn 73"]);
    // The held 45 is already a card, so the number named after it is a card too.
    let got = play(&[("Hymn 45, hold on", 0), ("not that one, 46.", 3), ("tick", 13)]);
    assert!(got.autos.is_empty(), "{got:?}");
    assert!(got.cards.iter().any(|card| card.contains("46")), "{got:?}");
}

// Round 65: a pointing-back phrase takes a number only when it comes straight after the comma

/// Holds `tail` after `head` in both forms: nothing queues, and any card names only `kept`.
fn holds_both_ways(head: &str, tail: &str, kept: &str) {
    let (joined, split) = joined_and_split(head, tail);
    for (form, seen) in [("joined", joined), ("split", split)] {
        assert!(seen.autos.is_empty(), "{form} {head} {tail}: {seen:?}");
        assert!(seen.cards.iter().all(|card| card.contains(kept)), "{form} {head} {tail}: {seen:?}");
    }
}

#[test]
fn not_this_one_names_a_number_only_straight_after_the_comma() {
    for tail in [
        "not this one, the next one.", "not that one, the other one.",
        "not this one, the second one.", "not that one, the one before it.",
        "not this one, first one.", "not this one, the one after.",
        "not this one, the last one.", "not this one, any one.",
        "not this one, the one with 5 stanzas.", "not this one, verse 3.",
        "not this one, verse two.", "not this one, we are on number 3 now.",
        "not that one, page 73.", "not this one, one more time.",
        "not this one, the one we sang last week.", "not this one, 73 people came.",
    ] {
        for head in ["Hymn 72,", "Let us sing Blessed Assurance,"] {
            let (joined, split) = joined_and_split(head, tail);
            for seen in [joined, split] {
                assert!(seen.autos.is_empty(), "{head} {tail}: {seen:?}");
                let numbered = |card: &String| card.starts_with("hymn") && !card.ends_with("72");
                assert!(!seen.cards.iter().any(numbered), "{head} {tail}: {seen:?}");
            }
        }
    }
}

#[test]
fn not_this_one_then_a_plain_number_drops_the_held_hymn_and_names_the_new_one() {
    for tail in [
        "not this one, 73.", "not this one, hymn 73.", "not that one, number 73.",
        "not this one, seventy three please.", "not this one, 73, church.",
    ] {
        let split = autos(&[("Hymn 72,", 0), (tail, 2), ("tick", 15)]);
        assert_eq!(split, ["hymn 73"], "split {tail}");
        let joined = play(&[(&format!("Hymn 72, {tail}"), 0), ("tick", 13)]);
        assert!(!joined.autos.iter().any(|said| said == "hymn 72"), "joined {tail}: {joined:?}");
        assert!(joined.autos.iter().all(|said| said == "hymn 73"), "joined {tail}: {joined:?}");
    }
}

// Round 65: the object of a wait word is God, not a title or a name that starts with a God word

#[test]
fn a_wait_for_a_title_that_starts_with_a_god_word_holds_every_kind() {
    for (head, tail) in [
        ("Turn to John 3:16,", "wait for the Lord Mayor to be seated."),
        ("Turn to John 3:16,", "wait for the Lord Bishop to take his seat."),
        ("Turn to John 3:16,", "wait on the Lord's servant, he is coming to read."),
        ("Turn to John 3:16,", "wait for the father of the house to sit."),
        ("Turn to John 3:16,", "wait for Christ Apostolic Church choir to finish."),
        ("Turn to John 3:16,", "wait for Jesus Generation choir to finish."),
        ("Hymn 72,", "wait for our Lord Bishop to come up."),
        ("Hymn 72,", "wait for the Lord's Supper, then we sing it."),
        ("Hymn 72,", "wait on the Lord's time, church."),
        ("Hymn 72,", "wait for the Lord's time, then we sing."),
        ("Hymn 72,", "wait on God, after offering we sing."),
        ("Let us sing Blessed Assurance,", "wait for the Lord's Supper, then we sing it."),
        ("Hymn 72,", "hold fast the hymn books, let the organist settle."),
        ("Hymn 72,", "hold that fast, let the organist settle."),
        ("Turn to Revelation 3:11,", "hold that fast which thou hast."),
        ("Turn to Hebrews 10:23,", "hold fast to the profession of our faith."),
        ("Hymn 72,", "wait for the Lord's return."),
        ("Turn to John 3:16,", "that is not it at all."),
        ("Hymn 72,", "that is not it at all, church."),
        ("Let us sing Blessed Assurance,", "that's not it at all."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        assert!(joined.autos.is_empty(), "joined {head} {tail}: {joined:?}");
        assert!(split.autos.is_empty(), "split {head} / {tail}: {split:?}");
    }
}

#[test]
fn a_wait_word_holds_whoever_is_waiting_and_whatever_follows_it() {
    for (head, tail) in [
        ("Turn to Luke 15:11,", "the prodigal son did not wait for his father to die."),
        ("Turn to Luke 15:11,", "he couldn't wait for his inheritance."),
        ("Turn to Isaiah 40:31,", "wait upon the Lord and you shall not be weary."),
        ("Turn to Isaiah 40:31,", "Wait upon the Lord."),
        ("Turn to John 3:16,", "wait on the Lord, we shall not be moved."),
        ("Turn to John 3:16,", "please do not wait for me."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        assert!(joined.autos.is_empty(), "joined {head} {tail}: {joined:?}");
        assert!(split.autos.is_empty(), "split {head} / {tail}: {split:?}");
    }
}

#[test]
fn we_did_not_wait_or_the_booth_kit_after_the_object_holds_every_kind() {
    for (head, kept) in [
        ("Turn to John 3:16,", "John 3:16"), ("Hymn 72,", "72"),
        ("Let us sing Blessed Assurance,", "Blessed Assurance"),
    ] {
        for tail in [
            "we did not wait, let me find it.", "we did not wait.",
            "wait for the lord, the projector is slow.", "hold on to God, the screen is off.",
            "wait for jesus christ apostolic choir to finish.",
        ] {
            holds_both_ways(head, tail, kept);
        }
    }
    let courage = "Wait on the Lord, be of good courage.";
    let (joined, split) = joined_and_split("Turn to Psalm 27:14,", courage);
    assert_eq!((joined.autos.len(), split.autos.len()), (0, 0), "{joined:?} {split:?}");
}

#[test]
fn a_later_jesus_said_after_a_comma_head_holds() {
    let (joined, split) = joined_and_split("Turn to John 3:16,", "later Jesus said it is finished.");
    assert!(joined.autos.is_empty(), "{joined:?}");
    assert!(split.autos.is_empty(), "{split:?}");
}

#[test]
fn a_trailing_and_holds_a_verse_and_the_release_queues_it_but_holds_no_hymn() {
    assert_eq!(autos(&[("Turn to John 3:16,", 0), ("and", 2), ("tick", 14)]), ["John 3:16"]);
    assert!(autos(&[("Hymn 72,", 0), ("and", 2), ("tick", 14)]).iter().all(|said| said == "hymn 72"));
}

// Round 67

#[test]
fn an_open_and_number_takes_its_rest_up_to_the_late_limit_and_is_never_a_bare_400() {
    for secs in [5, 9, 11, 15, 19] {
        let open = "Let us sing hymn four hundred and";
        let got = autos(&[(open, 0), ("fifty.", secs), ("tick", 40)]);
        assert_eq!(got, ["hymn 450"], "fifty at {secs} s");
    }
    for secs in [21, 30] {
        let open = "Let us sing hymn four hundred and";
        let seen = play(&[(open, 0), ("fifty.", secs), ("tick", 40)]);
        assert_eq!(seen, Seen::default(), "fifty at {secs} s: {seen:?}");
    }
}

#[test]
fn an_open_and_number_the_next_fragment_does_not_finish_shows_nothing() {
    let open = "Let us sing hymn four hundred and";
    for next in ["please stand", "please stand.", "let us all rise", "church, stand with me."] {
        let seen = play(&[(open, 0), (next, 3), ("tick", 40)]);
        assert_eq!(seen, Seen::default(), "{next}: {seen:?}");
    }
    for next in ["hymn 72.", "Hymn 72, please."] {
        assert_eq!(autos(&[(open, 0), (next, 3), ("tick", 40)]), ["hymn 72"], "{next}");
    }
    let seen = play(&[("Hymn 300", 0), ("and", 2), ("please stand", 4), ("tick", 40)]);
    assert_eq!(seen, Seen { autos: vec![], cards: vec!["hymn 300".into()] });
    let got = autos(&[("Hymn 300", 0), ("and", 2), ("twenty.", 4), ("tick", 40)]);
    assert_eq!(got, ["hymn 320"]);
}

#[test]
fn a_wait_before_a_name_the_room_would_hear_as_a_booth_remark_holds_every_kind() {
    for (head, kept) in [("Hymn 72,", "hymn 72"), ("Turn to John 3:16,", "John 3:16")] {
        for tail in [
            "wait for Christ the King choir to finish.", "wait for christ embassy choir to finish.",
            "wait on the Lord, the mic is off.", "hold on to the Lord, the keyboard is off.",
            "wait for Jesus, the band is late.", "wait for jesus house choir to sing first.",
            "wait for the lord, the projector is slow.", "hold on to God, the screen is off.",
            "wait for jesus christ apostolic choir to finish.",
            "wait for the Lord my brother is coming.", "wait for Jesus our pastor to read it.",
            "wait for the Lord until the slide comes up.",
        ] {
            holds_both_ways(head, tail, kept);
        }
    }
    holds_both_ways("Let us sing Blessed Assurance,", "wait for Jesus, the band is late.", "title");
}

#[test]
fn a_wait_word_after_an_item_keeps_it_a_card_even_when_it_is_scripture_or_prayer() {
    for tail in [
        "Wait on the Lord, be of good courage.", "Wait upon the Lord.",
        "they that wait upon the Lord shall renew their strength.", "Wait on the LORD.",
        "hold on to Jesus.", "wait patiently for the Lord.", "hang on to the Lord, church.",
        "Wait upon the Lord my God.", "Wait on the Lord Jesus.", "Wait on the Lord Almighty.",
        "wait on the Lord today, we read it next week.", "wait for the Lord in the second service.",
        "hold on to the Lord, brethren, the mic is off.",
        "wait for Christ is the Answer choir to come up.",
    ] {
        holds_both_ways("Hymn 72,", tail, "hymn 72");
        holds_both_ways("Turn to John 3:16,", tail, "John 3:16");
    }
}

#[test]
fn not_this_one_then_a_lone_one_is_the_one_and_no_hymn() {
    for tail in ["not this one, 1.", "not this one, number 1.", "not that one, number 1 please."] {
        let (joined, split) = joined_and_split("Hymn 72,", tail);
        for (form, seen) in [("joined", joined), ("split", split)] {
            assert!(!seen.autos.iter().any(|said| said == "hymn 1"), "{form} {tail}: {seen:?}");
        }
    }
    let card = play(&[("Hymn 72,", 0), ("not that one, number 1 please.", 2), ("tick", 15)]);
    assert!(card.autos.is_empty(), "{card:?}");
    for (tail, want) in [
        ("not this one, hymn 7.", "hymn 7"), ("not this one, number 7.", "hymn 7"),
        ("not this one, number seven.", "hymn 7"), ("not this one, hymn seven please.", "hymn 7"),
        ("not this one, 73.", "hymn 73"), ("not this one, seventy three.", "hymn 73"),
    ] {
        assert_eq!(autos(&[("Hymn 72,", 0), (tail, 2), ("tick", 15)]), [want], "{tail}");
    }
}

#[test]
fn not_this_one_then_a_bare_single_digit_is_a_card_and_never_a_queue() {
    for tail in [
        "not this one, 7.", "not this one, 2, church.", "not this one, seven.", "not this one, 7",
        "not that one, number 1.", "not this one, number one.", "not this one, number 1 please.",
    ] {
        let (joined, split) = joined_and_split("Hymn 72,", tail);
        for (form, seen) in [("joined", joined), ("split", split)] {
            let numbered = |said: &String| said != "hymn 72" && !said.is_empty();
            assert!(!seen.autos.iter().any(numbered), "{form} {tail}: {seen:?}");
            assert!(!seen.autos.iter().any(|said| said == "hymn 72"), "{form} {tail}: {seen:?}");
        }
    }
    for tail in ["not this one, 7.", "not this one, 7", "not this one, 2, church."] {
        let split = play(&[("Hymn 72,", 0), (tail, 2), ("tick", 15)]);
        let want = if tail.contains('7') { "hymn 7" } else { "hymn 2" };
        assert!(split.cards.iter().any(|said| said == want), "{tail}: {split:?}");
    }
}

#[test]
fn a_verse_said_again_after_a_put_off_queues_in_one_fragment_or_several() {
    for (steps, verse) in [
        ([("Turn to John 3:16,", 0), ("not yet.", 2), ("Now turn to John 3:16.", 4)], "John 3:16"),
        ([("Turn to John 3:16,", 0), ("not yet,", 2), ("okay now, John 3:16.", 4)], "John 3:16"),
        ([("Turn to Romans 8:28,", 0), ("not now,", 2), ("okay, Romans 8:28.", 4)], "Romans 8:28"),
    ] {
        let seen = play(&steps);
        assert_eq!(seen.autos, [verse], "{steps:?}: {seen:?}");
    }
    // The put-off drops the chapter too, so a bare verse number after it never queues.
    let next = play(&[("Turn to John 3:16,", 0), ("not yet.", 2), ("verse 17.", 4), ("tick", 20)]);
    assert!(next.autos.is_empty(), "{next:?}");
    let joined = play(&[("Turn to John 3:16, not yet, now turn to John 3:16.", 0), ("tick", 13)]);
    assert_eq!(joined.autos, ["John 3:16"], "{joined:?}");
}

#[test]
fn a_verse_said_twice_with_no_put_off_between_is_still_one_queue() {
    for steps in [
        [("John 3:16.", 0), ("John 3:16.", 1)],
        [("Turn to John 3:16.", 0), ("Turn to John 3:16.", 1)],
    ] {
        assert_eq!(autos(&steps), ["John 3:16"], "{steps:?}");
    }
}

#[test]
fn a_time_or_place_phrase_after_an_item_keeps_it_a_card_joined_and_split() {
    for (head, tail, card) in [
        ("Hymn 72,", "in the second service.", "hymn 72"),
        ("Hymn 72,", "this evening.", "hymn 72"),
        ("Hymn 72,", "for the youth programme tonight.", "hymn 72"),
        ("Turn to John 3:16,", "tonight at the vigil.", "John 3:16"),
        ("Romans 8:28,", "tonight.", "Romans 8:28"),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        for (form, seen) in [("joined", joined), ("split", split)] {
            assert!(seen.autos.is_empty(), "{form} {head} {tail}: {seen:?}");
            assert!(seen.cards.iter().any(|said| said == card), "{form} {head} {tail}: {seen:?}");
        }
    }
    let one = play(&[("Turn to John 3:16, tonight.", 0), ("tick", 13)]);
    assert!(one.autos.is_empty() && !one.cards.is_empty(), "{one:?}");
}

#[test]
fn present_time_address_words_and_translations_do_not_make_an_item_a_card() {
    for tail in ["today.", "right now.", "in the King James."] {
        let seen = play(&[("Hymn 72,", 0), (tail, 2), ("tick", 15)]);
        assert_eq!(seen.autos, ["hymn 72"], "{tail}: {seen:?}");
    }
    let seen = play(&[("Turn to John 3:16,", 0), ("please.", 2), ("tick", 15)]);
    assert_eq!(seen.autos, ["John 3:16"], "{seen:?}");
    // Where the verse is shown or found is no time or place for it.
    for tail in ["on the screen.", "in the New Testament."] {
        let seen = play(&[("Turn to John 3:16,", 0), (tail, 2), ("tick", 15)]);
        assert_eq!(seen.autos, ["John 3:16"], "{tail}: {seen:?}");
    }
}

#[test]
fn an_announced_clock_time_before_a_statement_call_makes_it_a_card() {
    for line in [
        "Prayer meeting is at 6, and we will read Psalm 91:1.",
        "Choir practice is at 5 pm, and we will learn hymn 210.",
        "Youth service starts at 4 pm, and we'll sing hymn 300.",
        "Choir practice, we will learn hymn 210.",
        "On Saturday at 5 pm we will learn hymn 210.",
    ] {
        let seen = play(&[(line, 0), ("tick", 13)]);
        assert!(seen.autos.is_empty() && !seen.cards.is_empty(), "{line}: {seen:?}");
    }
    let order = play(&[("Let us sing hymn 210 at 5 pm.", 0), ("tick", 13)]);
    assert_eq!(order.autos, ["hymn 210"], "{order:?}");
}

#[test]
fn not_this_one_then_a_lone_digit_in_one_fragment_is_the_card_and_queues_nothing() {
    let joined = play(&[("Hymn 72, not this one, 7.", 0), ("tick", 13)]);
    assert!(joined.autos.is_empty(), "{joined:?}");
    assert_eq!(joined.cards, ["hymn 7"], "{joined:?}");
}

#[test]
fn a_split_chapter_fix_gives_the_new_chapter_a_card_like_the_joined_line() {
    let joined = play(&[("Turn to Luke 15, I mean Luke 16.", 0), ("tick", 13)]);
    assert!(joined.cards.iter().any(|said| said == "Luke 16:1"), "{joined:?}");
    for second in ["I mean Luke 16.", "sorry, Luke 16."] {
        let split = play(&[("Turn to Luke 15,", 0), (second, 2), ("tick", 15)]);
        assert!(split.autos.is_empty(), "{second}: {split:?}");
        assert!(split.cards.iter().any(|said| said == "Luke 16:1"), "{second}: {split:?}");
    }
}

#[test]
fn a_no_or_never_mind_between_two_calls_of_one_verse_keeps_it_a_card() {
    for middle in ["no,", "never mind,"] {
        let seen = play(&[("Turn to John 3:16,", 0), (middle, 2), ("John 3:16.", 4), ("tick", 20)]);
        assert!(seen.autos.is_empty(), "{middle}: {seen:?}");
        assert!(seen.cards.iter().any(|said| said == "John 3:16"), "{middle}: {seen:?}");
    }
    let again = play(&[("Turn to John 3:16,", 0), ("no,", 2), ("now turn to John 3:16.", 4)]);
    assert_eq!(again.autos, ["John 3:16"], "{again:?}");
}

#[test]
fn a_joined_take_back_only_reads_a_number_after_a_hymn_word() {
    for line in [
        "Psalm 23, not this one, 24.",
        "John 3:16, not this one, 17.",
        "Turn to Romans 8:28, not this one, 38.",
        "Open to page 45, not that one, 46.",
        "We need 2 more ushers, not this one, 3.",
    ] {
        let seen = play(&[(line, 0), ("tick", 13)]);
        let hymn = seen.autos.iter().chain(&seen.cards).any(|said| said.starts_with("hymn"));
        assert!(!hymn, "{line}: {seen:?}");
    }
    let seen = play(&[("Let us sing hymn 72, not this one, 73.", 0), ("tick", 13)]);
    assert_eq!(seen.autos, ["hymn 73"], "{seen:?}");
}

#[test]
fn a_hymnal_after_the_number_is_no_time_or_place_but_a_capitalised_event_is() {
    for tail in ["in the supplement.", "in the songbook."] {
        let seen = play(&[("Hymn 72,", 0), (tail, 2), ("tick", 15)]);
        assert_eq!(seen.autos, ["hymn 72"], "{tail}: {seen:?}");
    }
    // Capitals can't tell a title shaped like a place from an event, so both are cards.
    let events = ["at the Easter Vigil.", "in the Second Service.", "at our Harvest Thanksgiving."];
    for tail in events.into_iter().chain(["At the Cross."]) {
        let seen = play(&[("Hymn 72,", 0), (tail, 2), ("tick", 15)]);
        assert!(seen.autos.is_empty() && !seen.cards.is_empty(), "{tail}: {seen:?}");
    }
    let one = play(&[("Hymn 1,", 0), ("at the cross.", 2), ("tick", 11)]);
    assert!(!one.autos.is_empty() || !one.cards.is_empty(), "{one:?}");
    for tail in ["during the offering."] {
        let seen = play(&[("Hymn 72,", 0), (tail, 2), ("tick", 15)]);
        assert!(seen.autos.is_empty() && !seen.cards.is_empty(), "{tail}: {seen:?}");
    }
}

#[test]
fn a_book_number_a_feast_day_or_a_word_for_now_leaves_an_announced_call_queued() {
    for line in [
        "Last week we looked at 2 Corinthians, and today we will read 2 Corinthians 5:17.",
        "Let me look at one more scripture, we will read Romans 8:28.",
        "On this Good Friday, we will read Isaiah 53:5.",
        "Today is Good Friday, and we are going to read Isaiah 53:5.",
        "On Ash Wednesday we are going to read Joel 2:12.",
    ] {
        let seen = play(&[(line, 0)]);
        assert_eq!(seen.autos.len(), 1, "{line}: {seen:?}");
    }
}

#[test]
fn a_time_before_we_will_makes_any_verb_a_card() {
    for line in [
        "Tonight at 7, we will study Daniel 3:17.",
        "Youth programme tonight at 7, we'll study Daniel 3:17.",
    ] {
        let seen = play(&[(line, 0), ("tick", 13)]);
        assert!(seen.autos.is_empty() && !seen.cards.is_empty(), "{line}: {seen:?}");
    }
}

#[test]
fn learning_a_hymn_is_a_call_unless_practice_or_a_time_is_in_the_sentence() {
    for line in ["Let us learn hymn 210.", "This morning we will learn hymn 210 together."] {
        let seen = play(&[(line, 0), ("tick", 13)]);
        assert_eq!(seen.autos, ["hymn 210"], "{line}: {seen:?}");
    }
    for line in [
        "Choir practice, we will learn hymn 210.",
        "Choir practice is at 5 pm, and we will learn hymn 210.",
    ] {
        let seen = play(&[(line, 0), ("tick", 13)]);
        assert!(seen.autos.is_empty() && !seen.cards.is_empty(), "{line}: {seen:?}");
    }
}

#[test]
fn a_put_off_that_says_our_or_a_clock_time_holds_but_our_bibles_still_queues() {
    for (head, tail, card) in [
        ("Hymn 72,", "at our crusade.", "hymn 72"),
        ("Hymn 72,", "in our next service.", "hymn 72"),
        ("Turn to John 3:16,", "at our vigil.", "John 3:16"),
        ("Hymn 72,", "at 6 pm.", "hymn 72"),
        ("Turn to John 3:16,", "at 6 pm.", "John 3:16"),
    ] {
        let seen = play(&[(head, 0), (tail, 2), ("tick", 15)]);
        assert!(seen.autos.is_empty(), "{head} {tail}: {seen:?}");
        assert!(seen.cards.iter().any(|said| said == card), "{head} {tail}: {seen:?}");
    }
    for tail in ["in our Bibles.", "in our hymnals."] {
        let seen = play(&[("Hymn 72,", 0), (tail, 2), ("tick", 15)]);
        assert_eq!(seen.autos, ["hymn 72"], "{tail}: {seen:?}");
    }
}

#[test]
fn a_joined_take_back_needs_a_hymn_word_right_before_the_number() {
    for line in [
        "After the hymn, open to page 45, not that one, 46.",
        "Hymns are good. Turn to Psalm 23, not this one, 24.",
        "We sang hymn 72 last week. Psalm 23, not this one, 24.",
        "Hymn 72 was lovely, choir. John 3:16, not this one, 17.",
        "Turn to page number 45, not that one, 46.",
        "Read John 3 verse number 16, not this one, 17.",
        "Psalm number 23, not that one, 24.",
        "Romans chapter number 8, not that one, 9.",
        "Seat number 14, not that one, 15.",
    ] {
        let seen = play(&[(line, 0), ("tick", 13)]);
        let hymn = seen.autos.iter().chain(&seen.cards).any(|said| said.starts_with("hymn"));
        assert!(!hymn, "{line}: {seen:?}");
    }
    for line in [
        "Let us sing hymn 72, not this one, 73.",
        "Let us sing number 72, not this one, 73.",
        "Let us sing hymnal 72, not this one, 73.",
        "Let us sing hymn number 72, not this one, 73.",
    ] {
        let seen = play(&[(line, 0), ("tick", 13)]);
        assert_eq!(seen.autos, ["hymn 73"], "{line}: {seen:?}");
    }
}

#[test]
fn a_present_word_right_after_a_time_names_a_later_event() {
    for line in [
        "Prayer meeting is at 6 today, and we will read Psalm 91:1.",
        "At 4 pm today we will read Daniel 3:17.",
        "Choir practice is at 5 today and we will sing hymn 72.",
        "At 4 pm today, we will sing Way Maker.",
    ] {
        let seen = play(&[(line, 0), ("tick", 13)]);
        assert!(seen.autos.is_empty(), "{line}: {seen:?}");
    }
    let seen = play(&[("On Friday we fasted, and today we will read Psalm 91:1.", 0)]);
    assert_eq!(seen.autos, ["Psalms 91:1"], "{seen:?}");
}

#[test]
fn learning_a_hymn_at_practice_or_a_time_is_a_card_in_either_order() {
    for line in [
        "Let us learn hymn 210 at choir practice.",
        "Let us learn hymn 210 at rehearsal.",
        "Let us learn hymn 210 at 5 pm.",
    ] {
        let seen = play(&[(line, 0), ("tick", 13)]);
        assert!(seen.autos.is_empty() && !seen.cards.is_empty(), "{line}: {seen:?}");
    }
    let seen = play(&[("On Friday we fasted. Let us learn hymn 210.", 0), ("tick", 13)]);
    assert_eq!(seen.autos, ["hymn 210"], "{seen:?}");
}

#[test]
fn a_time_before_a_comma_then_we_will_is_a_card_for_hymns_titles_and_i_will() {
    for (head, tail) in [
        ("Tonight at 7,", "we will sing hymn 72."),
        ("Tonight at 7,", "we will sing Way Maker."),
        ("Tonight at 7,", "we're going to read Daniel 3:17."),
        ("Tonight at 7,", "I will teach from Daniel 3:17."),
        ("Tonight at 7,", "I'll teach from Daniel 3:17."),
    ] {
        let (joined, split) = joined_and_split(head, tail);
        for seen in [joined, split] {
            assert!(seen.autos.is_empty(), "{head} {tail}: {seen:?}");
        }
    }
}

#[test]
fn a_clock_with_a_day_part_or_service_word_puts_off_a_held_item() {
    for (head, tail) in [
        ("Hymn 72,", "at 6 pm tonight."),
        ("Hymn 72,", "at 6 pm this evening."),
        ("Hymn 72,", "at 6 o'clock tonight."),
        ("Hymn 72,", "at half past six."),
        ("Let us read Romans 8:28,", "at the 6 pm service."),
        ("Let us read Romans 8:28,", "at 6 pm on Wednesday."),
        ("Let us read Romans 8:28,", "at our Bible study."),
        ("Hymn 72,", "at the Bible study."),
    ] {
        let seen = play(&[(head, 0), (tail, 2), ("tick", 15)]);
        assert!(seen.autos.is_empty() && !seen.cards.is_empty(), "{head} {tail}: {seen:?}");
    }
    let seen = play(&[("Let us read Romans 8:28,", 0), ("in your Bible.", 2), ("tick", 15)]);
    assert_eq!(seen.autos, ["Romans 8:28"], "{seen:?}");
}

#[test]
fn our_is_a_place_only_for_an_event_so_our_hearts_and_knees_queue() {
    for (head, tail, auto) in [
        ("Psalm 119:11,", "in our hearts.", "Psalms 119:11"),
        ("Romans 12:1,", "in our lives.", "Romans 12:1"),
        ("Psalm 23:1,", "on our knees.", "Psalms 23:1"),
        ("Let us sing hymn 72,", "on our feet.", "hymn 72"),
    ] {
        let seen = play(&[(head, 0), (tail, 2), ("tick", 15)]);
        assert_eq!(seen.autos, [auto], "{head} {tail}: {seen:?}");
    }
}
