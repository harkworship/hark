//! A refusal or a deferral reads the same whether the transcriber says it in the fragment that
//! holds an item or in the next one that releases it.

use std::time::{Duration, Instant};

use hark_detection::{DetectionMerger, DirectDetector, SongQuery, SongSpotter};

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Auto,
    Card,
    Nothing,
}

/// What the fragments, said 2 s apart, put on the island: an auto-queue, only cards, or nothing.
fn outcome(fragments: &str) -> Outcome {
    outcome_after(fragments, 2)
}

/// [`outcome`] with `gap` seconds between the fragments.
fn outcome_after(fragments: &str, gap: u64) -> Outcome {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    let mut merger = DetectionMerger::new();
    merger.set_cooldown_ms(0);
    let mut songs = SongSpotter::new();
    let (mut auto, mut any) = (false, false);
    for (at, text) in fragments.split(" || ").enumerate() {
        let now = t0 + Duration::from_secs(gap * at as u64);
        for merged in merger.merge(detector.detect_at(text, now), vec![]) {
            (auto, any) = (auto | merged.auto_queued, true);
        }
        for query in songs.spot_at(text, now) {
            let queued = match query {
                SongQuery::HymnNumber { .. } => true,
                SongQuery::HymnCard { .. } => false,
                SongQuery::Title(title) => title.cued,
                SongQuery::HymnCode { sure, .. } => sure,
            };
            (auto, any) = (auto | queued, true);
        }
    }
    match (auto, any) {
        (true, _) => Outcome::Auto,
        (false, true) => Outcome::Card,
        (false, false) => Outcome::Nothing,
    }
}

fn title_texts(text: &str) -> Vec<String> {
    let found = SongSpotter::new().spot(text);
    found
        .into_iter()
        .filter_map(|query| match query {
            SongQuery::Title(title) => Some(title.text),
            _ => None,
        })
        .collect()
}

fn assert_all(cases: &[&str], want: &Outcome) {
    for case in cases {
        assert_eq!(&outcome(case), want, "{case}");
    }
}

#[test]
fn a_refusal_in_the_fragment_after_a_held_verse_makes_it_a_card() {
    assert_all(
        &[
            "Romans 8:28, || we're not reading it",
            "Romans 8:28, || we are not reading it",
            "Romans 8:28, || I'm not reading it",
            "Romans 8:28, || they're not reading it today",
            "Romans 8:28, || we'll read it later",
        ],
        &Outcome::Card,
    );
    assert_all(&["Romans 8:28, || let us pray", "Romans 8:28, || and we read it"], &Outcome::Auto);
}

#[test]
fn a_refusal_or_deferral_after_a_hymn_number_makes_it_a_card() {
    assert_all(
        &[
            "Hymn 300 || we won't sing it",
            "Hymn 300 || we no go sing am",
            "Hymn 300 || and 20, no, not today",
            "Hymn 300 || and 20 next week",
            "Hymn 300 || and 20 people came last week",
            "Hymn 300 || and 20 we sang last week",
        ],
        &Outcome::Card,
    );
    assert_eq!(outcome("Hymn 300 || and 20"), Outcome::Auto);
}

#[test]
fn a_title_refused_in_the_next_fragment_is_not_cued() {
    assert_all(
        &[
            "Let's sing Amazing Grace || we won't sing it today",
            "Let's sing Amazing Grace || we no go sing am",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_not_after_a_contraction_negates_like_the_full_form() {
    assert_all(
        &[
            "John 3:16, we're not reading it today",
            "John 3:16 we're not reading today",
            "John 3:16, I'm not reading it today",
            "John 3:16, they're not reading it",
            "John 3:16 we're not going to read today",
            "Hymn 72, we're not singing it today",
            "Hymn 72, which we're not singing today",
            "Hymn 72 - we\u{2019}re not singing it",
        ],
        &Outcome::Card,
    );
    assert_eq!(outcome("Let's turn to John 3:16"), Outcome::Auto);
}

#[test]
fn a_deferral_before_or_after_an_item_makes_it_a_card() {
    assert_all(
        &[
            "John 3:16, later",
            "John 3:16, next Sunday",
            "John 3:16, not now",
            "John 3:16, not today",
            "Next Sunday, John 3:16",
            "Later, we'll read John 3:16",
            "Next Sunday, we'll read John 3:16",
            "Next Sunday, turn to John 3:16",
            "Not now, read John 3:16 at home",
            "Not now, but we'll come back to Acts 2:38",
            "We'll come to John 3:16 at the evening service",
            "Later || we'll read John 3:16",
            "Hymn 72, next Sunday",
            "We'll read John 3:16 tomorrow",
            "We will read John 3:16 on Wednesday",
            "We will read John 3:16 in two weeks",
            "Hymn 72, || in 2 weeks",
        ],
        &Outcome::Card,
    );
    // A time phrase in a quote is no deferral.
    assert_all(
        &[
            "In those days Caesar Augustus, Luke 2:1",
            "Destroy this temple and in three days I will raise it up, John 2:19",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_plain_order_after_negated_talk_still_queues() {
    assert_all(
        &[
            "Never mind, turn to John 3:16",
            "Not yet, turn to John 3:16",
            "No, we'll sing hymn 72",
            "Don't be afraid || turn to Isaiah 41:10",
            "Turn to John 3:16, and || let us pray",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_hymn_that_ends_on_a_comma_waits_like_a_verse() {
    let t0 = Instant::now();
    let mut songs = SongSpotter::new();
    let first = songs.spot_at("Hymn 72,", t0);
    assert!(matches!(first[..], [SongQuery::HymnCard { number: 72, .. }]), "{first:?}");
    let second = songs.spot_at("let us stand", t0 + Duration::from_secs(2));
    assert!(matches!(second[..], [SongQuery::HymnNumber { number: 72, .. }]), "{second:?}");
    assert_all(
        &[
            "Hymn 72, || we're not singing it",
            "Hymn 72, || not today",
            "Hymn 72, || later",
            "Hymn 300, || not today",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_short_word_after_a_held_hymn_releases_it_unless_it_tells_of_another_time() {
    assert_all(
        &[
            "Hymn 72, || please stand",
            "Hymn 72, || amen",
            "We'll sing hymn 245, || everybody stand",
            "Hymn 72, || congregation, || let us rise",
        ],
        &Outcome::Auto,
    );
    assert_all(&["Hymn 72, || we sang it last week"], &Outcome::Card);
}

#[test]
fn talk_about_another_hymn_in_the_next_fragment_leaves_the_first_queued() {
    assert_all(
        &[
            "Let us sing hymn 300 || last week we sang hymn 301",
            "Hymn 300 || we will not sing hymn 301",
        ],
        &Outcome::Auto,
    );
    assert_all(&["Hymn 300 || we sang hymn 300 last week"], &Outcome::Card);
}

#[test]
fn a_fix_to_a_verse_turned_down_is_a_card() {
    assert_all(
        &[
            "We won't read Romans 8:28, || sorry, 8:29",
            "We are not reading John 3:16 || I mean 3:17",
            "Don't turn to John 3:16, || sorry, 3:17",
            "Last week we read John 3:16, || sorry, 3:17",
        ],
        &Outcome::Card,
    );
    assert_all(&["Ephesians 4 12 || no, I mean 4 32"], &Outcome::Auto);
}

#[test]
fn a_hymn_held_on_a_comma_is_not_released_after_the_late_limit() {
    let t0 = Instant::now();
    let mut songs = SongSpotter::new();
    songs.spot_at("Hymn 72,", t0);
    let late = songs.spot_at("let us stand", t0 + Duration::from_secs(70));
    assert!(!late.iter().any(|query| matches!(query, SongQuery::HymnNumber { .. })), "{late:?}");
}

#[test]
fn a_correction_after_a_refused_held_hymn_is_a_card() {
    assert_all(&["We won't sing hymn 72, || sorry, 73"], &Outcome::Card);
    assert_eq!(outcome("Let's sing hymn 72, || sorry, 73"), Outcome::Auto);
}

#[test]
fn a_time_word_is_no_part_of_a_title_and_a_title_with_one_is_not_cued() {
    for said in [
        "We will sing Amazing Grace next week",
        "We will sing Amazing Grace next Sunday",
        "We will sing Amazing Grace at the evening service",
        "We'll sing Amazing Grace another time",
        "We will sing Amazing Grace tomorrow",
    ] {
        assert_eq!(title_texts(said), ["Amazing Grace"], "{said}");
        assert_eq!(outcome(said), Outcome::Card, "{said}");
    }
}

#[test]
fn stanza_and_verse_talk_is_no_title() {
    for said in [
        "We'll sing the second and third stanzas",
        "Let's sing verse two",
        "Let's sing the last verse",
        "Let's sing the chorus",
    ] {
        assert!(title_texts(said).is_empty(), "{said}: {:?}", title_texts(said));
    }
}

/// Each sentence is cut after its comma, which stays on the first fragment, and the two halves
/// must give the outcome the whole sentence gives. A hymn the whole sentence drops can still
/// show as a card, since its first fragment is out before the refusal is heard.
#[test]
fn a_refusal_or_deferral_split_at_the_comma_reads_as_the_whole_does() {
    let sentences = [
        "Romans 8:28, we're not reading it",
        "Romans 8:28, we are not reading it",
        "Romans 8:28, we'll read it later",
        "Romans 8:28, not today",
        "Romans 8:28, let us pray",
        "John 3:16, I'm not reading it today",
        "John 3:16, they're not reading it",
        "John 3:16, next Sunday",
        "John 3:16, not now",
        "Hymn 72, we're not singing it",
        "Hymn 72, we won't sing it",
        "Hymn 72, we no go sing am",
        "Hymn 72, not today",
        "Hymn 72, later",
        "Hymn 72, next Sunday",
        "Hymn 300, not today",
        "Hymn 72, let us stand",
        "Hymn 72, please stand",
        "Next Sunday, John 3:16",
        "Later, we'll read John 3:16",
        "Next Sunday, we'll read John 3:16",
        "Not now, read John 3:16 at home",
        "Never mind, turn to John 3:16",
        "Not yet, turn to John 3:16",
        "Don't be afraid, turn to Isaiah 41:10",
    ];
    for whole in sentences {
        let (head, tail) = whole.split_once(", ").unwrap();
        let split = format!("{head}, || {tail}");
        let (split_out, whole_out) = (outcome(&split), outcome(whole));
        let held_card = split_out == Outcome::Card && whole_out == Outcome::Nothing;
        assert!(split_out == whole_out || held_card, "{split}: {split_out:?} vs {whole_out:?}");
    }
}

/// What the fragments queue on their own, by name: the verse, the hymn number or the cued title.
fn queued(fragments: &str) -> Vec<String> {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    let mut merger = DetectionMerger::new();
    merger.set_cooldown_ms(0);
    let mut songs = SongSpotter::new();
    let mut names = Vec::new();
    for (at, text) in fragments.split(" || ").enumerate() {
        let now = t0 + Duration::from_secs(2 * at as u64);
        for merged in merger.merge(detector.detect_at(text, now), vec![]) {
            if merged.auto_queued {
                names.push(format!("{:?}", merged.detection.verse_ref));
            }
        }
        for query in songs.spot_at(text, now) {
            match query {
                SongQuery::HymnNumber { number, .. } => names.push(format!("hymn {number}")),
                SongQuery::Title(title) if title.cued => names.push(title.text),
                _ => {}
            }
        }
    }
    names.dedup();
    names
}

/// Sentences that are the same whole or cut at any of their commas (the comma stays on the first
/// fragment): the outcome and the verse, hymn number or title queued must agree.
const SPLIT_LIKE_WHOLE: &[&str] = &[
    // Past talk and deferrals after a verse.
    "Romans 8:28, we read it last week",
    "Romans 8:28, we read it yesterday",
    "Romans 8:28, we studied it last week",
    "Romans 8:28, after the service",
    "Romans 8:28, later in the service",
    "Romans 8:28, we'll read it after the sermon",
    "Romans 8:28, not today, turn to Romans 8:38",
    // A hymn refused, put off, repeated or corrected.
    "Hymn 72, after the sermon",
    "Hymn 72, we'll sing it after the sermon",
    "Hymn 72, after the service",
    "Hymn 72, it's not in the new hymnal",
    "Hymn 72, it is not in the new hymnal",
    "Hymn 72, e no dey for the book",
    "Hymn 72, we no go sing am",
    "Hymn 72, not 72, 73",
    "Hymn 72, number 72",
    "Hymn 72, 72",
    "Hymn 72, please stand",
    // A round hundred with "and N".
    "Hymn 300, and 20",
    "Let's sing hymn 300, and 20",
    "Hymn 300, and 20 next week",
    "Hymn 300, and 20 people came last week",
    "Hymn 300, and 20, please stand",
    // A title that ends on a comma.
    "Let's sing Amazing Grace, we won't sing it today",
    "Let's sing Amazing Grace, later",
    "Let's sing Amazing Grace, not now",
    "Let's sing Amazing Grace, tomorrow",
    "Let's sing Amazing Grace, amen",
    "Let's sing Amazing Grace, church, everybody stand",
    "Let's sing Abide With Me, fast falls the eventide",
    "Let's sing Because He Lives, I can face tomorrow",
    "Let's sing Blessed Assurance, we're not singing the last verse",
    // "it's not" and "it is not" with a noun.
    "Romans 8:28, it's not the verse I want",
    "Romans 8:28, it is not the verse I want",
    "Romans 8:28, it’s not for today",
    "John 3:16, it’s not my verse for today",
    "John 3:16, it's not only about love, it's about grace",
    // The same said as "N verse M" or in spoken numbers, and a quote after the cite.
    "John 3 verse 16, not today",
    "John three sixteen, we are not reading it today",
    "John chapter 3 verse 16, we're not reading it today",
    "John 3 v 16, not today",
    "John 3:16 and 17, it is not our text today",
    "Esther 4 verse 14, we'll come to it later",
    "John three sixteen, it's not by might",
    "Zechariah 4:6, it is not by might, nor by power",
    "Turn to John 3 verse 16, it's not by might",
    "Turn to John 11:35, this is not a long verse",
    "John 3:16, e no easy o",
    // A deferral opener after a vocative or a filler, and plain orders.
    "Brothers and sisters, next Sunday, turn to John 3:16",
    "So, tomorrow, turn to John 3:16",
    "Church, not today, turn to John 3:16",
    "Tomorrow at the youth service, turn to Joshua 1:9",
    "On Sunday evening, turn to John 3:16",
    "In two weeks, turn to John 3:16",
    "Not today, Satan, turn to Romans 8:37",
    "Brethren, turn to John 3:16",
    "Church, let's sing hymn 72",
    "Hymn 100, verse 3",
    // A speaker with "n't" that names no time, call or deferral does not refuse.
    "John 3:16, we don't deserve it",
    "Turn to Philippians 4:13, I can't do it on my own",
    "Mark 11:23, I don't care what the doctor said",
    "Turn to 1 Corinthians 2:9, it is not something we have seen",
    "John 3:16, we don't read it today",
    "Hymn 72, we won't sing it",
    "John 3:16, I'm not reading it",
    // Feast and service words that are today, and "after the X" that puts off what follows.
    "On this Good Friday, let us read Isaiah 53:5",
    "Welcome to the youth service, turn to 1 Timothy 4:12",
    "After the prayer, turn to Psalm 23:1",
    "After the reading, let us sing hymn 45",
    "After the sermon, we'll sing hymn 45",
    // A refusal that names a time, says "'ll not", is Pidgin "no be", or follows an address.
    "Hymn 45, not this morning",
    "Turn to John 3:16, not this week",
    "Turn to John 3:16, we'll not read it today",
    "Hymn 45, we'll not sing it today",
    "Make we sing hymn 45, no be today o",
    "John 3:16, church, we are not reading it today",
    "Turn to John 3:16, my people, we no go read am now",
    "Hymn 45, my brothers, not today",
    "Let us sing Amazing Grace, we'll not sing it today",
    // A hold on "and" or "not" with every apostrophe, and a title that ends on them.
    "John 3:16, they're not reading it today",
    "John 3:16, we\u{2019}re not reading it today",
    "Hymn 72, we\u{2019}re not singing it today",
    "Hymn 72, they're not singing it today",
    "Let us sing Amazing Grace, not today",
    "Let us sing Amazing Grace, we're not singing it today",
    "Hymn 72, and please stand",
    "Hymn 72, and um, please stand",
    "Romans 8:28, and amen",
    "Let us sing hymn 72, and all stand",
];

/// Splits that differ from the whole by design. A fragment is read as it comes, so a card or a
/// queue made before the next fragment is heard stays out. The hymn the whole drops through
/// "later" shows as a card in the split, and a correction cut after its second number has
/// already put the first number out.
const SPLIT_DIFFERS: &[(&str, &str)] = &[
    ("Hymn 72,", "later in the service"),
    ("Hymn 72, not 72,", "73"),
];

#[test]
fn every_split_at_a_comma_reads_as_the_whole_does() {
    for whole in SPLIT_LIKE_WHOLE {
        let (whole_out, whole_queued) = (outcome(whole), queued(whole));
        for (at, _) in whole.match_indices(',') {
            let (head, tail) = (&whole[..=at], whole[at + 1..].trim());
            if SPLIT_DIFFERS.contains(&(head, tail)) {
                continue;
            }
            let split = format!("{head} || {tail}");
            let (split_out, split_queued) = (outcome(&split), queued(&split));
            let held_card = split_out == Outcome::Card && whole_out == Outcome::Nothing;
            assert!(split_out == whole_out || held_card, "{split}: {split_out:?} vs {whole_out:?}");
            if !held_card {
                assert_eq!(split_queued, whole_queued, "{split}");
            }
        }
    }
}

#[test]
fn past_talk_and_deferrals_after_a_comma_are_cards_whole_or_split() {
    assert_all(
        &[
            "Romans 8:28, we read it last week",
            "Romans 8:28, || we read it last week",
            "Romans 8:28, || we read it yesterday",
            "Romans 8:28, || we studied it last week",
            "Romans 8:28, || after the service",
            "Romans 8:28, || later in the service",
            "Romans 8:28, || we'll read it after the sermon",
            "Hymn 72, after the sermon",
            "Hymn 72, || after the sermon",
            "Hymn 72, || we'll sing it after the sermon",
            "Hymn 72, || after the service",
            "Hymn 72, || later in the service",
            "Hymn 72, || it's not in the new hymnal",
            "Hymn 72, || e no dey for the book",
            "Hymn 300, and 20 next week",
            "Hymn 300, || and 20 next week",
            "Hymn 300 || and 20 next week",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_hymn_number_said_again_or_taken_back_and_named_anew() {
    for case in ["Hymn 72, || 72", "Hymn 72, || number 72"] {
        assert_eq!(queued(case), ["hymn 72"], "{case}");
    }
    for case in ["Hymn 72, not 72, 73", "Hymn 72, || not 72, 73", "Hymn 72, not 72, number 73"] {
        assert_eq!(queued(case), ["hymn 73"], "{case}");
    }
}

#[test]
fn hymn_300_and_20_is_320_with_or_without_a_comma() {
    for case in [
        "Hymn 300 || and 20",
        "Hymn 300, || and 20",
        "Hymn 300, and 20",
        "Let's sing hymn 300, and 20",
        "Let's sing hymn 300, || and 20",
        "Hymn 300, and || 20",
    ] {
        assert_eq!(queued(case), ["hymn 320"], "{case}");
    }
    for case in ["Hymn 300, || and 20 next week", "Hymn 300 || and 20 next week"] {
        assert!(queued(case).is_empty(), "{case}");
    }
    assert_eq!(queued("Hymn 100, verse 3"), ["hymn 100"]);
    assert_eq!(queued("Hymn 300 || and 2 more announcements"), ["hymn 300"]);
}

#[test]
fn an_item_held_on_and_is_released_by_a_second_item() {
    assert_eq!(queued("Let us sing hymn 72, and || hymn 73"), ["hymn 72", "hymn 73"]);
    assert_eq!(queued("Turn to John 3:16 and || Romans 5:8").len(), 2);
}

#[test]
fn a_title_that_ends_on_a_comma_waits_for_what_follows() {
    assert_all(
        &[
            "Let's sing Amazing Grace, we won't sing it today",
            "Let's sing Amazing Grace, || we won't sing it today",
            "Let's sing Amazing Grace, || later",
            "Let's sing Amazing Grace, || not now",
            "Let's sing Amazing Grace, || tomorrow",
        ],
        &Outcome::Card,
    );
    for case in [
        "Let's sing Amazing Grace, || amen",
        "Let's sing Amazing Grace, church, || everybody stand",
        "Let's sing Amazing Grace, || church, everybody stand",
    ] {
        assert_eq!(queued(case), ["Amazing Grace"], "{case}");
    }
}

#[test]
fn a_time_word_in_a_title_or_a_lyric_after_it_does_not_hold_the_title_back() {
    for (case, title) in [
        ("Let's sing I Know Who Holds Tomorrow. || please stand", "I Know Who Holds Tomorrow"),
        ("Let's sing Because He Lives || I can face tomorrow", "Because He Lives"),
        ("Let's sing Blessed Assurance || we're not singing the last verse", "Blessed Assurance"),
        ("Let's sing Abide With Me, || fast falls the eventide", "Abide With Me"),
    ] {
        assert_eq!(queued(case), [title], "{case}");
    }
    for (case, title) in [
        ("Let's sing I Know Who Holds Tomorrow", "I Know Who Holds Tomorrow"),
        ("Let's sing Morning Has Broken", "Morning Has Broken"),
        ("Let's sing Sweet Hour of Prayer", "Sweet Hour of Prayer"),
        ("Let's sing Abide With Me", "Abide With Me"),
        ("Let's sing Until Then", "Until Then"),
        ("Let's sing Some Glad Morning", "Some Glad Morning"),
        ("Let's sing Amazing Grace after the sermon", "Amazing Grace"),
    ] {
        assert_eq!(title_texts(case), [title], "{case}");
    }
    let said = "Let us sing Blessed Assurance and do not be late next week";
    assert_eq!(outcome(said), Outcome::Card);
}

#[test]
fn a_deferral_after_a_vocative_or_a_filler_puts_the_order_off() {
    assert_all(
        &[
            "Brothers and sisters, next Sunday, turn to John 3:16",
            "So, tomorrow, turn to John 3:16",
            "Church, not today, turn to John 3:16",
            "Later this evening, turn to John 3:16",
            "Tomorrow at the youth service, turn to Joshua 1:9",
            "Tomorrow at the youth service, let's sing hymn 72",
            "On Sunday evening, turn to John 3:16",
            "In two weeks, turn to John 3:16",
            "Next week Sunday, let's sing hymn 72",
        ],
        &Outcome::Card,
    );
    assert_all(
        &[
            "Not today, Satan, turn to Romans 8:37",
            "Please don't be late next Sunday, turn with me to Acts 2:1",
            "Church, turn to John 3:16",
            // The deferral speaks of the verse before it, not of the order after it.
            "Romans 8:28, || not today || turn to Romans 8:38",
            "Romans 8:28, not today, turn to Romans 8:38",
            "John 3 16 || later || John 3 17",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn it_is_not_and_a_noun_after_a_comma_is_a_refusal() {
    assert_all(
        &[
            "Romans 8:28, it's not the verse I want",
            "Romans 8:28, it is not the verse I want",
            "Romans 8:28, it’s not for today",
            "John 3:16, it’s not my verse for today",
            "Hymn 72, it is not in the new hymnal",
            "Romans 8:28, || it's not the verse I want",
            "John 3:16, || it’s not my verse for today",
        ],
        &Outcome::Card,
    );
    assert_eq!(outcome("John 3:16, it's not only about love, it's about grace"), Outcome::Auto);
}

/// Sentences that must not queue whole, and so not when cut after "not", "and" or the call
/// verb. A cut elsewhere can let the item out first ("John 3:16" / "is not our text today"),
/// because a fragment that ends on the item goes out at once.
const NEVER_QUEUE: &[&str] = &[
    "John 3:16, not today",
    "John 3 verse 16, not today",
    "John chapter 3 verse 16, we're not reading it today",
    "John three sixteen, we are not reading it today",
    "John 3 v 16, not today",
    "John 3 verse 16 is not our text today",
    "Later we'll read John 3:16.",
    "Next Sunday we will read John 3:16",
    "In two weeks we will read John three sixteen",
    "After the sermon we'll read John 3 verse 16",
    "After the sermon we'll sing hymn 45.",
    "Hymn 72, not today",
];

#[test]
fn a_refusal_or_deferral_cut_after_not_and_or_the_call_never_queues() {
    for whole in NEVER_QUEUE {
        let words: Vec<&str> = whole.split(' ').collect();
        for at in 1..words.len() {
            let last = words[at - 1].trim_matches(',');
            if !["not", "and", "read", "sing", "turn"].contains(&last) {
                continue;
            }
            let split = format!("{} || {}", words[..at].join(" "), words[at..].join(" "));
            assert_ne!(outcome(&split), Outcome::Auto, "{split}");
        }
    }
}

#[test]
fn a_fragment_ending_on_not_or_and_after_an_item_is_held() {
    assert_all(
        &[
            "John 3:16, not || today",
            "John 3 verse 16, not || today",
            "John three sixteen, not || today",
            "Hymn 72, not || 72, 73",
            "Later we'll read || John 3:16.",
            "Next Sunday we will read || John 3:16",
            "In two weeks we will read || John 3:16",
            "Later we'll read || John three sixteen",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_refusal_clause_after_a_sung_title_makes_no_title() {
    for second in [
        "actually we will not sing it, the choir will do the verses",
        "no, we are not singing that hymn today",
        "not this song, sorry",
    ] {
        let said = format!("Let's sing Amazing Grace || {second}");
        assert_ne!(outcome(&said), Outcome::Auto, "{said}");
        assert!(queued(&said).is_empty(), "{said}: {:?}", queued(&said));
    }
    let kept = queued("Let's sing Amazing Grace || we won't sing the last verse");
    assert_eq!(kept, ["Amazing Grace"]);
}

/// Whether the one verse queued has this verse as its start.
fn queues_verse(fragments: &str, verse: u8) -> bool {
    let got = queued(fragments);
    got.len() == 1 && got[0].contains(&format!("verse_start: {verse}"))
}

#[test]
fn an_and_hold_releases_on_a_correction_an_order_or_a_second_number() {
    assert!(queues_verse("John 3:16, and || sorry, John 3:17", 17));
    assert!(queues_verse("John 3:16 and || sorry, 3:17", 17));
    assert!(queues_verse("John 3:16, and || no, I mean 3:17", 17));
    assert_eq!(queued("Hymn 72, and || please stand."), ["hymn 72"]);
    assert!(queues_verse("Romans 8:28, and || amen.", 28));
    assert_eq!(queued("Hymn 72, and || 73"), ["hymn 72"]);
}

#[test]
fn a_verse_cut_after_not_or_and_reads_as_the_whole_does() {
    assert_eq!(outcome("Psalm 23:1 I shall not || want"), Outcome::Auto);
    assert_eq!(outcome("Let us read John 3:16, we will not || be long"), Outcome::Auto);
    assert_eq!(outcome("John 3:16, and || 17"), Outcome::Auto);
}

/// Sentences cut at a word, not a comma, which read the same whole or cut there.
const SPLIT_AT_A_WORD: &[(&str, &str)] = &[
    ("John 3:16, and", "17"),
    ("John 3:16, and", "18"),
    ("John 3:16, and", "16"),
    ("John 3:16, and,", "17"),
    ("John 3:16, and", "um, 17"),
    ("John 3:30, and", "40"),
    ("John 3:36, and", "37"),
    ("Psalm 23:1, and", "6"),
    ("Psalm 117:1, and", "3"),
    ("Romans 8:28 and", "29"),
    ("Romans 8:28, and", "30"),
    ("Genesis 50:25, and", "26"),
    ("Jude 1:23, and", "25"),
    ("John 3:16, and", "no, John 3:17"),
    ("John 3:16, and", "no no, John 3:17"),
    ("Hymn 72, we", "won't sing it today"),
    ("Hymn 72, we're", "not singing it today"),
    ("Hymn 72, we'll", "not sing it today"),
    ("Turn to John 3:16, I'm", "not reading it now"),
    ("Turn to John 3:16, I'll", "not read it now"),
    ("Let us sing Amazing Grace, they're", "not singing it today"),
    ("Turn to John 3:16, we", "are not reading it today"),
    ("Turn to John 3:16, we are going to", "read it now"),
];

#[test]
fn a_cut_at_and_or_a_speaker_word_reads_as_the_whole_does() {
    for (head, tail) in SPLIT_AT_A_WORD {
        let whole = format!("{head} {tail}");
        let split = format!("{head} || {tail}");
        let (whole_out, split_out) = (outcome(&whole), outcome(&split));
        let held_card = split_out == Outcome::Card && whole_out == Outcome::Nothing;
        assert!(split_out == whole_out || held_card, "{split}: {split_out:?} vs {whole_out:?}");
        if !held_card {
            assert_eq!(queued(&split), queued(&whole), "{split}");
        }
    }
}

#[test]
fn an_and_hold_reads_a_lone_number_as_the_joined_line_does() {
    // A gap of 1 is a range, a gap of 2 or more is a second verse, and a verse past the
    // chapter is dropped.
    for (fragments, want) in [
        ("John 3:16, and || 17", &["verse_start: 16, verse_end: Some(17)"][..]),
        ("John 3:16, and || 18", &["verse_start: 16,", "verse_start: 18,"]),
        ("Psalm 23:1, and || 6", &["verse_start: 1,", "verse_start: 6,"]),
        ("Romans 8:28, and || 30", &["verse_start: 28,", "verse_start: 30,"]),
        ("John 3:36, and || 37", &["verse_start: 36,"]),
        ("John 3:30, and || 40", &["verse_start: 30,"]),
        ("Psalm 117:1, and || 3", &["verse_start: 1,"]),
        ("John 3:16, and || 16", &["verse_start: 16,"]),
        ("John 3:16, and, || 17", &["verse_start: 16, verse_end: Some(17)"]),
    ] {
        let got = queued(fragments);
        assert_eq!(got.len(), want.len(), "{fragments}: {got:?}");
        for (one, part) in got.iter().zip(want) {
            assert!(one.contains(part), "{fragments}: {got:?}");
        }
    }
}

#[test]
fn a_correction_with_no_before_a_book_after_an_and_hold_queues_only_the_fix() {
    for fragments in ["John 3:16, and || no, John 3:17", "John 3:16, and || no no, John 3:17"] {
        let got = queued(fragments);
        assert!(got.len() == 1 && got[0].contains("verse_start: 17,"), "{fragments}: {got:?}");
    }
}

#[test]
fn a_round_hundred_before_and_is_part_of_the_verse_number() {
    let got = queued("psalm one hundred and nineteen verse one hundred and || five || Amen.");
    assert!(got.iter().all(|one| !one.contains("verse_start: 5,")), "{got:?}");
    assert_eq!(got.len(), 1, "{got:?}");
    assert!(got[0].contains("verse_start: 105,"), "{got:?}");
    assert!(queues_verse("Psalm 119 verse one hundred and || five", 105));
}

#[test]
fn a_lone_number_after_an_and_hold_makes_a_range() {
    for (fragments, start, end) in [
        ("John 3:16, and || 17", 16, 17),
        ("John three sixteen and || seventeen.", 16, 17),
        ("Romans 8:28, and || 29", 28, 29),
    ] {
        let got = queued(fragments);
        let range = format!("verse_start: {start}, verse_end: Some({end})");
        assert!(got.len() == 1 && got[0].contains(&range), "{fragments}: {got:?}");
    }
    // More words after the number are talk, and a number past the chapter is no verse.
    assert!(queues_verse("John 3:16, and || 17 people came forward", 16));
    assert_eq!(queued("John 3:16, and || 300").len(), 1);
}

#[test]
fn an_order_after_a_service_part_is_put_off_and_a_plain_order_still_queues() {
    assert_all(
        &[
            "After the sermon, please, we will read Psalm 23 verse 1",
            "After the sermon, open your hymnals, we will sing hymn 45",
            "After the sermon, let's read Psalm 23 verse 1 together next week",
            "After the sermon, let us sing hymn 45",
            "After the prayer, turn to Psalm 23:1",
            "After the communion, we will read John 6:35",
            "After the Lord's Supper, we will sing hymn 45",
            "After the benediction, we will read John 6:35",
        ],
        &Outcome::Card,
    );
    assert_all(
        &[
            "Turn to John 3:16, we are going to read it now",
            "Hymn 72, we will sing it standing",
            "Turn to John 3:16, I'm so glad",
            "Let us read Romans 8:28 and 29",
            "Let's sing Blessed Assurance, all of it",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn not_with_a_time_phrase_after_an_item_refuses_it() {
    assert_all(
        &[
            "Hymn 45, not this morning",
            "Hymn 45, not tonight",
            "Hymn 45, not this Sunday",
            "Turn to John 3:16, not this week",
            "Turn to John 3:16, not this time",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_fragment_ending_on_a_bare_speaker_word_holds_the_item() {
    assert_all(
        &[
            "Hymn 72, we're || not singing it today",
            "Hymn 72, we || won't sing it today",
            "Turn to John 3:16, I'm || not reading it now",
            "Let us sing Amazing Grace, they're || not singing it today",
        ],
        &Outcome::Card,
    );
    // A following order or closing still releases the item.
    assert_all(
        &[
            "Turn to John 3:16, we || let us pray",
            "Hymn 72, I'm || so glad",
            "Turn to John 3:16, we're || going to read it now",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_pidgin_no_be_after_an_item_refuses_it() {
    assert_all(
        &["Make we sing hymn 45, no be today o", "Hymn 72, || no be today o"],
        &Outcome::Card,
    );
}

#[test]
fn a_refusal_needs_a_speaker_wanting_or_a_time_not_a_quote() {
    assert_all(
        &[
            "Romans 8:28, that's not what I want",
            "John 3:16, it's not what I meant",
            "John 3:16, we don't have time for that",
            "Let us read Luke 2:11, which we will read at Easter",
        ],
        &Outcome::Card,
    );
    assert_all(
        &[
            "Psalm 23:1, I shall not want",
            "Psalm 34:10, they shall not want any good thing",
            "Let us read Luke 2:11, which we celebrate at Christmas",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn not_this_one_after_an_item_refuses_it_and_a_quote_does_not() {
    assert_all(
        &[
            "Let us sing hymn 72, not this one",
            "Hymn 72, not this one",
            "Turn to John 3:16, not this verse",
            "Let us sing Amazing Grace, not this one",
        ],
        &Outcome::Card,
    );
    assert_all(
        &[
            "Turn to Zechariah 4:6, not by might",
            "Turn to Ephesians 2:8, not of works",
            "John 3:16, not || by might nor by power.",
            "hymn 12, not that one, 21",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_second_verse_after_and_must_come_after_the_first() {
    // A lower number is no second verse, whether it comes in the same fragment or the next.
    for fragments in [
        "Romans 8:28, and || 1 || Corinthians 13:4",
        "Turn to John 3:16, and || 2",
        "John 3:16 and 2 || Corinthians 5:17",
        "Read John 3:16, and 3 || more",
    ] {
        let got = queued(fragments);
        assert!(got.iter().all(|one| !one.contains("verse_start: 1,")
            && !one.contains("verse_start: 2,")
            && !one.contains("verse_start: 3,")), "{fragments}: {got:?}");
    }
    assert_eq!(queued("John 3:16, and || 18").len(), 2);
    assert_eq!(outcome("Romans 8:1, and || 2"), Outcome::Auto);
    assert_eq!(outcome("Read 1 Corinthians 13:4 and 5"), Outcome::Auto);
}

#[test]
fn a_number_right_after_a_verse_cut_is_the_verse_not_a_chapter() {
    for fragments in [
        "John 3 verse || 16 and verse 18",
        "Turn to Psalm 23 verse || 1 and verse 4",
        "Psalm 23, verse || 1 and verse 6",
    ] {
        let joined = queued(&fragments.replace(" || ", " "));
        let got = queued(fragments);
        assert_eq!(got, joined, "{fragments}");
    }
}

#[test]
fn a_pidgin_no_be_refuses_only_before_a_time_or_that_one() {
    assert_all(
        &[
            "Make we sing hymn 50, no be so?",
            "Make we sing hymn 50, no be small thing",
            "Make we sing hymn 50, no be lie",
            "Let us read John 3:16, not for the one who believes",
            "Let us read Romans 3:10, not one of them",
        ],
        &Outcome::Auto,
    );
    assert_all(&["Make we sing hymn 50, no be now"], &Outcome::Card);
    // "no be that one" says no like "not that one" does: nothing goes out at all.
    assert_all(
        &["Make we sing hymn 50, no be that one", "Make we sing hymn 50, no be dat one"],
        &Outcome::Nothing,
    );
}

#[test]
fn a_verse_followed_by_not_and_another_verse_keeps_the_first_as_a_hymn_does() {
    for said in [
        "Turn to John 3:16, not 3:17",
        "Turn to John 3:16, not || 3:17",
    ] {
        assert!(queues_verse(said, 16), "{said}");
    }
    // Without an order cue, or in a question, "not 3:17" may be a remark: a card, as with a book.
    assert_all(
        &[
            "It is John 3:16, not 3:17. Let us read",
            "Was it John 3:16, not 3:17?",
            "John 3:16, not 3:17, is what Paul quoted",
            "Psalm 23:1, not 23:4",
            "Turn to John 3:16, not 3:17 as the bulletin says",
        ],
        &Outcome::Card,
    );
    assert!(queues_verse("Our text is Romans 8:28, not 8:38", 28));
    assert_eq!(queued("Hymn 72, not 73").len(), 1);
    assert_eq!(queued("Hymn 12, not that one, 21").len(), 1);
    assert!(queues_verse("John 3:16, no, John 3:17", 17));
    assert!(queues_verse("John 3:16, I mean 3:17", 17));
}

#[test]
fn a_speaker_with_a_helper_or_a_but_cut_holds_the_item() {
    assert_all(
        &[
            "Hymn 72, we will || not sing it today",
            "Hymn 72, I will || not sing it today",
            "Hymn 72, not this || one",
            "Let's sing hymn 72, but || not now",
            "Hymn 72, my || people, we won't",
            "John 3:16, brethren, not || today",
            "John 3:16, church, I'm not || reading it today",
            "Hymn 72, || church, || we won't sing it",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_refusal_after_but_oh_or_an_address_is_read() {
    assert_all(
        &[
            "Turn to John 3:16, but not today",
            "Turn to John 3:16, oh no, not today",
            "Turn to John 3:16, not in this service",
            "Turn to John 3:16, my brothers and sisters, we are not reading it today",
            "Turn to John 3:16, Pastor, we are not reading it today",
            "Turn to John 3:16, brother Kofi, we are not reading it today",
            "Turn to John 3:16, men of God, we are not reading it today",
            "Hymn 12, || not that one, let me find it",
        ],
        &Outcome::Card,
    );
    assert_all(
        &[
            "Pastor, turn to John 3:16",
            "Elder Mensah will read John 3:16",
            "hymn 12, not that one, 21",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_title_refused_right_after_the_carry_is_not_cued() {
    assert_all(
        &["Let's sing || Amazing Grace, not today", "Let us sing || Amazing Grace, not this one"],
        &Outcome::Card,
    );
    assert_eq!(queued("Our last song is || Amazing Grace."), ["Amazing Grace"]);
    assert_eq!(outcome("we will sing it"), Outcome::Nothing);
    assert_eq!(outcome("oh yes"), Outcome::Nothing);
}

#[test]
fn a_filler_fragment_keeps_the_and_hold() {
    assert!(queues_verse("John 3:16, and || um || 17", 16));
    let got = queued("John 3:16, and || um || 17");
    assert!(got.len() == 1 && got[0].contains("verse_end: Some(17)"), "{got:?}");
}

#[test]
fn a_fix_opening_with_and_takes_back_the_held_verse() {
    assert!(queues_verse("John 3:16, || and no, John 3:17", 17));
    assert!(queues_verse("Turn to John 3:16, || and no, John 3:17", 17));
    // The first verse never queues; the fix is a card or the queue, as one line gives.
    for fragments in ["John 3:16, || and wait, 3:17", "Turn to John 3:16, || and wait, 3:17"] {
        let got = queued(fragments);
        assert!(got.iter().all(|one| !one.contains("verse_start: 16,")), "{fragments}: {got:?}");
        assert_ne!(outcome(fragments), Outcome::Nothing, "{fragments}");
    }
    // A plain "and" before a verse or a call is not a fix.
    assert!(queues_verse("John 3:16, || and 17", 16));
    assert_eq!(outcome("Romans 8:28, || and we read it"), Outcome::Auto);
}

#[test]
fn a_book_said_after_a_fix_marker_ends_a_fragment_takes_back_the_held_verse() {
    for fragments in [
        "Turn to John 3:16, || sorry, John || 3:17",
        "Turn to John 3:16, || sorry, || John 3:17",
        "Turn to John 3:16, no, || John || 3:17",
    ] {
        let got = queued(fragments);
        assert!(got.iter().all(|one| !one.contains("verse_start: 16,")), "{fragments}: {got:?}");
        assert_ne!(outcome(fragments), Outcome::Nothing, "{fragments}");
    }
    assert!(queues_verse("Turn to John 3:16, || sorry, John 3:17", 17));
}

#[test]
fn a_hymn_correction_ending_on_the_hymn_word_waits_for_the_number() {
    assert_eq!(queued("Hymn 45, sorry, hymn || 54"), ["hymn 54"]);
    assert_eq!(queued("Hymn 45, sorry, hymn 54"), ["hymn 54"]);
    assert_eq!(queued("Hymn 45, sorry, || hymn || 54"), ["hymn 54"]);
    assert!(!queued("Hymn 45, sorry, || 54").contains(&"hymn 45".to_string()));
    assert_eq!(queued("Hymn 45, and hymn 46"), ["hymn 45", "hymn 46"]);
}

#[test]
fn a_book_carried_from_the_last_fragment_is_fixed_by_a_later_name() {
    let got = queued("Romans || 8:28, no, Romans 8:38");
    assert!(got.len() == 1 && got[0].contains("verse_start: 38,"), "{got:?}");
    let got = queued("Romans 8:28, no, || Romans || 8:38");
    assert!(got.iter().all(|one| !one.contains("verse_start: 28,")), "{got:?}");
}

#[test]
fn an_address_or_subject_that_ends_a_verse_fragment_holds_it_for_the_next_one() {
    for tail in [
        "church",
        "Pastor Mensah",
        "brother Kwame",
        "Deacon",
        "Mummy",
        "men",
        "brethren",
        "my people",
        "he",
        "you",
        "the choir",
        "let",
        "it",
    ] {
        let first = format!("Turn to John 3:16, {tail}");
        assert!(queued(&first).is_empty(), "{first}");
    }
    assert_all(
        &[
            "Turn to John 3:16, church || we are not reading it today",
            "Turn to John 3:16, Pastor Mensah || will read it next week",
            "Turn to John 3:16, men || we are not reading it today",
            "Turn to John 3:16, he || will read it next week",
            "Turn to John 3:16, it || is not our text",
        ],
        &Outcome::Card,
    );
    for next in ["let us read", "please stand", "will sing first"] {
        let joined = format!("Turn to John 3:16, church || {next}");
        assert_eq!(queued(&joined).len(), 1, "{joined}");
    }
}

#[test]
fn an_address_that_ends_a_hymn_fragment_holds_the_number() {
    for tail in ["church", "Pastor", "Deacon"] {
        let first = format!("Hymn 45, {tail}");
        assert!(queued(&first).is_empty(), "{first}");
        assert_eq!(queued(&format!("{first} || stand up")), ["hymn 45"], "{first}");
        assert_ne!(outcome(&format!("{first} || not today")), Outcome::Auto, "{first}");
    }
    assert!(queued("Let's sing Amazing Grace, || Pastor").is_empty());
    assert!(queued("Let's sing Amazing Grace, || Pastor || not today").is_empty());
}

#[test]
fn plain_orders_with_an_address_or_a_subject_still_go_out_at_once() {
    for whole in [
        "Turn to John 3:16",
        "Turn to John 3:16, let us read",
        "Pastor, turn to John 3:16",
        "Elder Mensah will read John 3:16",
        "Turn to John 3:16, church, let us read",
        "Turn to John 3:16, we are going to read it now",
        "Hymn 72, we will sing it standing",
        "Hymn 72, church, stand up",
    ] {
        assert_eq!(queued(whole).len(), 1, "{whole}");
    }
}

#[test]
fn a_correction_word_that_ends_a_verse_fragment_holds_it_until_the_fix() {
    for mark in ["I mean", "sorry", "no", "actually", "wait", "I'm sorry", "or rather"] {
        let first = format!("John 3:16, {mark}");
        assert!(queued(&first).is_empty(), "{first}");
        assert!(queues_verse(&format!("{first} || 3:17"), 17), "{first}");
        let ordered = format!("Turn to John 3:16, {mark}");
        assert!(queued(&ordered).is_empty(), "{ordered}");
        assert!(queues_verse(&format!("{ordered} || John 3:17"), 17), "{ordered}");
    }
    assert!(queues_verse("Turn to John 3:16, sorry, || 3:17", 17));
    assert!(queues_verse("Turn to John 3:16, sorry, John 3:17", 17));
}

#[test]
fn after_the_last_or_next_song_is_only_a_capitalised_title_is_cued() {
    for said in [
        "Our last song is done, let us pray",
        "Our last song is over",
        "Our next song is coming up",
        "Our next song is a hymn I love",
        "Our last song is the closing hymn",
        "Our last song is finished",
        "Our next song is ready",
        "Our last song is || done, let us pray",
    ] {
        assert!(queued(said).is_empty(), "{said}");
    }
    assert_eq!(queued("Our last song is || How Great Thou Art."), ["How Great Thou Art"]);
    assert_eq!(queued("Let's sing Rise Up, O Men of God."), ["Rise Up O Men of God"]);
}

/// One list of plain refusals, honoured the same by verses, hymns and titles.
const PLAIN_REFUSALS: &[&str] = &[
    "actually no",
    "that's wrong",
    "forget it",
    "never mind",
    "sorry, never mind",
    "cancel that",
    "wrong scripture",
    "wrong chapter",
    "don't turn there",
    "don't read it yet",
    "let's leave that for now",
    "we'll come back to it",
    "no be am",
    "abeg leave am",
];

fn assert_not_auto(cases: &[String]) {
    for case in cases {
        assert_ne!(outcome(case), Outcome::Auto, "{case}");
    }
}

#[test]
fn every_plain_refusal_after_a_verse_makes_it_a_card_split_or_joined() {
    for refusal in PLAIN_REFUSALS {
        let split = format!("Turn to John 3:16, || {refusal}");
        let joined = format!("Turn to John 3:16, {refusal}");
        assert_eq!(outcome(&split), Outcome::Card, "{split}");
        assert_eq!(outcome(&joined), Outcome::Card, "{joined}");
    }
}

#[test]
fn every_plain_refusal_after_a_hymn_is_not_queued() {
    let mut cases = Vec::new();
    for refusal in PLAIN_REFUSALS {
        cases.push(format!("Let us sing hymn 23, || {refusal}"));
        cases.push(format!("Let us sing hymn 23, {refusal}"));
    }
    for refusal in ["wait, wrong hymn", "wrong number"] {
        cases.push(format!("Let us sing hymn 23, || {refusal}"));
    }
    assert_not_auto(&cases);
}

#[test]
fn a_refusal_after_a_song_title_does_not_cue_it_or_make_a_junk_title() {
    let mut cases = Vec::new();
    for refusal in ["forget it", "never mind", "wait, wrong song"] {
        cases.push(format!("Let us sing Amazing Grace, || {refusal}"));
        cases.push(format!("Let us sing Amazing Grace, {refusal}"));
    }
    assert_not_auto(&cases);
    for refusal in PLAIN_REFUSALS {
        for title in title_texts(&format!("Let us sing Amazing Grace, {refusal}")) {
            assert_eq!(title, "Amazing Grace", "{refusal}");
        }
    }
    assert!(title_texts("wrong song").is_empty());
    assert!(title_texts("never mind").is_empty());
}

#[test]
fn a_refusal_in_a_later_sentence_does_not_cancel_the_order() {
    assert_eq!(outcome("Read John 3:16. Never mind what they say."), Outcome::Auto);
    assert_eq!(outcome("Read John 3:16. || Never mind what they say."), Outcome::Auto);
}

#[test]
fn a_reference_repeated_after_a_hold_is_still_found() {
    let got = queued("Last week we read John 3:16. Today Romans 8:28, || and John 3:16.");
    assert!(got.iter().any(|name| name.contains("verse_start: 16")), "{got:?}");
    assert!(got.iter().any(|name| name.contains("verse_start: 28")), "{got:?}");
}

#[test]
fn a_correction_after_a_refusal_and_a_sorry_takes_the_new_item() {
    assert_eq!(queued("Let us sing hymn 23, no, || sorry, 32."), ["hymn 32"]);
    assert_eq!(queued("Let us sing hymn 23, no, sorry, 32."), ["hymn 32"]);
    assert!(queues_verse("Turn to John 3:16, not that one, sorry, || 3:17.", 17));
    assert!(queues_verse("Turn to John 3:16, not that one, sorry, 3:17.", 17));
    for case in [
        "Turn to John 3:16, sorry, never mind.",
        "Turn to John 3:16, sorry, || never mind.",
    ] {
        assert_ne!(outcome(case), Outcome::Auto, "{case}");
    }
}

#[test]
fn an_address_word_between_two_verses_keeps_the_second() {
    for case in [
        "Read John 3:16, Pastor, and verse 17.",
        "Read John 3:16, my people, verse 17.",
        "Read John 3:16, and, church, verse 17.",
        "Read John 3:16, dear church, verse 17.",
        "Read John 3:16, mama, verse 17.",
    ] {
        let got = queued(case);
        let has_17 = |name: &String| {
            name.contains("verse_end: Some(17)") || name.contains("verse_start: 17")
        };
        assert!(got.iter().any(has_17), "{case} {got:?}");
    }
    let got = queued("Romans 8:28, Pastor, and 29.");
    assert!(got.iter().any(|name| name.contains("verse_end: Some(29)")), "{got:?}");
    assert_eq!(
        queued("Turn to Psalm 23, church, verse 4."),
        queued("Turn to Psalm 23, church, || verse 4."),
    );
    assert!(queues_verse("Turn to Psalm 23, church, verse 4.", 4));
}

#[test]
fn a_question_a_later_time_or_a_past_reading_is_a_card_not_an_order() {
    assert_all(
        &[
            "Do you know John 3:16?",
            "Remember John 3:16? We will read it later.",
            "Have you read Romans 8:28?",
            "We will turn to John 3:16 in a moment.",
            "In a few minutes we will read Romans 8:28.",
            "After we pray we will read John 3:16.",
            "Isaiah 53:5 will be read by sister Ama.",
            "Last week we read John 3:16.",
            "We read John 3:16 last Sunday.",
            "My grandmother loved Psalm 23:1.",
            "John 3:16 is my favourite verse.",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_later_verse_in_a_run_does_not_queue_as_sure() {
    assert_ne!(
        outcome("Read John 3:16, church, and verse 17 we will read later."),
        Outcome::Nothing
    );
    let got = queued("Read John 3:16, church, and verse 17 we will read later.");
    assert!(!got.iter().any(|name| name.contains("verse_end: Some(17)")), "{got:?}");
}

#[test]
fn plain_orders_and_live_citations_still_queue() {
    assert_all(
        &[
            "We will read John 3:16.",
            "Isaiah 53:5 will be read now.",
            "Let us turn to John 3:16.",
            "We are going to read John 3:16 now.",
            "Now we will read Romans 8:28.",
            "Before we pray, turn to John 3:16.",
            "John 3:16 says God loves you.",
            "In John 3:16 Jesus tells Nicodemus about being born again.",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_refusal_that_starts_a_longer_clause_does_not_take_a_hymn_back() {
    assert_all(
        &[
            "Let us sing hymn 23, never mind the tune, just sing.",
            "Let us sing hymn 23, || never mind the tune, just sing.",
            "Let us sing hymn 23. Forget it not, church.",
        ],
        &Outcome::Auto,
    );
    assert_ne!(outcome("Let us sing hymn 23, never mind."), Outcome::Auto);
}

#[test]
fn a_time_phrase_before_an_order_leaves_the_order_to_queue() {
    assert_all(
        &[
            "In a moment, turn to Psalm 51:1.",
            "In a few minutes, read Romans 8:28.",
            "In a moment, let us read John 3:16.",
            "In a moment, || turn to Psalm 51:1.",
        ],
        &Outcome::Auto,
    );
    assert_eq!(outcome("We will turn to John 3:16 in a moment."), Outcome::Card);
    assert_eq!(outcome("In a few minutes we will read Romans 8:28."), Outcome::Card);
}

#[test]
fn a_check_in_about_finding_the_verse_is_read_now() {
    assert_all(
        &[
            "Have you all found John 3:16?",
            "Is everyone at Romans 8:28?",
            "Is everybody on John 3:16?",
            "Have you got John 3:16?",
        ],
        &Outcome::Auto,
    );
    assert_all(
        &["Do you know John 3:16?", "Have you read Romans 8:28?"],
        &Outcome::Card,
    );
}

#[test]
fn a_question_followed_by_an_order_for_the_verse_queues_it() {
    assert_all(
        &[
            "What does John 3:16 say? Let us read it.",
            "What does John 3:16 say? Let's read it.",
            "What does John 3:16 say? Turn there.",
            "What does John 3:16 say? Read it with me.",
            "Una know John 3:16? Make we read am.",
        ],
        &Outcome::Auto,
    );
    assert_all(
        &[
            "Remember John 3:16? We will read it later.",
            "Do you know John 3:16? Let us read it later.",
            "What does John 3:16 say?",
        ],
        &Outcome::Card,
    );
}

/// What the fragments queue by name, `gap` seconds apart: "John 3:16", "John 3:16-17", or a cued
/// title. A verse that only becomes a card is not listed.
fn verses_after(fragments: &str, gap: u64) -> Vec<String> {
    let t0 = Instant::now();
    let mut detector = DirectDetector::new();
    let mut merger = DetectionMerger::new();
    merger.set_cooldown_ms(0);
    let mut names = Vec::new();
    for (at, text) in fragments.split(" || ").enumerate() {
        let now = t0 + Duration::from_secs(gap * at as u64);
        for merged in merger.merge(detector.detect_at(text, now), vec![]) {
            let verse = &merged.detection.verse_ref;
            if merged.auto_queued {
                let end = verse.verse_end.map(|end| format!("-{end}")).unwrap_or_default();
                let (book, chapter, first) = (&verse.book_name, verse.chapter, verse.verse_start);
                names.push(format!("{book} {chapter}:{first}{end}"));
            }
        }
    }
    names
}

/// The titles the song spotter offers for the fragments, `gap` seconds apart.
fn titles_after(fragments: &str, gap: u64) -> Vec<String> {
    let t0 = Instant::now();
    let mut songs = SongSpotter::new();
    let mut names = Vec::new();
    for (at, text) in fragments.split(" || ").enumerate() {
        let now = t0 + Duration::from_secs(gap * at as u64);
        for query in songs.spot_at(text, now) {
            if let SongQuery::Title(title) = query {
                names.push(title.text);
            }
        }
    }
    names
}

/// Every clause refusal as said aloud, but "wrong song", which is about a song and leaves a
/// verse standing.
const CLAUSE_REFUSALS: &[&str] = &[
    "actually no", "that's wrong", "that is wrong", "that was wrong", "forget it", "never mind",
    "cancel that", "wrong scripture", "wrong chapter", "wrong hymn", "wrong number",
    "don't turn there", "do not turn there", "don't read it yet",
    "do not read it yet", "let's leave that for now", "let us leave that for now",
    "we'll come back to it", "we will come back to it", "no be am", "abeg leave am", "leave am",
    "nope", "maybe not", "perhaps not", "not now", "not just now", "but not now", "not today",
    "not yet", "or not",
];

#[test]
fn a_verse_called_off_and_then_a_pause_and_a_new_clause_is_a_card() {
    assert_all(
        &[
            "Turn to John 3:16, never mind, let's pray.",
            "Turn to John 3:16,  || never mind, let us pray.",
            "Turn to John 3:16, forget it, we'll come to it later.",
            "Turn to John 3:16, actually no, let us pray.",
            "Turn to John 3:16, abeg leave am, make we pray.",
            "turn to john 3 16 forget it lets pray",
            "Turn to John 3:16, chale, never mind, make we pray.",
            "Turn to John 3:16, forget it,  || let's pray.",
        ],
        &Outcome::Card,
    );
    for gap in [2, 11] {
        let cases = ["Turn to John 3:16, || actually forget it, let's pray."];
        for case in cases {
            assert_eq!(outcome_after(case, gap), Outcome::Card, "{case} after {gap} s");
        }
    }
}

#[test]
fn a_hymn_called_off_and_then_a_pause_and_a_new_clause_is_not_queued() {
    for case in [
        "Hymn 46, never mind, let's pray.",
        "Let us sing hymn 46, forget it, let's pray.",
        "Let us sing hymn 46, never mind, || let's pray.",
    ] {
        for gap in [2, 11] {
            assert_ne!(outcome_after(case, gap), Outcome::Auto, "{case} after {gap} s");
        }
    }
}

#[test]
fn a_call_off_before_a_second_verse_queues_only_the_second() {
    for gap in [2, 11] {
        let said = "Romans 8:28, forget it, let's go to Romans 8:31.";
        assert_eq!(verses_after(said, gap), ["Romans 8:31"], "{said}");
    }
}

#[test]
fn a_full_stop_between_the_verse_and_a_call_off_is_a_card() {
    // "Never mind." said on its own after the verse is a clear call off.
    assert_all(
        &[
            "Turn to John 3:16. Never mind. Let's pray.",
            "Turn to John 3:16. Forget it. Let's pray.",
        ],
        &Outcome::Card,
    );
}

#[test]
fn every_clause_refusal_calls_off_a_verse_whatever_follows_it() {
    for refusal in CLAUSE_REFUSALS {
        for tail in [", let's pray.", ". Let's pray.", " let's pray."] {
            let joined = format!("Turn to John 3:16, {refusal}{tail}");
            assert_ne!(outcome(&joined), Outcome::Auto, "{joined}");
            let cut = joined.len() - "let's pray.".len();
            let split = format!("{} || {}", joined[..cut].trim_end(), &joined[cut..]);
            for gap in [2, 11] {
                assert_ne!(outcome_after(&split, gap), Outcome::Auto, "{split} after {gap} s");
            }
        }
    }
}

#[test]
fn a_refusal_phrase_with_an_object_is_talk_and_leaves_the_call_standing() {
    assert_all(
        &[
            "Read John 3:16, never mind the noise, let us read.",
            "Turn to John 3:16, never mind what people say, God loves you.",
            "Turn to John 3:16, and forget it not.",
            "Read John 3:16. Never mind what they say.",
            "Read Romans 8:28, never mind what they say about it.",
            "Read Philippians 4:6, be careful for nothing.",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn an_address_between_two_named_verses_leaves_both_queued() {
    for said in [
        "John 3:16, church, and Romans 5:8.",
        "John 3:16, Pastor, and Romans 5:8.",
        "Romans 5:8, beloved, and Romans 6:23.",
        "Romans 5:8, my people, Romans 6:23.",
        "Romans 5:8, my brothers and sisters, Romans 6:23.",
        "Romans 5:8, brothers and sisters, and Romans 6:23.",
        "Romans 5:8, ladies and gentlemen, Romans 6:23.",
    ] {
        assert_eq!(verses_after(said, 2).len(), 2, "{said}");
    }
    let said = "John 3:16, my brothers and sisters, and verse 17.";
    assert_eq!(verses_after(said, 2), ["John 3:16-17"]);
}

#[test]
fn a_spoken_word_between_two_verses_still_makes_the_first_a_card() {
    assert_eq!(verses_after("Romans 5:8, sit down, Romans 6:23.", 2), ["Romans 6:23"]);
}

#[test]
fn a_title_is_not_read_from_the_clause_after_a_call_off() {
    for gap in [2, 12] {
        let said = "Let us sing hymn 46, || never mind, the choir will sing first.";
        assert!(titles_after(said, gap).is_empty(), "{said} after {gap} s");
    }
}

#[test]
fn wrong_song_followed_by_a_title_is_a_correction_to_that_title() {
    let said = "Let's sing Amazing Grace, wrong song, Blessed Assurance.";
    assert_eq!(titles_after(said, 2), ["Blessed Assurance"]);
}

#[test]
fn a_question_about_a_verse_is_a_card_whoever_asks_it() {
    assert_all(
        &[
            "Who wrote Psalm 23 verse 1?",
            "How many of you know John 3:16?",
            "You know John 3:16?",
            "Who can tell me what John 3:16 says?",
            "Who knows John 3:16?",
            "Do you know John 3:16?",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_check_in_or_an_order_after_a_question_still_queues_the_verse() {
    assert_all(
        &[
            "Who has found John 3:16?",
            "Have you all found John 3:16?",
            "Is everyone at Romans 8:28?",
            "What does John 3:16 say? Let us read it.",
            "Who can read John 3:16?",
            "Who is ready to turn to John 3:16?",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_story_from_the_past_about_a_verse_is_a_card_but_an_order_in_a_story_queues() {
    assert_all(
        &[
            "When I was 16 I read John 3:16 for the first time.",
            "When we were in Kumasi we read John 3:16 together.",
            "I heard Romans 8:28 for the first time in prison.",
        ],
        &Outcome::Card,
    );
    assert_all(
        &[
            "Let's read John 3:16 for the first time together.",
            "When I was young, turn to John 3:16, my mother said.",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_time_word_inside_a_verse_quote_is_no_deferral() {
    assert_all(
        &[
            "Turn to 1 Corinthians 15:52, in a moment, in the twinkling of an eye.",
            "Revelation 22:6, things which must shortly be done.",
            "Turn to John 13:7, what I do thou knowest not now.",
            "Turn to Matthew 24:36, of that day and hour knoweth no man, not now.",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_time_word_that_ends_the_clause_after_a_verse_still_defers_it() {
    assert_all(
        &[
            "Read John 3:16, later.",
            "Read John 3:16, in a moment.",
            "Read John 3:16, not now, church.",
            "Read John 3:16, later, thank you.",
            "Read John 3:16, in a moment, let's pray first.",
            "We will read John 3:16 later.",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_refusal_after_an_address_never_releases_the_held_verse() {
    assert_all(
        &[
            "Turn to John 3:16, Deacon || not today",
            "Turn to John 3:16, Deacon || not now",
            "Turn to John 3:16, Brother Mensah || not today",
            "Turn to John 3:16, Deacon || never mind",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_call_off_followed_by_any_statement_is_a_card() {
    assert_all(
        &[
            "Turn to John 3:16, forget it, it is not important.",
            "Turn to John 3:16, forget it, it's okay.",
            "Turn to John 3:16, never mind, it is late.",
            "Turn to John 3:16, || forget it, it is not important.",
            "Turn to John 3:16, forget it, God is good.",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_call_off_in_an_earlier_sentence_leaves_the_next_cued_title() {
    for said in [
        "Never mind. Our next song is Amazing Grace.",
        "Wrong song. Please stand as we sing Blessed Assurance.",
    ] {
        assert_eq!(outcome(said), Outcome::Auto, "{said}");
    }
}

#[test]
fn a_question_asked_of_the_room_about_a_verse_is_a_card() {
    assert_all(&["Who in here knows John 3:16?"], &Outcome::Card);
}

#[test]
fn a_time_phrase_after_an_item_puts_it_off_whatever_follows() {
    assert_all(
        &[
            "Turn to John 3:16, next week, God willing.",
            "Turn to John 3:16, next Sunday, by God's grace.",
            "Turn to John 3:16, later, at the evening service.",
            "Turn to John 3:16, in a moment, after the announcements.",
            "Turn to John 3:16, in a moment, so get ready.",
            "Turn to John 3:16, later, but first the offering.",
            "Turn to John 3:16, next week, so come back.",
            "Turn to John 3:16, next week, prepare your hearts.",
            "Turn to John 3:16, next week, God willing, we will read it.",
            "Turn to John 3:16, next week we will study it.",
        ],
        &Outcome::Card,
    );
    // "first" reads as a cued title here, as it did before; only the verse is under test.
    let got = queued("Romans 8:28, in a moment, the choir will sing first.");
    assert!(got.iter().all(|name| !name.contains("verse_start")), "{got:?}");
}

#[test]
fn a_time_word_inside_the_quote_still_queues() {
    assert_all(
        &[
            "Turn to 1 Corinthians 15:52, in a moment, in the twinkling of an eye.",
            "Revelation 22:6, things which must shortly be done.",
            "Turn to John 13:7, what I do thou knowest not now.",
            "Turn to John 3:16, now.",
            "Turn to John 3:16, this morning.",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn after_or_when_something_happens_puts_the_reading_off() {
    assert_all(
        &[
            "Turn to John 3:16, after we pray.",
            "Turn to John 3:16, after the choir sings.",
            "Turn to John 3:16 after the choir sings.",
            "After we pray, we will read John 3:16.",
            "We'll read Isaiah 53:5 after the choir.",
            "Isaiah 53:5, we will read it after the choir sings.",
            "Hold on to Isaiah 53:5, we'll read it after the choir.",
            "We will read John 3:16 when the choir finishes.",
            "Romans 8:28, make we leave am for now.",
            "Turn to John 3:16 in a moment we will pray first",
        ],
        &Outcome::Card,
    );
}

#[test]
fn after_as_a_past_reference_or_with_this_still_queues() {
    assert_all(
        &[
            "Turn to John 3:16, after this we will pray.",
            "Turn to John 3:16, after we read it we will pray.",
            "Turn to John 3:16, after we have read it we will pray.",
            "Turn to John 3:16, after we read we will pray.",
            "Turn to John 3:16, after we read it, we will pray.",
            "Turn to John 3:16, after reading it we will pray.",
            "Turn to John 3:16, and after we read it we will pray.",
            "After this, turn to John 3:16.",
            "After we sing, turn to John 3:16.",
            "Let us turn to John 3:16, after that we pray.",
            "Turn to John 3:16, when you get there say amen.",
            "Romans 5:6, when we were yet without strength, in due time Christ died.",
        ],
        &Outcome::Auto,
    );
    assert_all(
        &["After the reading of John 3:16, let us pray.", "Who can quote John 3:16 for us?"],
        &Outcome::Card,
    );
}

#[test]
fn a_correction_naming_a_different_verse_with_but_fixes_to_it() {
    assert!(queues_verse("Turn to John 3:16, no, not 3:17 but 3:18.", 18));
}

#[test]
fn one_address_reader_holds_for_ladies_and_gentlemen_and_never_and_forget() {
    assert_all(
        &[
            "Turn to John 3:16, ladies and gentlemen, || we will not read it today.",
            "John 3:16, ladies and || gentlemen, we will not read it today.",
            "Turn to John 3:16, never || mind, let's pray.",
            "Turn to John 3:16, forget || it, let's pray.",
        ],
        &Outcome::Card,
    );
    assert_all(
        &[
            "Turn to John 3:16, ladies and gentlemen, and Romans 5:8.",
            "John 3:16, my dear brothers and sisters in Christ, and Romans 5:8.",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_refusal_that_opens_the_sentence_does_not_refuse_the_song_after_it() {
    for text in [
        "Forget it, the choir will sing Way Maker.",
        "Never mind, the choir will now sing Way Maker.",
    ] {
        assert_eq!(title_texts(text), vec!["Way Maker".to_string()], "{text}");
    }
}

#[test]
fn a_refusal_after_a_hymn_call_still_blocks_a_title_that_is_not_a_song() {
    for gap in [2, 12] {
        let t0 = Instant::now();
        let mut songs = SongSpotter::new();
        songs.spot_at("Let us sing hymn 46,", t0);
        let found = songs.spot_at(
            "never mind, the choir will sing first.",
            t0 + Duration::from_secs(gap),
        );
        assert!(!found.iter().any(|q| matches!(q, SongQuery::Title(_))), "gap {gap}: {found:?}");
    }
}

#[test]
fn a_time_word_then_a_speaker_clause_about_the_item_puts_it_off() {
    assert_all(
        &[
            "Turn to John 3:16, later we will read it.",
            "Turn to John 3:16, later we will come to it.",
            "Turn to John 3:16, shortly we will read it.",
            "John 3:16, later we will read it.",
        ],
        &Outcome::Card,
    );
    // With no "it" the clause is about the next item, or about something else.
    assert_all(
        &[
            "Turn to John 3:16, later the choir will sing.",
            "Turn to John 3:16, then later we will pray.",
            "Turn to John 3:16, Hymn 46 later, let us sing.",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn abeg_or_please_before_a_deferral_reads_like_an_address() {
    assert_all(
        &[
            "Turn to John 3:16, abeg, after the offering.",
            "Open John 3:16, abeg, after the offering.",
            "Turn to John 3:16, please, after the offering.",
            "Turn to John 3:16, church, after the offering.",
        ],
        &Outcome::Card,
    );
    assert_all(&["Turn to John 3:16, abeg, make una turn there."], &Outcome::Auto);
}

#[test]
fn a_leave_or_hold_verb_before_an_item_with_for_now_after_it_puts_it_off() {
    assert_all(
        &[
            "Leave John 3:16 for now.",
            "Let us leave John 3:16 for now.",
            "Hold on to John 3:16 for now.",
            "Make we leave John 3:16 for now.",
            "Romans 8:28, make we leave am for now.",
        ],
        &Outcome::Card,
    );
    assert_all(
        &[
            "Read John 3:16 for now.",
            "Drop everything and read John 3:16 for now.",
            "Stop talking and turn to John 3:16 for now.",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_verse_refused_by_name_before_but_is_never_the_one_queued() {
    for (text, verse) in [
        ("Turn to John 3:16, no, not 3:16 but 3:18.", 18),
        ("Turn to John 3:16, no, not 3:17 but rather 3:18.", 18),
        ("Turn to John 3:16, no, not 3:16 but rather 3:18.", 18),
    ] {
        assert!(queues_verse(text, verse), "{text}");
    }
    // A book turned down takes the reference before it, and Romans is the one said.
    let got = queued("Turn to John 3:16, no, not John but Romans 3:18.");
    assert_eq!(got.len(), 1, "{got:?}");
    assert!(got[0].contains("Romans") && got[0].contains("verse_start: 18"), "{got:?}");
    assert_eq!(queued("Turn to John 3:16, sorry, not John but Romans 3:18.").len(), 1);
    // The old one-fix forms still read as they did.
    assert!(queues_verse("Turn to John 3:16, no, not 3:16, 3:17.", 17));
    assert!(queues_verse("Turn to John 3:16, not 3:17.", 16));
}

#[test]
fn a_fix_put_off_afterwards_is_a_card() {
    assert_all(
        &[
            "Turn to John 3:16, no, not 3:17 but 3:18 next week.",
            "Turn to John 3:16, no, not 3:17 but rather 3:18 next week.",
        ],
        &Outcome::Card,
    );
}

#[test]
fn a_past_or_main_clause_after_or_when_is_no_deferral() {
    assert_all(
        &[
            "Turn to John 3:16, after the choir sang so beautifully this morning.",
            "After we prayed last week, many were healed, so turn to John 3:16.",
            "After we pray, God answers, so turn to John 3:16.",
            "Turn to John 3:16, after we prayed for him he was healed.",
            "Turn to John 3:16, when the church gathers God is there.",
        ],
        &Outcome::Auto,
    );
    assert_all(
        &[
            "Turn to John 3:16, after we pray",
            "Turn to John 3:16, after the choir sings",
            "After we pray, we will read John 3:16",
            "We will read John 3:16 when the choir finishes",
            "Turn to John 3:16, after the choir sings their special number",
            "Turn to John 3:16, after the choir has finished",
        ],
        &Outcome::Card,
    );
    // "not the song we planned" turns nothing down: the song words wait on events only.
    assert_all(
        &["Let us sing hymn 72, it is not the song we planned but the spirit leads"],
        &Outcome::Auto,
    );
}

#[test]
fn something_that_comes_first_puts_the_item_off() {
    assert_all(
        &[
            "Let us read Isaiah 40:31, but first",
            "Let us read Isaiah 40:31, but first let's pray",
            "Turn to John 3:16, but before we do, let us pray",
            "Turn to John 3:16, before that, let us pray",
            "Turn to John 3:16, once the choir is done",
            "Turn to John 3:16, as soon as the choir finishes",
            "Turn to John 3:16, when we come back",
            "Turn to John 3:16 after we sing",
            "Turn to John 3:16, in a bit",
        ],
        &Outcome::Card,
    );
    let joined = outcome_after("Let us read Isaiah 40:31, but first || let's pray", 11);
    assert_eq!(joined, Outcome::Card);
}

#[test]
fn service_parts_after_the_item_put_it_off_with_or_without_the() {
    assert_all(
        &[
            "Turn to John 3:16, after this song",
            "Turn to John 3:16, after the special number",
            "Turn to John 3:16, after the solo",
            "Turn to John 3:16, after the notices",
            "Turn to John 3:16, after the tithes",
            "Turn to John 3:16, after the Bible reading",
            "Turn to John 3:16, after offering",
        ],
        &Outcome::Card,
    );
    assert_all(
        &[
            "Turn to John 3:16, after this we will pray.",
            "Turn to John 3:16, after reading it we will pray.",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn a_leave_verb_after_the_item_still_puts_it_off_for_now() {
    assert_all(
        &["Romans 8:28, make we leave am for now.", "Romans 8:28, let's hold it for now."],
        &Outcome::Card,
    );
}

#[test]
fn first_next_later_and_together_are_no_song_title() {
    for text in [
        "The choir will sing first.",
        "Let us sing first, then we will read",
        "let us sing first",
        "let us sing next",
        "let us sing later",
        "let us sing again",
        "let us sing together",
    ] {
        assert!(title_texts(text).is_empty(), "{text}: {:?}", title_texts(text));
    }
}

/// The case as written, with a full stop at the end, and with its commas dropped. A fragment cut
/// off with no comma is not held, so a split case keeps its commas.
fn punctuated(case: &str, drop_commas: bool) -> Vec<String> {
    let mut all = vec![case.to_string(), format!("{case}.")];
    if drop_commas && !case.contains(" || ") {
        let bare = case.replace(',', "");
        all.extend([format!("{bare}."), bare]);
    }
    all
}

#[test]
fn a_refused_number_is_never_queued_and_the_one_said_in_its_place_is() {
    for (case, want) in [
        ("Turn to John 3:16, no, not 16 but 18", "John 3:18"),
        ("Turn to John 3:16, no, not 16, 18", "John 3:18"),
        ("Turn to John 3:16, sorry, not 16, verse 18", "John 3:18"),
        ("Turn to John 3:16, no, || not 16 but 18", "John 3:18"),
        ("Turn to John 3:16, || no, || not 16 but 18", "John 3:18"),
        ("Turn to John 3:16, || no, not 16 but 18", "John 3:18"),
        ("Turn to John 3:16, || not 16 but 18", "John 3:18"),
        ("Turn to John 3:16, no, not 3:17 but 3:18", "John 3:18"),
        ("Turn to John 3:16, no, not sixteen but eighteen", "John 3:18"),
        ("Make we read John 3:16, no be 3:16, na 3:18", "John 3:18"),
        ("Turn to John 3:16, no be 16, na 18", "John 3:18"),
    ] {
        for said in punctuated(case, false) {
            assert_eq!(verses_after(&said, 2), [want], "{said}");
        }
        // Without its commas it may only be a card, and never the refused verse.
        for said in punctuated(case, true) {
            assert!(!verses_after(&said, 2).contains(&"John 3:16".to_string()), "{said}");
        }
    }
}

#[test]
fn a_verse_refused_by_its_own_number_with_nothing_to_replace_it_is_a_card() {
    for case in [
        "Turn to John 3:16, no, not 3:16",
        "Turn to John 3:16, not 3:16",
        "Turn to John 3:16, || not 3:16",
        "Turn to John 3:16, no, || not 3:16",
    ] {
        for said in punctuated(case, true) {
            assert_eq!(outcome(&said), Outcome::Card, "{said}");
        }
    }
    // A "not" before a plain word keeps the item, as before.
    assert!(queues_verse("Turn to John 3:16, not 3:17.", 16));
    assert!(queues_verse("Turn to John 3:16, not John 3:17.", 16));
    assert_eq!(outcome("Turn to John 3:16, not it is by works"), Outcome::Auto);
}

#[test]
fn a_verse_set_aside_in_the_next_sentence_is_corrected() {
    for case in [
        "Turn to John 3:16. Not 3:16. 3:18",
        "Turn to John 3:16. Not 3:16 but 3:18",
        "Turn to John 3:16. No be 3:16. Na 3:18",
        "Turn to John 3:16. No be 3:16, na 3:18",
    ] {
        assert!(queues_verse(case, 18), "{case}");
        assert!(!queues_verse(case, 16), "{case}");
    }
    assert_ne!(outcome("Turn to John 3:16. Not 3:16."), Outcome::Auto);
    assert!(queues_verse("Turn to John 3:16. Not by works, but by grace.", 16));
}

#[test]
fn a_refused_book_is_never_queued_and_the_one_said_in_its_place_is() {
    for (case, want) in [
        ("Turn to John 3:16, no, not John, Romans 3:18", "Romans 3:18"),
        ("Turn to John 3:16, wait, not John, Romans 3:18", "Romans 3:18"),
        ("Turn to John 3:16, no, not John 3:16 but John 3:18", "John 3:18"),
        ("Turn to John 3:16, no, not John 3:16 but Romans 3:18", "Romans 3:18"),
        ("Turn to John 3:16, no be John, na Romans 3:18", "Romans 3:18"),
        ("Turn to John 3:16, abeg no be John, na Romans 3:18", "Romans 3:18"),
        ("Turn to John 3:16, not John 3:16, Romans 5:8", "Romans 5:8"),
    ] {
        for said in punctuated(case, false) {
            assert_eq!(verses_after(&said, 2), [want], "{said}");
        }
        for said in punctuated(case, true) {
            assert!(!verses_after(&said, 2).contains(&"John 3:16".to_string()), "{said}");
        }
    }
}

#[test]
fn a_refused_hymn_is_never_queued() {
    for case in [
        "Let us sing hymn 45, no, || not 45 but 46",
        "Let us sing hymn 45, no, || not 45",
        "Let us sing hymn 45, no, || not 45, 46",
        "Let us sing hymn 45, sorry, || not 45 but 46",
        "Let us sing hymn 45, no, not 45",
        "Let us sing hymn 45, no, not 45, 46",
    ] {
        for said in punctuated(case, true) {
            assert!(!queued(&said).contains(&"hymn 45".to_string()), "{said}: {:?}", queued(&said));
        }
    }
    for case in [
        "Let us sing hymn 45, no, not 45 but 46",
        "Let us sing hymn 45, sorry, not 45 but 46",
        "Let us sing hymn 45, not 45 but 46",
    ] {
        for said in punctuated(case, true) {
            assert_eq!(queued(&said), ["hymn 46"], "{said}");
        }
    }
    assert_eq!(queued("Hymn 72, not 72, 73"), ["hymn 73"]);
}

#[test]
fn a_deferral_opening_the_next_sentence_makes_the_item_a_card() {
    for case in [
        "Turn to John 3:16. But first, let us pray",
        "Turn to John 3:16. Before we do, let us pray",
        "Turn to John 3:16. Before that, a word of prayer",
        "We will read John 3:16. When we come back.",
        "Turn to John 3:16. Later.",
        "Turn to John 3:16. Not now.",
        "Turn to John 3:16. After the offering.",
    ] {
        for said in punctuated(case, true) {
            assert_eq!(outcome(&said), Outcome::Card, "{said}");
        }
    }
    for case in [
        "Turn to John 3:16. For God so loved the world",
        "Turn to John 3:16. Let us stand.",
    ] {
        assert_eq!(outcome(case), Outcome::Auto, "{case}");
    }
}

#[test]
fn before_and_when_a_speaker_put_the_reading_off_whatever_follows() {
    for case in [
        "Turn to John 3:16, before we do, let us pray",
        "Turn to John 3:16, but before we do that, let us pray",
        "Turn to John 3:16, but before we read it, let us pray",
        "Turn to John 3:16, but before we go into it, let us pray",
        "Turn to John 3:16, before that, let us pray",
        "Turn to John 3:16, before we do, || let us pray",
        "Turn to John 3:16, || before we do, let us pray",
        "Turn to John 3:16, when we come back from the break",
        "Turn to John 3:16, once we finish the offering",
        "Turn to John 3:16, when we finish the announcements",
        "Turn to John 3:16, once we are done praying",
        "Let us sing hymn 45 when we come back from the break",
    ] {
        for said in punctuated(case, true) {
            assert_eq!(outcome(&said), Outcome::Card, "{said}");
        }
    }
    // A quote that has a speaker and a be or have verb is no plan.
    assert_all(
        &[
            "Turn to John 3:16, when we were yet without strength",
            "Turn to John 3:16, when I was a child I read it",
            "Turn to John 3:16, once we have laid aside every weight",
            // Nor is the passage itself.
            "Turn to John 3:16, when we finish the chapter you will see why",
        ],
        &Outcome::Auto,
    );
}

#[test]
fn the_service_parts_and_events_after_the_item_put_it_off() {
    for case in [
        "Turn to John 3:16 after the altar call",
        "Turn to John 3:16 after the baby dedication",
        "Turn to John 3:16 after our short break",
        "Turn to John 3:16 after offertory",
        "Turn to John 3:16 after the testimonies",
        "Turn to John 3:16 after the video",
        "Turn to John 3:16, after the children go out",
        "When we come back, turn to John 3:16",
    ] {
        for said in punctuated(case, !case.starts_with("When")) {
            assert_eq!(outcome(&said), Outcome::Card, "{said}");
        }
    }
}

#[test]
fn an_ed_word_that_tells_of_nothing_past_is_no_past_talk_after_an_event() {
    for case in [
        "Turn to John 3:16 after the sermon beloved",
        "Turn to John 3:16 after the tithes indeed",
        "Turn to John 3:16 after the sermon, blessed",
    ] {
        assert_eq!(outcome(case), Outcome::Card, "{case}");
    }
    assert_eq!(outcome("Turn to John 3:16 after the sermon was blessed"), Outcome::Auto);
}

#[test]
fn after_an_event_reads_the_same_before_and_after_the_item() {
    // Before the item the plan is what it waits on, and after it the plan is its own.
    assert_eq!(outcome("After the sermon we will read John 3:16"), Outcome::Card);
    assert_eq!(outcome("Turn to John 3:16, after the sermon we will pray"), Outcome::Auto);
    assert_eq!(outcome("Turn to John 3:16 after the sermon we will pray"), Outcome::Card);
}

#[test]
fn coming_back_puts_the_item_off_whatever_follows() {
    for said in [
        "Turn to John 3:16. When we come back from lunch we will read it.",
        "Turn to John 3:16, when we come back we will read it together.",
        "Turn to John 3:16. Once we get back, we will read it.",
    ] {
        assert_eq!(outcome(said), Outcome::Card, "{said}");
    }
    assert_eq!(outcome("Turn to John 3:16. When we read it we see love."), Outcome::Auto);
}

#[test]
fn a_when_or_once_clause_opening_the_sentence_puts_the_item_off() {
    for said in [
        "When the choir finishes we will read John 3:16",
        "Once we finish the offering, we will read John 3:16",
        "When we are done praying, turn to John 3:16",
        "Once we get back from the break, we'll read Exodus 14:14",
        "When we come back from the break we'll read Exodus 14:14",
    ] {
        for said in punctuated(said, true) {
            assert_eq!(outcome(&said), Outcome::Card, "{said}");
        }
    }
    for said in [
        "When we read John 3:16 we see love",
        "Now turn to John 3:16",
        "Turn to John 3:16. When we read it we see love.",
    ] {
        assert_eq!(outcome(said), Outcome::Auto, "{said}");
    }
}

#[test]
fn a_story_told_with_when_is_a_card() {
    for said in [
        "I remember when Pastor read Romans 8:28 at my wedding",
        "I remember when we read Romans 8:28 together",
        "When Paul wrote Romans 8:28 he was in prison",
    ] {
        for said in punctuated(said, false) {
            assert_eq!(outcome(&said), Outcome::Card, "{said}");
        }
    }
}

#[test]
fn pidgin_na_is_read_whatever_its_case() {
    // A capital "Na" after a full stop reads as the lowercase one does, and is no Nahum.
    for said in [
        "Turn to John 3:16. No be 3:16. Na 3:18",
        "Turn to John 3:16, || No be 3:16, Na 3:18",
    ] {
        let found = verses_after(said, 2);
        assert_eq!(found, verses_after(&said.to_lowercase().replace("turn", "Turn"), 2), "{said}");
        assert!(!found.iter().any(|name| name.starts_with("Nahum")), "{said}: {found:?}");
    }
    assert_eq!(verses_after("Turn to John 3:16, || No be 3:16, Na 3:18", 2), ["John 3:18"]);
    assert_eq!(verses_after("Turn to John 3:16, || no be 3:16, na 3:18", 2), ["John 3:18"]);
    assert_eq!(verses_after("Read Nahum 1:7", 2), ["Nahum 1:7"]);
}

#[test]
fn a_plain_order_after_a_deferral_word_in_the_next_sentence_still_queues() {
    for said in [
        "Turn to John 3:16. But first, notice the word so",
        "Turn to John 3:16. But first, look at verse 15",
        "Turn to Hosea 6:1. When we come back to the Lord, he will heal us",
        "Read Luke 15:20. When we come back home to the Father",
        "Let's sing hymn 45. After that the youth will come",
        "Let's sing hymn 45. Later, we'll hear from the youth",
    ] {
        assert_eq!(outcome(said), Outcome::Auto, "{said}");
    }
    // The same orders, said across a pause.
    assert_eq!(outcome("Let's sing hymn 45. || Later, we'll hear from the youth"), Outcome::Auto);
    // A real deferral still holds it, and so does a "later" about anything.
    assert_eq!(outcome("Turn to John 3:16. Later in the chapter Jesus says"), Outcome::Card);
    assert_eq!(outcome("Turn to John 3:16. But first, let us pray"), Outcome::Card);
    assert_eq!(outcome("Turn to John 3:16. When we come back from lunch"), Outcome::Card);
}

#[test]
fn a_refusal_reads_alike_with_or_without_a_lead_or_address_word() {
    // No comma after "no".
    for gap in [2, 12] {
        let found = |fragments: &str| {
            let t0 = Instant::now();
            let mut songs = SongSpotter::new();
            let mut numbers = Vec::new();
            for (at, text) in fragments.split(" || ").enumerate() {
                let now = t0 + Duration::from_secs(gap * at as u64);
                for query in songs.spot_at(text, now) {
                    if let SongQuery::HymnNumber { number, .. } = query {
                        numbers.push(number);
                    }
                }
            }
            numbers
        };
        assert_eq!(found("Let us sing hymn 45, no || not 45 but 46"), [46], "gap {gap}");
        assert_eq!(found("Let us sing hymn 45, no, || not 45 but 46"), [46], "gap {gap}");
    }
    assert_eq!(verses_after("Turn to John 3:16, not 3:16, 3:18", 2), ["John 3:18"]);
    assert_eq!(verses_after("Turn to John 3:16, no be 3:16, na 3:18", 2), ["John 3:18"]);
    for said in ["Turn to John 3:16, church, not 3:17", "Turn to John 3:16, not 3:17"] {
        assert_eq!(outcome(said), Outcome::Auto, "{said}");
    }
}

#[test]
fn a_gospel_named_with_its_own_possessive_is_read() {
    for said in [
        "Saint John's gospel chapter three verse sixteen",
        "St John's gospel chapter 3 verse 16",
    ] {
        assert_eq!(outcome(said), Outcome::Auto, "{said}");
        assert_eq!(verses_after(said, 2), ["John 3:16"], "{said}");
    }
}

#[test]
fn a_refusal_in_the_next_fragment_sends_the_right_verse() {
    for said in [
        "Turn to John 3:16. || Not 3:16, 3:18",
        "Turn to John 3:16. || No, not 3:16, 3:18",
        "Turn to John 3:16. || No be 3:16, na 3:18",
        "Turn to John 3:16. || Sorry, 3:18",
    ] {
        assert_eq!(verses_after(said, 2), ["John 3:16", "John 3:18"], "{said}");
    }
    // A bare refusal with nothing after it sends nothing new.
    assert_eq!(verses_after("Turn to John 3:16. || Not 3:16.", 2), ["John 3:16"]);
}

#[test]
fn a_deferral_in_a_later_clause_about_something_else_leaves_the_hymn() {
    for said in [
        "Let us sing hymn 45, later on we will pray",
        "Let us sing hymn 45, later we will pray",
    ] {
        assert_eq!(outcome(said), Outcome::Auto, "{said}");
    }
    assert_eq!(outcome("Later in the service we will sing hymn 100"), Outcome::Card);
}

#[test]
fn a_bare_when_clause_before_an_order_does_not_put_it_off() {
    for said in ["When we sing hymn 72, all stand", "When we pray, let us remember John 3:16"] {
        assert_eq!(outcome(said), Outcome::Auto, "{said}");
    }
    for said in [
        "When we come back we will sing hymn 45",
        "When we read John 3:16 last week",
        "When we meet again, turn to John 3:16",
        "When we are done praying, turn to John 3:16",
        "When we leave, let us read John 3:16",
        "When we close, let us sing hymn 45",
        "When we arrive, turn to John 3:16",
        "When we return, turn to John 3:16",
    ] {
        assert_eq!(outcome(said), Outcome::Card, "{said}");
    }
}
