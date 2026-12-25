use std::time::Duration;

use super::take_backs::hedge_texts;
use super::titles::title_query;
use super::words::SNIPPET_MAX_CHARS;
use super::*;

/// Spots one fragment with a fresh spotter.
fn spot(text: &str) -> Vec<SongQuery> {
    SongSpotter::new().spot(text)
}

#[test]
fn multibyte_cue_does_not_panic_and_captures() {
    // ASCII-anchored offsets must keep slicing valid past multibyte text.
    let out = spot("ñññ let's sing Amazing Grace.");
    assert_eq!(
        out,
        vec![SongQuery::Title(TitleCandidate {
            text: "Amazing Grace".to_string(),
            cued: true,
            snippet: "ñññ let's sing Amazing Grace.".to_string(),
            whole: false,
            listed: false,
        })]
    );
}

#[test]
fn a_letter_that_lowercases_to_another_length_does_not_panic() {
    // "ẞ" lowercases to the shorter "ß", so an offset found in a lowercased copy lands one
    // byte early in the sentence, here inside the "é".
    for text in [
        "ẞ Great Is Thy Faithfulnessé will be the opening song.",
        "ẞ Rock of Agesé is our opening song.",
        "ẞ Rock of Agesé, let's sing.",
    ] {
        let _ = spot(text);
    }
}

#[test]
fn suppression_number_wins_over_title() {
    // "our opening hymn" is a cue and "hymn ... 86" is a number. Only the
    // number should come out, not a junk "is 86" title.
    let out = spot("our opening hymn is 86");
    assert_eq!(out.len(), 1);
    let SongQuery::HymnNumber { number, .. } = &out[0] else {
        panic!("expected HymnNumber, got {:?}", out[0]);
    };
    assert_eq!(*number, 86);
    assert!(
        !out.iter().any(|q| matches!(q, SongQuery::Title(_))),
        "no title candidate may survive when a number is present"
    );
}

fn numbers(text: &str) -> Vec<i32> {
    numbers_after(&mut SongSpotter::new(), text)
}

#[test]
fn a_spoken_pair_after_a_hymn_word_is_one_number() {
    assert_eq!(numbers("hymn two fifty."), [250]);
    assert_eq!(numbers("we will sing MHB two thirty."), [230]);
    assert_eq!(numbers("hymn one oh five"), [105]);
    assert_eq!(numbers("hymn two fifty people"), Vec::<i32>::new());
}

#[test]
fn hymnals_hymn_books_and_mhb_cue_a_number() {
    assert_eq!(numbers("turn in your hymnals to number 34"), [34]);
    assert_eq!(
        numbers("please open your hymn books at number seventy-seven"),
        [77]
    );
    assert_eq!(numbers("we shall sing MHB 145 together"), [145]);
}

fn run(steps: &[(&str, u64)]) -> Vec<Vec<SongQuery>> {
    let (mut spotter, start) = (SongSpotter::new(), Instant::now());
    steps
        .iter()
        .map(|(text, at)| spotter.spot_at(text, start + Duration::from_secs(*at)))
        .collect()
}

fn kinds(found: &[SongQuery]) -> Vec<(i32, bool)> {
    found
        .iter()
        .filter_map(|query| match query {
            SongQuery::HymnNumber { number, .. } => Some((*number, true)),
            SongQuery::HymnCard { number, .. } => Some((*number, false)),
            SongQuery::Title(_) | SongQuery::HymnCode { .. } => None,
        })
        .collect()
}

#[test]
fn a_hedged_number_is_a_card_until_the_next_fragment_decides() {
    let got = run(&[("Hymn 120, uh,", 0), ("let us pray", 4)]);
    assert_eq!(kinds(&got[0]), [(120, false)]);
    assert_eq!(kinds(&got[1]), [(120, true)]);
    // A second number says the first was a slip, so it stays a card.
    let got = run(&[("Hymn 120, uh,", 0), ("121", 3)]);
    assert_eq!(kinds(&got[0]), [(120, false)]);
    assert!(!kinds(&got[1]).contains(&(120, true)), "{got:?}");
    // A connector keeps both.
    let got = run(&[("Hymn 120, uh,", 0), ("then hymn 121", 3)]);
    assert!(kinds(&got[1]).contains(&(120, true)), "{got:?}");
    assert!(kinds(&got[1]).contains(&(121, true)), "{got:?}");
    // A bare number with a comma and no word after it waits too, like a verse does.
    assert_eq!(kinds(&run(&[("Hymn 120,", 0)])[0]), [(120, false)]);
}

/// How often to sing a hymn is no second number, and "one more time" is no wait.
#[test]
fn a_hymn_asked_for_once_more_is_sure() {
    for said in [
        "Sing hymn 72 one more time.",
        "Sing hymn 72, one more time.",
        "Turn to hymn 72 one more time, church.",
        "Sing hymn 72 one last time.",
        "Sing hymn 72 two times.",
        "Hymn 72, two more times.",
    ] {
        assert_eq!(kinds(&run(&[(said, 0)])[0]), [(72, true)], "{said}");
    }
    let wait = kinds(&run(&[("Sing hymn 72. Give me a little more time.", 0)])[0]);
    assert_eq!(wait, [(72, false)]);
    assert_eq!(kinds(&run(&[("Sing hymn 72 one by one.", 0)])[0]), []);
}

#[test]
fn a_no_across_the_break_keeps_a_held_number_a_card() {
    for later in ["go sing am", "dey sing am today"] {
        let got = run(&[("Hymn 72, we no", 0), (later, 3)]);
        assert!(
            !kinds(&got.concat()).contains(&(72, true)),
            "{later}: {got:?}"
        );
    }
    let got = run(&[("Hymn 72, uh,", 0), ("let us stand", 3)]);
    assert_eq!(kinds(&got[1]), [(72, true)], "{got:?}");
}

fn after_quiet(held: &[(&str, u64)], tick: u64) -> Vec<SongQuery> {
    let (mut spotter, start) = (SongSpotter::new(), Instant::now());
    for (text, at) in held {
        spotter.spot_at(text, start + Duration::from_secs(*at));
    }
    spotter.release_held(start + Duration::from_secs(tick))
}

#[test]
fn a_held_number_is_released_when_time_passes_with_no_fragment() {
    for said in [
        "Hymn 450, church",
        "Hymn number four hundred and fifty",
        "Hymn 300",
        "Let us sing hymn 4, brothers and sisters",
    ] {
        let next = run(&[(said, 0), ("let us pray", 9)]);
        assert!(after_quiet(&[(said, 0)], 5).is_empty(), "{said}");
        let late = after_quiet(&[(said, 0)], 11);
        assert_eq!(
            kinds(&late).iter().filter(|(_, auto)| *auto).count(),
            1,
            "{said}"
        );
        assert_eq!(late, next[1], "{said}");
        assert_eq!(after_quiet(&[(said, 0)], 18), late, "{said}");
        assert!(after_quiet(&[(said, 0)], 25).is_empty(), "{said}");
    }
}

#[test]
fn a_held_title_is_released_when_time_passes_with_no_fragment() {
    let late = after_quiet(&[("Let's sing Amazing Grace, brothers and sisters", 0)], 11);
    assert!(
        late.iter()
            .any(|q| matches!(q, SongQuery::Title(t) if t.cued)),
        "{late:?}"
    );
    let said = [("Let's sing Amazing Grace, brothers and sisters", 0)];
    assert!(after_quiet(&said, 5).is_empty());
}

#[test]
fn a_hymn_held_by_an_open_refusal_or_correction_is_not_released_by_time() {
    for said in [
        "Hymn 45, not",
        "Hymn 45, sorry, hymn",
        "Hymn 45, I mean",
        "Hymn 45, no,",
    ] {
        for tick in [5, 11, 30] {
            let got = after_quiet(&[(said, 0)], tick);
            assert!(
                !kinds(&got).iter().any(|(_, auto)| *auto),
                "{said} {tick}: {got:?}"
            );
        }
    }
}

#[test]
fn a_held_hymn_is_released_by_time_once_and_not_after_a_long_gap() {
    let (mut spotter, start) = (SongSpotter::new(), Instant::now());
    spotter.spot_at("Hymn 450, church", start);
    assert_eq!(
        spotter.release_held(start + Duration::from_secs(11)).len(),
        1
    );
    assert!(spotter
        .release_held(start + Duration::from_secs(12))
        .is_empty());
    assert!(after_quiet(&[("Hymn 450, church", 0)], 25).is_empty());
}

#[test]
fn a_hymn_held_by_repeated_connectors_ends_a_window_after_it_began() {
    let auto = |at| kinds(&run(&[("Hymn 300, and", 0), ("and", 6), ("let us pray", at)])[2]);
    assert!(auto(9).contains(&(300, true)));
    assert!(!auto(12).contains(&(300, true)), "{:?}", auto(12));
    // A bare "and" is still open when time passes, so it stays a card.
    assert!(after_quiet(&[("Hymn 300, and", 0), ("and", 6)], 11).is_empty());
}

#[test]
fn a_next_fragment_decides_a_held_number_until_it_is_too_old() {
    for (at, queued) in [(9, true), (11, true), (18, true), (25, false)] {
        let got = run(&[("Hymn 120, uh,", 0), ("let us pray", at)]);
        assert_eq!(
            kinds(&got[1]).contains(&(120, true)),
            queued,
            "{at}: {got:?}"
        );
    }
}

#[test]
fn a_hymn_number_in_the_past_tense_is_a_card() {
    for said in [
        "Hymn 72 we sang last week was beautiful",
        "Hymn 72 we sung last Sunday",
    ] {
        assert_eq!(kinds(&run(&[(said, 0)])[0]), [(72, false)], "{said}");
    }
    assert!(!kinds(&run(&[("Hymn 72 was sung last Sunday", 0)])[0]).contains(&(72, true)));
    assert_eq!(
        kinds(&run(&[("Hymn 72 let us sing it", 0)])[0]),
        [(72, true)]
    );
}

#[test]
fn titles_do_not_run_across_a_break() {
    let titles = |text: &str| -> Vec<(String, bool)> {
        spot(text)
            .into_iter()
            .filter_map(|query| match query {
                SongQuery::Title(title) => Some((title.text, title.cued)),
                _ => None,
            })
            .collect()
    };
    assert_eq!(
        titles("Let's sing Amazing Grace and then Blessed Assurance"),
        [
            ("Amazing Grace".into(), true),
            ("Blessed Assurance".into(), false)
        ]
    );
    for said in [
        "Let's sing Amazing Grace my friends Blessed Assurance.",
        "Let's sing Amazing Grace, Blessed Assurance.",
        "Let's sing Amazing Grace - um,",
        "Let's sing Amazing Grace — um,",
        "Let's sing Amazing Grace brethren How Great Thou Art",
    ] {
        let got = titles(said);
        assert!(got.iter().all(|(_, cued)| !cued), "{said}: {got:?}");
    }
    let saints = titles("Let us sing For All the Saints.");
    assert_eq!(saints, [("For All the Saints".into(), true)]);
}

#[test]
fn a_hymn_sung_last_week_is_not_cued() {
    assert_eq!(numbers("last week we sang hymn 220"), Vec::<i32>::new());
}

#[test]
fn sing_to_him_with_a_number_is_not_a_hymn() {
    assert_eq!(numbers("let's sing to him 5"), Vec::<i32>::new());
}

#[test]
fn a_number_split_across_fragments_waits_for_the_rest() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    assert_eq!(s.spot_at("let us sing hymn", t0), vec![]);
    assert_eq!(s.spot_at("four", t0 + Duration::from_secs(2)), vec![]);
    assert_eq!(
        s.spot_at("hundred and six", t0 + Duration::from_secs(4)),
        vec![SongQuery::HymnNumber {
            number: 406,
            snippet: "let us sing hymn".to_string(),
        }]
    );
    let mut s = SongSpotter::new();
    s.spot_at("let us sing hymn", t0);
    s.spot_at("four", t0 + Duration::from_secs(2));
    assert_eq!(
        s.spot_at("and then we stand", t0 + Duration::from_secs(4)),
        vec![SongQuery::HymnNumber {
            number: 4,
            snippet: "let us sing hymn".to_string(),
        }]
    );
}

#[test]
fn a_book_after_a_hymnal_cue_is_not_a_number_or_title() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    s.spot_at("let's turn to the hymnal", t0);
    assert_eq!(
        s.spot_at("2 Corinthians 5:17", t0 + Duration::from_secs(1)),
        vec![]
    );
    let mut s = SongSpotter::new();
    s.spot_at("open your hymnal", t0);
    assert_eq!(
        s.spot_at("and then we pray", t0 + Duration::from_secs(1)),
        vec![]
    );
}

#[test]
fn hymn_words_after_a_singing_cue_are_not_a_title() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    assert_eq!(s.spot_at("let us sing hymn number", t0), vec![]);
    assert_eq!(
        s.spot_at("145", t0 + Duration::from_secs(1)),
        vec![SongQuery::HymnNumber {
            number: 145,
            snippet: "let us sing hymn number".to_string(),
        }]
    );
}

#[test]
fn a_pause_keeps_a_title_hold() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    s.spot_at("please stand and sing", t0);
    assert_eq!(s.spot_at("um", t0 + Duration::from_secs(1)), vec![]);
    assert_eq!(
        s.spot_at("It is well with my soul.", t0 + Duration::from_secs(2)),
        vec![title_query(
            "It is well with my soul".to_string(),
            true,
            "please stand and sing".to_string()
        )]
    );
}

fn title(text: &str) -> Option<String> {
    spot(text).into_iter().find_map(|query| match query {
        SongQuery::Title(title) => Some(title.text),
        SongQuery::HymnNumber { .. } | SongQuery::HymnCard { .. } | SongQuery::HymnCode { .. } => {
            None
        }
    })
}

#[test]
fn common_ways_into_a_song_cue_its_title() {
    for (said, expected) in [
        ("our next song is How Great Thou Art", "How Great Thou Art"),
        ("we'll close with Blessed Assurance", "Blessed Assurance"),
        (
            "let us rise and sing Great Is Thy Faithfulness",
            "Great Is Thy Faithfulness",
        ),
        (
            "the choir will now sing Nothing But the Blood",
            "Nothing But the Blood",
        ),
        ("we're going to sing Way Maker this morning", "Way Maker"),
        (
            "let us sing What a Friend We Have in Jesus",
            "What a Friend We Have in Jesus",
        ),
    ] {
        assert_eq!(title(said).as_deref(), Some(expected), "{said}");
    }
    assert_eq!(
        title("our hymn of the day is Abide with Me"),
        Some("Abide with Me".into())
    );
    assert_eq!(title("and we will sing the first verse"), None);
    assert_eq!(title("let's sing the chorus again"), None);
    assert_eq!(title("worship team, lead us in worship"), None);
    assert_eq!(title("we'll close with prayer"), None);
}

#[test]
fn punctuation_stops_title_window() {
    let out = spot("let's sing Amazing Grace. Then we pray");
    assert_eq!(
        out,
        vec![SongQuery::Title(TitleCandidate {
            text: "Amazing Grace".to_string(),
            cued: true,
            snippet: "let's sing Amazing Grace. Then we pray".to_string(),
            whole: false,
            listed: false,
        })]
    );
}

#[test]
fn eight_word_cap_on_title() {
    // No stop punctuation or trailing stopword in the first eight words.
    let out = spot("let's sing the old rugged cross of calvary mountain high above the town");
    let SongQuery::Title(t) = &out[0] else {
        panic!("expected Title, got {:?}", out[0]);
    };
    assert_eq!(t.text, "the old rugged cross of calvary mountain high");
}

#[test]
fn snippet_is_char_boundary_safe_when_capped() {
    // A long multibyte fragment must not panic when the snippet is capped.
    let long = format!("let's sing {}", "é".repeat(200));
    let out = SongSpotter::new().spot(&long);
    // The title is one long word of "é" characters, which passes.
    assert!(matches!(out.first(), Some(SongQuery::Title(_))));
    if let Some(SongQuery::Title(t)) = out.first() {
        assert!(t.snippet.chars().count() <= SNIPPET_MAX_CHARS);
    }
}

#[test]
fn overlapping_cues_do_not_double_emit() {
    // "we stand and sing" and "stand and sing" both match; one title only.
    let out = spot("we stand and sing Holy Holy Holy.");
    assert_eq!(
        out,
        vec![SongQuery::Title(TitleCandidate {
            text: "Holy Holy Holy".to_string(),
            cued: true,
            snippet: "we stand and sing Holy Holy Holy.".to_string(),
            whole: false,
            listed: false,
        })]
    );
}

/// The cues read a title the hymnals lack, so the installed title or first line in the
/// same words is meant. A call to sing makes the title sure, never a first line or a slip.
#[test]
fn an_installed_title_takes_the_place_of_a_title_the_hymnals_lack() {
    let index = Arc::new(
        TitleIndex::new([
            "Lead Me to Calvary",
            "Lead Them, My God, to Thee",
            "Hover O'er Me, Holy Spirit",
        ])
        .with_openings([("", "King of my life, I crown thee now,")]),
    );
    let heard = |fragments: &[&str]| {
        let mut s = SongSpotter::new();
        s.set_titles(index.clone());
        let t0 = Instant::now();
        let mut out = Vec::new();
        for (at, text) in fragments.iter().enumerate() {
            out = s.spot_at(text, t0 + Duration::from_secs(2 * at as u64));
        }
        out.iter()
            .map(|q| match q {
                SongQuery::Title(t) => format!("{}{}", t.text, if t.cued { "" } else { "?" }),
                other => format!("{other:?}"),
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(
        heard(&["Let us sing King Of My Life, I Crown Thee Now."]),
        ["King of my life, I crown thee now?"]
    );
    assert_eq!(
        heard(&["let us sing king of my life, i crown thee now."]),
        ["King of my life, I crown thee now?"]
    );
    assert_eq!(
        heard(&["Our closing hymn is Lead them, my", "God, to thee."]),
        ["Lead Them, My God, to Thee"]
    );
    assert_eq!(
        heard(&["Let us sing Hover Over Me, Holy Spirit."]),
        ["Hover O'er Me, Holy Spirit?"]
    );
    assert_eq!(
        heard(&["Hover over", "me, Holy Spirit."]),
        ["Hover O'er Me, Holy Spirit?"]
    );
}

/// Each hymnal numbers its hymns its own way, so the title said beside a number goes with it.
#[test]
fn an_installed_title_beside_a_hymn_number_is_heard_with_it() {
    let index = Arc::new(TitleIndex::new(["Amazing Grace", "Praise the Lord"]));
    let heard = |text: &str| {
        let mut s = SongSpotter::new();
        s.set_titles(index.clone());
        s.spot(text)
            .iter()
            .map(|q| match q {
                SongQuery::HymnNumber { number, .. } => number.to_string(),
                SongQuery::Title(t) => format!("{}{}", t.text, if t.cued { "" } else { "?" }),
                other => format!("{other:?}"),
            })
            .collect::<Vec<_>>()
            .join(" + ")
    };
    for (said, meant) in [
        ("Hymn number fourteen, amazing grace.", "14 + Amazing Grace?"),
        ("Hymn 14, that's Amazing Grace.", "14 + Amazing Grace?"),
        ("Amazing Grace, hymn number 14.", "14 + Amazing Grace?"),
        // Already read as a title, so it keeps its place and stays as sure as it was.
        ("Let's sing Amazing Grace, hymn 14.", "Amazing Grace + 14"),
        ("Hymn 14, not Amazing Grace.", "14"),
        ("Hymn 14, amazing grace is ours in Christ.", "14"),
        ("Hymn 14. Praise the Lord!", "14"),
        // It goes with the other number, not with the hymn.
        ("Hymn 14, and on page 20, Amazing Grace.", "14"),
        ("Hymn 20, Amazing Grace, sorry, hymn 14.", "14"),
        ("Amazing Grace, that's number 20, sorry, hymn 14.", "14"),
    ] {
        assert_eq!(heard(said), meant, "{said}");
    }
}

/// What each fragment gives, as "107", "107?" for a card, "Title" or "Title?".
fn heard_each(index: Option<&Arc<TitleIndex>>, fragments: &[&str]) -> Vec<Vec<String>> {
    let mut spotter = SongSpotter::new();
    if let Some(index) = index {
        spotter.set_titles(index.clone());
    }
    let start = Instant::now();
    let steps = fragments.iter().enumerate();
    steps
        .map(|(at, text)| {
            let found = spotter.spot_at(text, start + Duration::from_secs(2 * at as u64));
            found
                .iter()
                .map(|query| match query {
                    SongQuery::HymnNumber { number, .. } => number.to_string(),
                    SongQuery::HymnCard { number, .. } => format!("{number}?"),
                    SongQuery::Title(title) => format!("{}{}", title.text, if title.cued { "" } else { "?" }),
                    SongQuery::HymnCode { code, .. } => format!("{code:?}"),
                })
                .collect()
        })
        .collect()
}

#[test]
fn a_title_written_with_o_is_heard_written_with_oh() {
    let index = Arc::new(TitleIndex::new(["O Come, All Ye Faithful", "O for a Thousand Tongues to Sing"]));
    let heard = |text: &str| heard_each(Some(&index), &[text]).remove(0);
    for said in [
        "Let us sing Oh, come, all ye faithful.",
        "Let us sing O come, all ye faithful.",
        "Let us sing Oh Come, All Ye Faithful.",
    ] {
        assert_eq!(heard(said), ["O Come, All Ye Faithful"], "{said}");
    }
    for said in ["Oh, come, all ye faithful.", "Oh, come, oh, ye faithful.", "Come, all ye faithful."] {
        assert_eq!(heard(said), ["O Come, All Ye Faithful?"], "{said}");
    }
    for talk in ["Oh, come on.", "Oh, come, let us go.", "Oh, for a cup of tea.", "Come, you who are weary."] {
        assert_eq!(heard(talk), Vec::<String>::new(), "{talk}");
    }
}

#[test]
fn a_hymn_said_to_come_from_a_number_is_that_number() {
    for said in [
        "Our opening hymn is from number 107.",
        "Our opening hymn is taken from number 107.",
        "We are taking our opening hymn from number one oh seven.",
        "We are taking our opening hymn from 107.",
        "Let us sing from number 107.",
    ] {
        assert_eq!(heard_each(None, &[said]), [["107"]], "{said}");
    }
    for (lead, number) in [
        ("Our opening hymn is taken from", "number 107."),
        ("Our opening hymn is taken from", "107."),
        ("Our opening hymn comes", "from number 107."),
    ] {
        assert_eq!(heard_each(None, &[lead, number]).concat(), ["107"], "{lead} | {number}");
    }
    for talk in ["This is a hymn from 200 years ago.", "A hymn from 1779.", "He read from number 4 on the list."] {
        assert_eq!(heard_each(None, &[talk]).concat(), Vec::<String>::new(), "{talk}");
    }
}

#[test]
fn a_zero_heard_as_or_is_a_card_until_the_number_is_said_plainly() {
    assert_eq!(heard_each(None, &["Hymn number one or seven."]), [["107?"]]);
    let (lead, or) = ("I'm taking our opening hymn from", "what's... Number one or seven.");
    assert_eq!(heard_each(None, &[lead, or, "107."]).concat(), ["107?", "107"]);
    // A real choice names neither, and never the first of the two.
    for choice in ["Hymn number one or two.", "Hymn 45 or 46."] {
        assert_eq!(heard_each(None, &[choice]).concat(), Vec::<String>::new(), "{choice}");
    }
}

#[test]
fn a_hymn_word_heard_as_here_makes_only_a_card() {
    assert_eq!(heard_each(None, &["Our opening here is number 107."]).concat(), ["107?"]);
    assert_eq!(heard_each(None, &["I'm taking our opening here from", "number 107."]).concat(), ["107?"]);
    // A hymn word said since then is no guess.
    let named = ["I'm taking our opening here from", "Hymn number 107."];
    assert_eq!(heard_each(None, &named).concat(), ["107"]);
    for talk in [&["The opening here is number one priority."][..], &["We are opening here from", "9 to 5."]] {
        assert_eq!(heard_each(None, talk).concat(), Vec::<String>::new(), "{talk:?}");
    }
}

#[test]
fn an_installed_title_is_heard_with_no_cue_and_answers_a_waiting_hymn_word() {
    let titles = [
        "Lift High the Cross",
        "Blessed Assurance",
        "It Is Well With My Soul",
    ];
    let index = Arc::new(TitleIndex::new(titles));
    let heard = |fragments: &[&str]| {
        let mut s = SongSpotter::new();
        s.set_titles(index.clone());
        let t0 = Instant::now();
        let mut out = Vec::new();
        for (at, text) in fragments.iter().enumerate() {
            out = s.spot_at(text, t0 + Duration::from_secs(2 * at as u64));
        }
        (
            out.iter()
                .map(|q| match q {
                    SongQuery::Title(t) => {
                        format!("{}{}", t.text, if t.cued { "" } else { "?" })
                    }
                    other => format!("{other:?}"),
                })
                .collect::<Vec<_>>(),
            s.pending.is_some(),
        )
    };
    assert_eq!(
        heard(&["Processional hymn, Lift High the Cross."]),
        (vec!["Lift High the Cross".into()], false)
    );
    assert_eq!(
        heard(&["The choir will now sing.", "Blessed Assurance."]),
        (vec!["Blessed Assurance".into()], false)
    );
    // Part of a longer name, talk about the past or a question: nothing.
    assert_eq!(
        heard(&["Then Blessed Assurance Comes Home, a novel."]).0,
        Vec::<String>::new()
    );
    assert_eq!(
        heard(&["We sang It Is Well With My Soul at her funeral."]).0,
        Vec::<String>::new()
    );
    assert_eq!(
        heard(&["Can it be well with my soul tonight?"]).0,
        Vec::<String>::new()
    );
}

#[test]
fn talk_that_only_sounds_like_a_title_leaves_a_call_waiting_for_its_number() {
    let index = Arc::new(TitleIndex::new(["Great Is Thy Faithfulness"]));
    let after = |said: &str| {
        let mut s = SongSpotter::new();
        s.set_titles(index.clone());
        let t0 = Instant::now();
        let first = s.spot_at(said, t0);
        (first, s.spot_at("107.", t0 + Duration::from_secs(1)))
    };
    for said in [
        "I tell you great is the faithfulness, brethren. Let us sing the hymn",
        "I tell you great is the faithfulness, brethren. Our opening hymn is",
    ] {
        let (row, number) = after(said);
        assert!(matches!(&row[..], [SongQuery::Title(title)] if title.listed), "{row:?}");
        assert!(matches!(number[..], [SongQuery::HymnNumber { number: 107, .. }]), "{said}: {number:?}");
    }
}

#[test]
fn a_hymnal_named_alone_goes_with_the_number_next() {
    let key = |s: &SongSpotter| s.named_hymnal().map(|named| named.key.into_owned());
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    assert_eq!(s.spot_at("Our Methodist hymnal.", t0), vec![]);
    let out = s.spot_at("Hymn 820.", t0 + Duration::from_secs(2));
    assert!(
        matches!(out[..], [SongQuery::HymnNumber { number: 820, .. }]),
        "{out:?}"
    );
    assert_eq!(key(&s).as_deref(), Some("mhb"));
    // A hymnal named this time wins, and the one named before lasts one call.
    s.spot_at("Our Methodist hymnal.", t0 + Duration::from_secs(4));
    s.spot_at("Sankey hymn 12.", t0 + Duration::from_secs(6));
    assert_eq!(key(&s).as_deref(), Some("sankey"));
    s.spot_at("Hymn 13.", t0 + Duration::from_secs(8));
    assert_eq!(key(&s), None);
    // Long after, the hymn word no longer waits, and its hymnal goes with it.
    s.spot_at("Our Methodist hymnal.", t0 + Duration::from_secs(10));
    s.spot_at("Hymn 14.", t0 + Duration::from_secs(40));
    assert_eq!(key(&s), None);
}

#[test]
fn a_church_twi_book_named_before_its_number_cues_it() {
    for (text, want) in [
        ("PCG Twi 12, let us sing.", "pcg-twi"),
        ("SDA Twi 41.", "sda-twi"),
    ] {
        let mut s = SongSpotter::new();
        let out = s.spot(text);
        assert!(
            matches!(out[..], [SongQuery::HymnNumber { .. }]),
            "{text}: {out:?}"
        );
        assert_eq!(
            s.named_hymnal()
                .map(|named| named.key.into_owned())
                .as_deref(),
            Some(want),
            "{text}"
        );
    }
}

#[test]
fn hymnal_word_also_triggers_number() {
    let out = spot("from the hymnal 415");
    assert_eq!(out.len(), 1);
    assert!(matches!(out[0], SongQuery::HymnNumber { number: 415, .. }));
}

#[test]
fn a_hymnal_named_by_its_letters_cues_the_number() {
    let key = |s: &SongSpotter| s.named_hymnal().map(|named| named.key.into_owned());
    for (text, number, hymnal) in [
        ("Turn to NCH 45.", 45, "nch"),
        ("Ancient and Modern 165.", 165, "ancient-and-modern"),
    ] {
        let mut s = SongSpotter::new();
        assert_eq!(numbers_after(&mut s, text), [number], "{text}");
        assert_eq!(key(&s).as_deref(), Some(hymnal), "{text}");
    }
}

// Holding a hymn word across fragments.

#[test]
fn pending_hold_completes_on_next_fragment() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    let f0 = s.spot_at("please open to hymn", t0);
    assert_eq!(f0, vec![], "no number yet");
    assert!(s.pending.is_some(), "pending should be armed");
    let f1 = s.spot_at("43", t0 + Duration::from_secs(2));
    assert_eq!(
        f1,
        vec![SongQuery::HymnNumber {
            number: 43,
            snippet: "please open to hymn".to_string(),
        }]
    );
    assert!(
        s.pending.is_none(),
        "pending should be disarmed after completion"
    );
}

#[test]
fn pending_hold_with_spoken_number() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    let f0 = s.spot_at("our opening hymn is", t0);
    assert_eq!(f0, vec![]);
    let f1 = s.spot_at("number two hundred and fifty.", t0 + Duration::from_secs(3));
    assert_eq!(
        f1,
        vec![SongQuery::HymnNumber {
            number: 250,
            snippet: "our opening hymn is".to_string(),
        }]
    );
}

#[test]
fn pending_hold_ttl_expiry_fires_nothing() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    s.spot_at("please open to hymn", t0);
    assert!(s.pending.is_some());
    let expired = t0 + PENDING_HYMN_TTL + Duration::from_secs(1);
    let result = s.spot_at("43", expired);
    assert_eq!(result, vec![], "TTL expired, so no hymn number is emitted");
    assert!(s.pending.is_none());
}

#[test]
fn pending_hold_within_ttl_fires() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    s.spot_at("please open to hymn", t0);
    // 19 seconds is inside the 20 second TTL, but past the hold window, so a card.
    let result = s.spot_at("43", t0 + Duration::from_secs(19));
    assert_eq!(
        result,
        vec![SongQuery::HymnCard {
            number: 43,
            snippet: "please open to hymn".to_string(),
        }]
    );
}

#[test]
fn pending_hold_disarmed_by_unit_noun() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    s.spot_at("please turn to the hymn", t0);
    assert!(s.pending.is_some());
    let result = s.spot_at("43 people came forward", t0 + Duration::from_secs(1));
    assert_eq!(result, vec![], "unit noun must reject completion");
    assert!(s.pending.is_none(), "disarmed after failed completion");
}

#[test]
fn pending_hold_not_armed_without_hymn_word() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    s.spot_at("open the door", t0);
    assert!(s.pending.is_none(), "no hymn word, so pending must not arm");
    let result = s.spot_at("43", t0 + Duration::from_secs(1));
    assert_eq!(
        result,
        vec![],
        "no pending hold, so a bare number is ignored"
    );
}

#[test]
fn pending_hold_rearmed_on_new_hymn_word() {
    // A second hymn word with no number re-arms the hold with a new
    // timestamp, so the snippet comes from the second fragment.
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    s.spot_at("open to hymn", t0);
    s.spot_at("now the next hymn", t0 + Duration::from_secs(1));
    assert!(s.pending.is_some());
    let result = s.spot_at("86", t0 + Duration::from_secs(2));
    assert_eq!(
        result[0],
        SongQuery::HymnNumber {
            number: 86,
            snippet: "now the next hymn".to_string(),
        }
    );
}

// "him" and "hem" after a cue verb.

#[test]
fn open_to_him_is_licensed() {
    let out = spot("let us open to him 51");
    assert_eq!(
        out,
        vec![SongQuery::HymnNumber {
            number: 51,
            snippet: "let us open to him 51".to_string(),
        }]
    );
}

#[test]
fn turn_to_hem_is_licensed() {
    let out = spot("turn to hem 21");
    assert_eq!(
        out,
        vec![SongQuery::HymnNumber {
            number: 21,
            snippet: "turn to hem 21".to_string(),
        }]
    );
}

#[test]
fn sing_him_is_licensed() {
    let out = spot("let us sing him 40.");
    assert_eq!(
        out,
        vec![SongQuery::HymnNumber {
            number: 40,
            snippet: "let us sing him 40.".to_string(),
        }]
    );
}

#[test]
fn unlicensed_him_with_unit_noun_rejected() {
    // No cue verb, and "times" is a unit noun.
    let out = spot("I said to him 50 times");
    assert_eq!(
        out,
        vec![],
        "unlicensed him + unit noun must produce nothing"
    );
}

#[test]
fn unlicensed_him_with_number_rejected() {
    let out = spot("I gave it to him 20 dollars");
    assert_eq!(out, vec![]);
}

#[test]
fn him_without_cue_verb_in_window_rejected() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    let f0 = s.spot_at("she walked up to him", t0);
    assert_eq!(f0, vec![]);
    assert!(s.pending.is_none(), "unlicensed him must not arm pending");
    let f1 = s.spot_at("40", t0 + Duration::from_secs(1));
    assert_eq!(f1, vec![]);
}

#[test]
fn sing_to_him_a_new_song_no_number() {
    // "sing" licenses "him", but no number follows.
    let out = spot("sing to him a new song");
    assert_eq!(out, vec![]);
}

#[test]
fn cue_licensed_him_then_pending_number() {
    let mut s = SongSpotter::new();
    let t0 = Instant::now();
    let f0 = s.spot_at("open to him", t0);
    assert_eq!(f0, vec![]);
    assert!(s.pending.is_some(), "licensed him must arm pending");
    let f1 = s.spot_at("51", t0 + Duration::from_secs(2));
    assert_eq!(
        f1,
        vec![SongQuery::HymnNumber {
            number: 51,
            snippet: "open to him".to_string(),
        }]
    );
}

fn titles(fragments: &[&str]) -> Vec<String> {
    let mut spotter = SongSpotter::new();
    fragments
        .iter()
        .flat_map(|text| spotter.spot(text))
        .filter_map(|query| match query {
            SongQuery::Title(title) => Some(title.text),
            SongQuery::HymnNumber { .. }
            | SongQuery::HymnCard { .. }
            | SongQuery::HymnCode { .. } => None,
        })
        .collect()
}

#[test]
fn talk_about_a_hymn_is_not_a_call_for_one() {
    let mut s = SongSpotter::new();
    assert_eq!(s.spot("I love that old hymn."), vec![]);
    assert_eq!(s.spot("Three of us went"), vec![]);
    assert_eq!(numbers("turn to him 2 things"), Vec::<i32>::new());
    assert_eq!(
        numbers("last Sunday we had hymn 45 and it was wonderful"),
        Vec::<i32>::new()
    );
    assert_eq!(
        numbers("I was reading hymn 88 in my devotion yesterday"),
        Vec::<i32>::new()
    );
}

#[test]
fn a_named_cue_needs_a_capital_unless_a_stronger_cue_overlaps() {
    assert_eq!(titles(&["let's go into Oceans"]), ["Oceans"]);
    assert_eq!(
        titles(&["we're going into the details now"]),
        Vec::<String>::new()
    );
    assert_eq!(
        titles(&["the next song", "how great thou art"]),
        Vec::<String>::new()
    );
    assert_eq!(
        titles(&["our next song is", "how great thou art"]),
        ["how great thou art"]
    );
}

fn cued(fragments: &[&str]) -> Vec<(String, bool)> {
    let mut spotter = SongSpotter::new();
    fragments
        .iter()
        .flat_map(|text| spotter.spot(text))
        .filter_map(|query| match query {
            SongQuery::Title(title) => Some((title.text, title.cued)),
            SongQuery::HymnNumber { .. }
            | SongQuery::HymnCard { .. }
            | SongQuery::HymnCode { .. } => None,
        })
        .collect()
}

#[test]
fn only_a_call_to_sing_can_queue_a_title() {
    assert_eq!(
        cued(&["we'll close with Amazing Grace."]),
        [("Amazing Grace".into(), true)]
    );
    assert_eq!(
        cued(&["lead us in Blessed Assurance."]),
        [("Blessed Assurance".into(), true)]
    );
    assert_eq!(
        cued(&["we worship with Oceans."]),
        [("Oceans".into(), false)]
    );
    assert_eq!(
        cued(&["the song is Way Maker."]),
        [("Way Maker".into(), false)]
    );
    assert_eq!(titles(&["Israel went into Egypt"]), Vec::<String>::new());
}

#[test]
fn more_calls_to_sing() {
    assert_eq!(
        titles(&["let's all sing Holy Holy Holy"]),
        ["Holy Holy Holy"]
    );
    assert_eq!(
        titles(&["our closing song is", "Be Thou My Vision"]),
        ["Be Thou My Vision"]
    );
    assert_eq!(numbers("Ancient and Modern 165"), [165]);
}

#[test]
fn a_title_split_after_a_joining_word_waits_for_the_rest() {
    assert_eq!(
        titles(&["let us all sing", "Great is", "Thy faithfulness"]),
        ["Great is Thy faithfulness"]
    );
    assert_eq!(
        titles(&["let us sing Great Is", "Thy Faithfulness"]),
        ["Great Is Thy Faithfulness"]
    );
    assert_eq!(titles(&["let us sing Rock of Ages."]), ["Rock of Ages"]);
}

#[test]
fn a_title_stops_where_talk_about_it_starts() {
    assert_eq!(
        titles(&["We'll sing Rock of Ages as the offertory."]),
        ["Rock of Ages"]
    );
    assert_eq!(titles(&["let's sing Just As I Am"]), ["Just As I Am"]);
    assert_eq!(titles(&["now we go into Oceans, let us sing"]), ["Oceans"]);
    assert_eq!(
        titles(&["let us sing", "Amazing Grace together"]),
        ["Amazing Grace"]
    );
}

#[test]
fn grouped_digits_can_start_a_title() {
    assert_eq!(titles(&["take us into 10,000 Reasons"]), ["10,000 Reasons"]);
    assert_eq!(titles(&["let's sing 3 Reasons"]), Vec::<String>::new());
}

#[test]
fn a_title_left_open_queues_only_once_the_next_fragment_shows_it_was_whole() {
    let card = |title: &str| (title.to_string(), false);
    let queue = |title: &str| (title.to_string(), true);
    assert_eq!(
        cued(&["let us sing How Great", "Thou Art"]),
        [card("How Great"), queue("How Great Thou Art")]
    );
    assert_eq!(
        cued(&["let's sing Amazing Grace", "together."]),
        [card("Amazing Grace"), queue("Amazing Grace")]
    );
    assert_eq!(
        cued(&["let's sing Amazing Grace", "let us stand"]),
        [card("Amazing Grace"), queue("Amazing Grace")]
    );
    assert_eq!(
        cued(&[
            "let's sing Amazing Grace",
            "amazing grace how sweet the sound"
        ]),
        [card("Amazing Grace"), queue("Amazing Grace")]
    );
    assert_eq!(
        cued(&["our next song is Blessed", "Assurance"]),
        [card("Blessed"), queue("Blessed Assurance")]
    );
    assert_eq!(
        cued(&["Our next song is Amazing Grace."]),
        [queue("Amazing Grace")]
    );
    // "It yet" is no title: "yet" ends a sentence like "again" does.
    assert!(cued(&["We'll sing it yet again"]).is_empty());
    for talk in ["Somebody shout Amen", "Jesus is mine, oh what a foretaste"] {
        assert_eq!(
            cued(&["let's sing Amazing Grace", talk]),
            [card("Amazing Grace"), queue("Amazing Grace")],
            "{talk}"
        );
    }
    // Lowercase after a capitalised title could be either, so it stays a
    // card: "Holy" must not queue when "holy holy" was the rest of it.
    for next in ["holy holy", "lord god almighty", "all of us together"] {
        assert_eq!(cued(&["let us sing Holy", next]), [card("Holy")], "{next}");
    }
    assert_eq!(
        cued(&["we will sing", "Silent Night", "Silent Night"]),
        [card("Silent Night"), queue("Silent Night")]
    );
    assert_eq!(
        cued(&["let us sing how great", "thou art"]),
        [card("how great"), queue("how great thou art")]
    );
    assert_eq!(
        cued(&["let us sing amazing grace", "how sweet the sound"]),
        [card("amazing grace"), queue("amazing grace")]
    );
}

fn numbers_by_fragment(fragments: &[&str]) -> Vec<(usize, i32)> {
    let mut spotter = SongSpotter::new();
    let mut found = Vec::new();
    for (at, text) in fragments.iter().enumerate() {
        for query in spotter.spot(text) {
            if let SongQuery::HymnNumber { number, .. } = query {
                found.push((at, number));
            }
        }
    }
    found
}

#[test]
fn a_hymn_number_said_last_waits_to_see_if_it_grows() {
    assert_eq!(
        numbers_by_fragment(&["hymn 4", "hundred and six"]),
        [(1, 406)]
    );
    assert_eq!(
        numbers_by_fragment(&["Hymn number", "two hundred", "and six"]),
        [(2, 206)]
    );
    assert_eq!(
        numbers_by_fragment(&["hymn number four", "please stand"]),
        [(1, 4)]
    );
    assert_eq!(numbers_by_fragment(&["Hymn 4.", "please stand"]), [(0, 4)]);
    assert_eq!(numbers_by_fragment(&["hymn 45", "please stand"]), [(0, 45)]);
    assert_eq!(
        numbers_by_fragment(&["hymn", "number", "forty five"]),
        [(2, 45)]
    );
    let mut s = SongSpotter::new();
    assert_eq!(s.spot("hymn 4"), vec![]);
    // A new sure call is the newest, so the 4 still held is dropped.
    let next = s.spot("let us sing Amazing Grace.");
    assert!(
        matches!(next.as_slice(), [SongQuery::Title(title)] if title.cued),
        "{next:?}"
    );
    let mut s = SongSpotter::new();
    assert_eq!(s.spot("hymn 4"), vec![]);
    let next = s.spot("and let us sing Amazing Grace.");
    assert!(
        matches!(
            next.as_slice(),
            [SongQuery::HymnNumber { number: 4, .. }, SongQuery::Title(_)]
        ),
        "{next:?}"
    );
    assert_eq!(
        numbers_by_fragment(&["hymn number nine, hymn number nine"]),
        [(0, 9)]
    );
    // Spoken tens wait for ones: "Hymn thirty" then "four", or "two
    // hundred and twenty" then "five". Digits are already whole.
    assert_eq!(numbers_by_fragment(&["Hymn thirty", "four"]), [(1, 34)]);
    assert_eq!(
        numbers_by_fragment(&["Hymn two hundred and twenty", "five"]),
        [(1, 225)]
    );
    assert_eq!(
        numbers_by_fragment(&["Hymn one hundred and", "twenty five"]),
        [(1, 125)]
    );
    assert_eq!(
        numbers_by_fragment(&["Hymn thirty", "let us stand"]),
        [(1, 30)]
    );
    assert_eq!(numbers_by_fragment(&["Hymn thirty."]), [(0, 30)]);
    assert_eq!(numbers_by_fragment(&["Hymn 30", "4"]), [(0, 30)]);
    // An open number is decided at full strength only inside the hold window.
    // After it, up to twenty seconds, it is a card. Past that, nothing.
    let at = |secs: u64| Instant::now() + Duration::from_secs(secs);
    for (secs, card) in [(5, false), (12, true), (18, true)] {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        assert_eq!(s.spot_at("hymn 4", t0), vec![]);
        let said = s.spot_at("so brothers and sisters", t0 + Duration::from_secs(secs));
        let snippet = "hymn 4".to_string();
        let want = if card {
            SongQuery::HymnCard { number: 4, snippet }
        } else {
            SongQuery::HymnNumber { number: 4, snippet }
        };
        assert_eq!(said, [want], "{secs}s");
    }
    for (first, next, number) in [
        ("Hymn thirty", "four", 34),
        ("Hymn two hundred and twenty", "five", 225),
        ("Hymn thirty", "let us stand", 30),
    ] {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        assert_eq!(s.spot_at(first, t0), vec![]);
        let said = s.spot_at(next, t0 + Duration::from_secs(9));
        assert!(matches!(&said[..], [SongQuery::HymnNumber { number: n, .. }] if *n == number));
    }
    assert!(matches!(
        SongSpotter::new().spot_at("Hymn thirty.", Instant::now())[..],
        [SongQuery::HymnNumber { number: 30, .. }]
    ));
    let mut s = SongSpotter::new();
    let t0 = at(0);
    assert_eq!(s.spot_at("hymn 4", t0), vec![]);
    let stale = t0 + HOLD_LATE + Duration::from_secs(1);
    assert_eq!(s.spot_at("so brothers and sisters", stale), vec![]);
}

#[test]
fn a_title_ends_at_a_comma_before_talk_and_can_open_with_an_apostrophe() {
    assert_eq!(
        titles(&["Let us sing To God Be The Glory, great things He hath done"]),
        ["To God Be The Glory"]
    );
    assert_eq!(titles(&["let us sing 'Tis So Sweet."]), ["'Tis So Sweet"]);
}

#[test]
fn talk_after_a_call_to_sing_is_not_a_title() {
    assert_eq!(
        titles(&["Please turn in your hymnals", "Let us pray"]),
        Vec::<String>::new()
    );
    assert_eq!(
        titles(&["Please stand and sing", "with all your heart"]),
        Vec::<String>::new()
    );
    assert_eq!(
        titles(&["Please open your hymn books", "to page ten"]),
        Vec::<String>::new()
    );
    assert_eq!(
        titles(&["The closing hymn is not Amazing Grace."]),
        Vec::<String>::new()
    );
    assert_eq!(
        titles(&["Our closing hymn will be Amazing Grace."]),
        ["Amazing Grace"]
    );
    assert_eq!(
        titles(&["our closing hymn is Be Thou My Vision."]),
        ["Be Thou My Vision"]
    );
    assert_eq!(
        titles(&["let us sing it is well with my soul."]),
        ["it is well with my soul"]
    );
    let talks = [
        "Hymn 78. We will sing it twice.",
        "let us sing that song.",
        "sing the hymn.",
    ];
    for talk in talks {
        assert_eq!(titles(&[talk]), Vec::<String>::new(), "{talk}");
    }
    // An interjection after a title is the next thing said, not more title.
    for next in ["Hallelujah!", "Praise the Lord", "3 times"] {
        assert_eq!(
            cued(&["Let us sing Way Maker", next]),
            [("Way Maker".into(), false), ("Way Maker".into(), true)],
            "{next}"
        );
    }
}

#[test]
fn a_hymn_word_waits_for_a_number_or_a_title() {
    assert_eq!(
        numbers_by_fragment(&["Let us sing the hymn", "245."]),
        [(1, 245)]
    );
    assert_eq!(
        titles(&["Our opening hymn is", "Great Is Thy Faithfulness."]),
        ["Great Is Thy Faithfulness"]
    );
    for said in [
        "Methodist Hymn Book, number 78.",
        "Hymn #78.",
        "Hymn number: 78.",
        "Let us sing number 78.",
        "Let us sing 78.",
        "Our closing hymn will be 78.",
    ] {
        assert_eq!(numbers_by_fragment(&[said]), [(0, 78)], "{said}");
    }
    for talk in [
        "My favourite hymn is 245.",
        "hymn number one million.",
        "sing 2 songs.",
    ] {
        assert_eq!(numbers_by_fragment(&[talk]), [], "{talk}");
    }
    assert_eq!(titles(&["let's sing 10,000 Reasons."]), ["10,000 Reasons"]);
}

#[test]
fn a_service_word_after_a_call_to_sing_is_not_a_title() {
    for said in [
        "let us sing a psalm.",
        "mark is going to sing for us.",
        "let us sing to God.",
    ] {
        assert_eq!(titles(&[said]), Vec::<String>::new(), "{said}");
    }
}

#[test]
fn a_hymn_number_can_name_the_verse_to_start_on() {
    assert_eq!(numbers("hymn 145 verse 3"), [145]);
    assert_eq!(numbers("hymn 145 verses 1 to 3"), [145]);
    assert_eq!(numbers("this hymn 4 verses long"), Vec::<i32>::new());
    assert_eq!(numbers("hymn 3 verses"), Vec::<i32>::new());
}

#[test]
fn a_hymn_number_said_in_passing_is_not_a_call() {
    assert_eq!(
        numbers("hymn 34 is one of my favourites"),
        Vec::<i32>::new()
    );
    assert_eq!(numbers("I read hymn 7 every morning"), Vec::<i32>::new());
    assert_eq!(
        numbers("I remember hymn 12 from childhood"),
        Vec::<i32>::new()
    );
    assert_eq!(
        numbers("open your hymnals to 2 Corinthians"),
        Vec::<i32>::new()
    );
    assert_eq!(numbers("open your hymnals to 2 please"), [2]);
}

#[test]
fn a_hymnals_letters_in_talk_call_no_number() {
    for text in [
        "The SDA 28 Fundamental Beliefs.",
        "The PCG 195 anniversary.",
        "Welcome to SDA 101.",
        "I have been SDA 30 years.",
        "Our NCH 2024 conference.",
        "The hymn writer was SDA 30 years.",
        "Welcome to SDA 101, everyone.",
    ] {
        assert_eq!(numbers(text), Vec::<i32>::new(), "{text}");
    }
    assert_eq!(numbers("MHB 432."), [432]);
    assert_eq!(numbers("So, SDA number 28."), [28]);
    assert_eq!(numbers("Our opening hymn is MHB 432."), [432]);
    assert_eq!(numbers("MHB 527, let's stand."), [527]);
}

#[test]
fn hymn_books_put_away_wait_for_no_number() {
    for (lead, next) in [
        ("Put away your hymn books.", "Point number 1."),
        (
            "Put away your hymn books.",
            "My first point, number 1, is faith.",
        ),
        (
            "Thank you for holding your hymn books.",
            "Sabbath school lesson number 4.",
        ),
        ("Take your hymn books.", "Point number 1."),
    ] {
        let out = run(&[(lead, 0), (next, 2)]);
        assert!(out.iter().all(Vec::is_empty), "{lead} | {next}: {out:?}");
    }
    let out = run(&[
        ("Take your hymn books.", 0),
        ("We are singing number 357.", 2),
    ]);
    assert!(
        matches!(out[1][..], [SongQuery::HymnNumber { number: 357, .. }]),
        "{out:?}"
    );
}

#[test]
fn a_new_cue_does_not_drop_a_number_already_coming() {
    let mut s = SongSpotter::new();
    assert_eq!(s.spot("MHB"), vec![]);
    assert!(matches!(
        s.spot("145, let's sing.").as_slice(),
        [SongQuery::HymnNumber { number: 145, .. }]
    ));
}

#[test]
fn a_hymn_placed_in_time_is_not_a_call() {
    for said in [
        "after the hymn 2 ushers will collect the offering",
        "During the hymn 3 deacons will come forward",
        "Before the closing hymn 2 announcements",
        "through the opening hymn 4 children will sing",
        "after the hymn we will pray",
    ] {
        assert_eq!(spot(said), vec![], "{said}");
    }
    let mut s = SongSpotter::new();
    s.spot("after the hymn");
    assert_eq!(s.spot("45"), vec![]);
    assert_eq!(numbers("let us sing hymn 245"), [245]);
}

#[test]
fn a_noun_after_a_hymn_number_makes_it_a_count() {
    assert_eq!(numbers("hymn 2 ushers will collect"), Vec::<i32>::new());
    assert_eq!(numbers("hymn 3 deacons"), Vec::<i32>::new());
    assert_eq!(numbers("hymn 245 in your hymn books"), [245]);
    assert_eq!(numbers("hymn 145 verse 3"), [145]);
    assert_eq!(numbers("hymn 45 please stand"), [45]);
    assert_eq!(numbers("hymn 245, let us stand"), [245]);
    assert_eq!(numbers("Let us sing hymn 86 when you're ready"), [86]);
    assert_eq!(numbers("Hymn 120 everybody"), [120]);
    assert_eq!(numbers("Hymn 5 stanza 2"), [5]);
    assert_eq!(
        numbers("the hymn 3 deacons will come forward"),
        Vec::<i32>::new()
    );
    assert_eq!(
        numbers("the hymn 3 people will come forward"),
        Vec::<i32>::new()
    );
}

#[test]
fn a_hymn_word_followed_by_talk_holds_nothing() {
    let mut s = SongSpotter::new();
    assert_eq!(s.spot("the hymn writer said"), vec![]);
    assert!(s.pending.is_none());
    assert_eq!(s.spot("45, that is how old he was"), vec![]);
    for held in [
        "our opening hymn is",
        "hymn number",
        "the next hymn will be",
        "turn to hymn",
    ] {
        let mut s = SongSpotter::new();
        s.spot(held);
        assert!(s.pending.is_some(), "{held}");
        assert_eq!(numbers_after(&mut s, "45"), [45], "{held}");
    }
    let mut s = SongSpotter::new();
    s.spot("the hymn was written in 1779");
    assert!(s.pending.is_none());
}

fn numbers_after(spotter: &mut SongSpotter, text: &str) -> Vec<i32> {
    spotter
        .spot(text)
        .into_iter()
        .filter_map(|query| match query {
            SongQuery::HymnNumber { number, .. } => Some(number),
            SongQuery::HymnCard { .. } | SongQuery::Title(_) | SongQuery::HymnCode { .. } => None,
        })
        .collect()
}

fn cued_title(text: &str) -> Option<(String, bool)> {
    spot(text).into_iter().find_map(|query| match query {
        SongQuery::Title(title) => Some((title.text, title.cued)),
        SongQuery::HymnNumber { .. } | SongQuery::HymnCard { .. } | SongQuery::HymnCode { .. } => {
            None
        }
    })
}

#[test]
fn quotes_stay_off_the_edges_of_a_title() {
    assert_eq!(
        title("let’s sing “Amazing Grace"),
        Some("Amazing Grace".into())
    );
    assert_eq!(
        title("let’s sing “Amazing Grace.”"),
        Some("Amazing Grace".into())
    );
    assert_eq!(
        title("let’s sing “Amazing Grace” today"),
        Some("Amazing Grace".into())
    );
    let guillemets = cued_title("let us sing «Amazing Grace»");
    assert_eq!(guillemets, Some(("Amazing Grace".into(), true)));
    assert_eq!(
        title("let us sing «Amazing Grace"),
        Some("Amazing Grace".into())
    );
    assert_eq!(
        title("let us sing \"Amazing Grace"),
        Some("Amazing Grace".into())
    );
    assert_eq!(
        title("let us sing ‘Amazing Grace’."),
        Some("Amazing Grace".into())
    );
    assert_eq!(
        title("let us sing 'Tis So Sweet."),
        Some("'Tis So Sweet".into())
    );
    assert_eq!(title("let us sing “” ““"), None);
}

#[test]
fn common_singing_phrases_are_not_titles() {
    for said in [
        "Let us sing praises to our God",
        "let's sing it one more time",
        "let's sing it again",
        "We will sing of your love forever",
        "dance and sing for joy",
        "Let's sing that again",
        "let's sing that",
        "let's sing it",
        "let's sing along",
        "let us sing unto the Lord",
    ] {
        assert_eq!(spot(said), vec![], "{said}");
    }
    let saints = cued_title("Let us sing For All the Saints.");
    assert_eq!(saints, Some(("For All the Saints".into(), true)));
    assert_eq!(title("let us sing It Is Well."), Some("It Is Well".into()));
}

#[test]
fn talk_about_a_hymn_and_counts_after_it_hold_no_number() {
    for (talk, count) in [
        ("We thank God for the hymn", "20, 30 years I have known it"),
        ("Thank you choir for the hymn", "20, 30 years ago"),
        ("I want to talk about the hymn", "5, the number of grace"),
        ("Let me tell you about the hymn", "5, maybe 6 verses long"),
        ("Choir please lead the hymn", "2, 3 times"),
    ] {
        assert_eq!(numbers_by_fragment(&[talk, count]), [], "{talk} | {count}");
    }
    assert_eq!(numbers_by_fragment(&["Let us sing hymn", "20"]), [(1, 20)]);
    assert_eq!(
        numbers_by_fragment(&["Turn to hymn", "245, let us stand"]),
        [(1, 245)]
    );
    assert_eq!(
        numbers_by_fragment(&["hymn number", "ninety", "nine"]),
        [(2, 99)]
    );
    assert_eq!(
        numbers_by_fragment(&["Please stand for the hymn", "245."]),
        [(1, 245)]
    );
}

#[test]
fn a_one_word_title_cut_at_a_fragment_break_waits_for_the_rest() {
    let card = |title: &str| (title.to_string(), false);
    let queue = |title: &str| (title.to_string(), true);
    assert_eq!(
        cued(&["Let's sing Holy", "Spirit You Are Welcome Here"]),
        [card("Holy"), queue("Holy Spirit You Are Welcome Here")]
    );
    assert_eq!(
        cued(&[
            "Let's sing Holy",
            "Spirit You Are Welcome Here In This Place Now"
        ]),
        [card("Holy")]
    );
}

#[test]
fn a_title_cut_on_a_joining_word_joins_whatever_length_follows() {
    let card = |title: &str| (title.to_string(), false);
    let queue = |title: &str| (title.to_string(), true);
    assert_eq!(
        cued(&["Let us sing What A", "Friend We Have In Jesus"]),
        [queue("What A Friend We Have In Jesus")]
    );
    assert_eq!(
        cued(&["The song is Great Is", "Thy Faithfulness O God My Father"]),
        [card("Great Is Thy Faithfulness")]
    );
    assert_eq!(
        cued(&["Let us sing Great Is", "Thy Faithfulness O God My Father"]),
        [queue("Great Is Thy Faithfulness")]
    );
    assert_eq!(cued(&["Great Is", "Thy Faithfulness O God My Father"]), []);
}

#[test]
fn lyrics_after_a_title_are_not_glued_onto_it() {
    let card = |title: &str| (title.to_string(), false);
    let queue = |title: &str| (title.to_string(), true);
    assert_eq!(
        cued(&[
            "Let's sing How Great Thou Art",
            "O Lord my God, when I in awesome wonder"
        ]),
        [card("How Great Thou Art"), queue("How Great Thou Art")]
    );
    assert_eq!(
        cued(&["Let's sing", "Blessed Assurance, Jesus is mine"]),
        [queue("Blessed Assurance")]
    );
    assert_eq!(
        cued(&[
            "Let's sing",
            "How Great Thou Art",
            "O Lord my God, when I in awesome wonder"
        ]),
        [card("How Great Thou Art"), queue("How Great Thou Art")]
    );
    assert_eq!(
        titles(&["Let's sing Holy, Holy, Holy! Lord God Almighty"]),
        ["Holy Holy Holy"]
    );
    assert_eq!(
        titles(&["Let's sing Come, Thou Fount of Every Blessing."]),
        ["Come Thou Fount of Every Blessing"]
    );
}

#[test]
fn a_hymn_number_with_the_hymn_word_after_it_or_among_verses_is_a_call() {
    assert_eq!(
        numbers("We'll sing the first and last verses of hymn 100."),
        [100]
    );
    assert_eq!(numbers("Number 12 in your hymn books"), [12]);
    assert_eq!(numbers("Turn to number 102 in your hymn books."), [102]);
    assert_eq!(numbers("Ten people in your hymn books"), Vec::<i32>::new());
}

#[test]
fn a_number_called_later_in_the_sentence_that_opens_the_hymn_books_is_a_hymn() {
    for (call, number) in [
        ("Take your hymnals and turn to number 245.", 245),
        ("Take your hymnals and turn to number two forty five.", 245),
        ("Take your hymnals and turn to 245.", 245),
        ("Take your hymn books and open to number 330.", 330),
        ("Take your hymnal and open it to number 12.", 12),
        ("Take your hymnals and find number 12.", 12),
        ("Take your Bibles and hymnals and turn to number 86.", 86),
        ("Hymnals please, number 330.", 330),
        ("Your hymnals please, number 45.", 45),
        ("Take your hymnals and turn to number 86, verses 1 and 4.", 86),
        ("Take your hymnals and turn to number 86 and let us stand.", 86),
    ] {
        assert_eq!(numbers(call), [number], "{call}");
    }
    for talk in [
        "Hymnals are on the table at number 20.",
        "Please return your hymnals and go to room number 12.",
        "Put away your hymnals and turn to number 3.",
        "Hymnals please, two per bench.",
        "Take your hymnals and turn to point number 3.",
        "Take your hymnals and we will sing 2 songs.",
        "Take your hymnals and turn to Numbers 6, verse 24.",
        "Take your hymnals and turn to 2 Corinthians 5.",
        "Take your hymnals, and number 1, greet your neighbour.",
        "Use your hymnals, please, and go to number 7 Osu Road.",
    ] {
        assert_eq!(numbers(talk), Vec::<i32>::new(), "{talk}");
    }
}

#[test]
fn a_count_in_the_next_fragment_does_not_grow_a_held_hymn_number() {
    for (first, second) in [
        ("Let us sing hymn 4", "twenty of us came forward"),
        ("Hymn 4", "twenty of us"),
    ] {
        let mut spotter = SongSpotter::new();
        let mut found = spotter.spot(first);
        found.extend(spotter.spot(second));
        assert!(
            found.iter().all(|query| !matches!(
                query, SongQuery::HymnNumber { number, .. } if *number != 4
            )),
            "{first} | {second}: {found:?}"
        );
    }
    let numbers = |fragments: &[&str]| {
        let mut spotter = SongSpotter::new();
        fragments
            .iter()
            .flat_map(|text| spotter.spot(text))
            .filter_map(|query| match query {
                SongQuery::HymnNumber { number, .. } => Some(number),
                SongQuery::HymnCard { .. } | SongQuery::Title(_) | SongQuery::HymnCode { .. } => {
                    None
                }
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(numbers(&["hymn four", "hundred and six"]), [406]);
    assert_eq!(numbers(&["hymn number", "ninety", "nine"]), [99]);
    assert_eq!(numbers(&["hymn number two hundred", "and fifty"]), [250]);
}

#[test]
fn the_song_is_called_gives_a_card() {
    assert_eq!(
        cued(&["The song is called", "Blessed Assurance"]),
        [("Blessed Assurance".into(), false)]
    );
    assert_eq!(
        cued(&["The hymn is called", "Blessed Assurance"]),
        [("Blessed Assurance".into(), false)]
    );
}

/// Spots fragments split on `||`, two seconds apart, and gives each query
/// as "hymn 4", "title X" or "card X" (a title that can't queue).
fn spotted(fragments: &str) -> Vec<String> {
    let mut spotter = SongSpotter::new();
    let t0 = Instant::now();
    let mut out = Vec::new();
    for (at, fragment) in fragments.split(" || ").enumerate() {
        let now = t0 + Duration::from_secs(2 * at as u64);
        for query in spotter.spot_at(fragment, now) {
            out.push(match query {
                SongQuery::HymnNumber { number, .. } => format!("hymn {number}"),
                SongQuery::HymnCard { number, .. } => format!("card hymn {number}"),
                SongQuery::Title(t) if t.cued => format!("title {}", t.text),
                SongQuery::Title(t) => format!("card {}", t.text),
                SongQuery::HymnCode { code, .. } => format!("code {code}"),
            });
        }
    }
    out
}

/// A number said straight before the hymn word is a misheard word, as "Three hymn 15" for
/// "Twi hymn 15", so the hymnal is in doubt and the number is only a card.
#[test]
fn a_number_straight_before_the_hymn_word_is_a_card() {
    for text in [
        "Three hymn 15.",
        "three hymn 15",
        "Three Hymn 15.",
        "Three hymn number 15.",
        "Three hymn fifteen.",
    ] {
        assert_eq!(spotted(text), ["card hymn 15"], "{text}");
    }
    // The pause may fall after the misheard word. A stop makes it a word of its own.
    for text in ["Three || hymn 15.", "Let us sing three || hymn fifteen."] {
        assert_eq!(spotted(text), ["card hymn 15"], "{text}");
    }
    for text in [
        "Three. || Hymn 15.",
        "Turn to Psalm 23 || hymn 15.",
        "Verse three || hymn 15.",
    ] {
        assert_eq!(spotted(text), ["hymn 15"], "{text}");
    }
    assert_eq!(
        spotted("Let us sing three hymn fifteen."),
        ["card hymn 15"],
        "and no title"
    );
    assert_eq!(spotted("Let us sing three hymns."), Vec::<String>::new());
    for text in ["Hymn 15.", "Verse three, hymn 15.", "Let us sing hymn 15."] {
        assert_eq!(spotted(text), ["hymn 15"], "{text}");
    }
}

#[test]
fn praise_words_after_a_held_sing_cue_are_not_a_cued_title() {
    for fragments in [
        "Let us sing hymn || Amen.",
        "Let us stand and sing || Hallelujah!",
        "let us sing || praise the Lord, church",
        "let's sing || Amen",
        "We will sing hymn || let us all stand",
        "Let us sing in the spirit || Hallelujah",
    ] {
        let found = spotted(fragments);
        assert!(
            !found.iter().any(|query| query.starts_with("title")),
            "{fragments}: {found:?}"
        );
    }
}

#[test]
fn a_title_is_expected_only_straight_after_the_room_is_called_to_worship() {
    let title = "Power in the blood.";
    assert_eq!(
        spotted(&format!("Clap your hands, church. || {title}")),
        ["card Power in the blood"]
    );
    assert_eq!(
        spotted(&format!("Clap your hands, church. || Um. || {title}")),
        ["card Power in the blood"]
    );
    let talk = "The ushers will bring an envelope round to every row in a moment.";
    let after_talk = spotted(&format!("Clap your hands, church. || {talk} || {title}"));
    assert_eq!(after_talk, Vec::<String>::new());
}

#[test]
fn a_title_after_a_held_sing_cue_still_queues_or_cards() {
    assert_eq!(
        spotted("We'll close with || The Doxology"),
        ["card The Doxology"]
    );
    assert_eq!(
        spotted("next song is || 10,000 Reasons"),
        ["card 10,000 Reasons"]
    );
    assert_eq!(
        spotted("Let's sing How Great || Is Our God")
            .last()
            .map(String::as_str),
        Some("title How Great Is Our God")
    );
    assert!(spotted("the choir will now sing || Blessed Assurance")
        .iter()
        .all(|query| query.ends_with("Blessed Assurance")));
}

#[test]
fn a_hymn_number_before_a_bible_book_is_a_chapter() {
    assert_eq!(spotted("hymn 2 || Corinthians 5 17"), Vec::<String>::new());
    assert_eq!(spotted("let us sing hymn four || Amen."), ["hymn 4"]);
    assert_eq!(
        spotted("let us sing hymn four || Mark my words"),
        ["hymn 4"]
    );
}

#[test]
fn singing_talk_is_not_a_title() {
    for text in [
        "as we sing, let us give our offering",
        "as we sing || ushers please come forward",
        "Let us sing in the spirit",
        "Let us sing to God a new song.",
        "Let us sing unto the Lord a new song",
        "Let us sing with joy || because God is good",
    ] {
        assert_eq!(spotted(text), Vec::<String>::new(), "{text}");
    }
}

#[test]
fn the_choir_will_sing_a_title() {
    let found = spotted("the choir will sing Blessed Assurance");
    assert!(!found.is_empty());
    assert!(found
        .iter()
        .all(|query| query.ends_with("Blessed Assurance")));
}

#[test]
fn leading_spaces_and_multibyte_text_after_a_held_number_do_not_panic() {
    let mut spotter = SongSpotter::new();
    let t0 = Instant::now();
    spotter.spot_at("hymn 2", t0);
    let later = t0 + Duration::from_secs(1);
    let tail = "é".repeat(34);
    assert_eq!(
        spotter.spot_at(&format!("   John 3 16 {tail}"), later),
        vec![]
    );
}

#[test]
fn real_titles_after_a_cue_still_give_a_title_or_card() {
    for fragments in [
        "let us sing to God be the glory",
        "let us sing In Christ Alone",
        "let us sing To God Be the Glory",
        "as we sing amazing grace",
        "let us sing || I Surrender All",
        "let us sing || Turn Your Eyes Upon Jesus",
        "let us sing || Now Thank We All Our God",
        "we will sing || We Have An Anchor",
        "let us sing || Stand Up Stand Up For Jesus",
    ] {
        let found = spotted(fragments);
        assert!(
            found
                .iter()
                .any(|query| query.starts_with("title") || query.starts_with("card")),
            "{fragments}: {found:?}"
        );
    }
}

#[test]
fn fixed_probes_still_give_no_cued_title() {
    for fragments in [
        "Let us sing hymn || Amen.",
        "Let us stand and sing || Hallelujah!",
        "let us sing || praise the Lord, church",
        "let's sing || Amen",
        "We will sing hymn || let us all stand",
        "Let us sing in the spirit || Hallelujah",
        "as we sing, let us give our offering",
        "as we sing || ushers please come forward",
        "Let us sing to God a new song.",
        "Let us sing unto the Lord a new song",
    ] {
        let found = spotted(fragments);
        assert!(
            !found.iter().any(|query| query.starts_with("title")),
            "{fragments}: {found:?}"
        );
    }
}

#[test]
fn a_hymn_number_said_again_after_a_correction_is_the_one_that_counts() {
    for (said, expected) in [
        ("hymn ten, no, eleven", "hymn 11"),
        ("not hymn ten, it's hymn eleven", "hymn 11"),
        ("hymn 245, I mean 254", "hymn 254"),
        ("Hymn 245. Sorry, 254.", "hymn 254"),
        ("let's sing hymn 45, no wait, 54", "hymn 54"),
        ("hymn 245, rather 254", "hymn 254"),
        ("hymn 245, I meant 254", "hymn 254"),
        ("hymn 245, pardon, 254", "hymn 254"),
        ("hymn 245, correction, 254", "hymn 254"),
        ("hymn 245, I mean hymn 254", "hymn 254"),
    ] {
        assert_eq!(spotted(said), [expected], "{said}");
    }
}

#[test]
fn a_correction_word_with_no_number_after_it_keeps_the_hymn() {
    for said in [
        "let us sing hymn 245. Sorry about that, the mic.",
        "let us sing hymn 245, sorry, 3 verses only",
        "hymn 245, I mean 2 people",
    ] {
        assert_eq!(spotted(said), ["hymn 245"], "{said}");
    }
    assert_eq!(spotted("hymn 245, I mean 254"), ["hymn 254"]);
    assert_eq!(spotted("Hymn 245. Sorry, 254."), ["hymn 254"]);
}

#[test]
fn a_correction_word_ending_a_fragment_holds_the_number_for_the_fix() {
    assert_eq!(spotted("hymn 245, sorry || 254"), ["hymn 254"]);
    assert_eq!(spotted("hymn ten, no, wait || 12"), ["hymn 12"]);
    assert_eq!(spotted("hymn 245, I mean || hymn 254."), ["hymn 254"]);
    assert_eq!(spotted("hymn 245, no wait. || 254"), ["hymn 254"]);
    assert_eq!(spotted("hymn 245, sorry || amen"), ["hymn 245"]);
    assert_eq!(spotted("hymn 245, sorry || 2 people came"), ["hymn 245"]);
    assert_eq!(
        spotted("hymn 2, sorry || Corinthians 5 17"),
        Vec::<String>::new()
    );
}

#[test]
fn a_hymn_held_for_a_correction_is_a_card_when_the_next_fragment_comes_late() {
    let mut spotter = SongSpotter::new();
    let t0 = Instant::now();
    assert_eq!(spotter.spot_at("hymn 245, sorry", t0), vec![]);
    let found = spotter.spot_at("amen", t0 + Duration::from_secs(15));
    assert!(matches!(
        &found[..],
        [SongQuery::HymnCard { number: 245, .. }]
    ));
}

#[test]
fn corrections_that_only_look_like_one_do_not_hold_a_number() {
    assert_eq!(
        spotted("let us sing hymn 245. Sorry about that, the mic."),
        ["hymn 245"]
    );
    assert_eq!(spotted("hymn 245, I mean 2 people"), ["hymn 245"]);
    assert_eq!(spotted("Hymn 245. Sorry, 254."), ["hymn 254"]);
    assert_eq!(
        spotted("let us sing hymn 245 || sorry, 254"),
        ["hymn 245", "hymn 254"]
    );
    assert_eq!(spotted("hymn 45 not 46"), ["hymn 45"]);
}

#[test]
fn a_correction_in_the_next_fragment_gives_the_corrected_hymn() {
    assert_eq!(spotted("hymn 245 || sorry, 254"), ["hymn 245", "hymn 254"]);
    assert_eq!(spotted("hymn 245 || I mean 254."), ["hymn 245", "hymn 254"]);
    // A fix that could go on ("thirty" then "four") is a card, not a hymn number.
    assert_eq!(spotted("hymn twenty || sorry, thirty"), ["card hymn 30"]);
}

#[test]
fn a_correction_with_no_hymn_before_it_gives_nothing() {
    assert_eq!(spotted("sorry, 254"), Vec::<String>::new());
    // A "no," right after a number that went out takes it back.
    assert_eq!(spotted("hymn 245 || no, 254"), ["hymn 245", "hymn 254"]);
}

#[test]
fn talk_after_a_hymn_number_is_not_a_correction() {
    assert_eq!(spotted("hymn 245 and no more"), ["hymn 245"]);
    assert_eq!(spotted("hymn 45, not 46 people"), ["hymn 45"]);
    assert_eq!(spotted("hymn 3, no one came"), ["hymn 3"]);
    assert_eq!(spotted("hymn 245 || sorry, 3 people"), ["hymn 245"]);
}

#[test]
fn a_held_hymn_number_is_kept_when_the_next_reference_stands_alone() {
    assert_eq!(spotted("let us sing hymn 5 || John 3 16 says"), ["hymn 5"]);
    assert_eq!(spotted("hymn 2 || Corinthians 5 17"), Vec::<String>::new());
    assert_eq!(spotted("let us sing hymn four || Amen."), ["hymn 4"]);
}

#[test]
fn a_song_part_anywhere_in_the_words_is_not_a_title() {
    for text in [
        "let's sing verse two again",
        "let us sing the last verse",
        "let us sing the chorus again",
        "let us sing the bridge",
        "let us sing stanza three",
        "let us sing the refrain",
    ] {
        assert_eq!(spotted(text), Vec::<String>::new(), "{text}");
    }
}

#[test]
fn an_adverb_or_our_hearts_after_a_call_to_sing_is_not_a_title() {
    for text in [
        "let us sing joyfully unto the Lord",
        "let us sing from our hearts",
        "let us sing like we mean it",
    ] {
        assert_eq!(spotted(text), Vec::<String>::new(), "{text}");
    }
}

#[test]
fn lowercase_titles_that_look_like_talk_still_give_a_title_or_card() {
    for text in [
        "let us sing from the inside out",
        "let us sing in Christ alone",
        "let us sing to God be the glory",
        "let us sing like a river glorious",
        "let us sing joyful joyful we adore thee",
        "let us sing holy holy holy",
    ] {
        let found = spotted(text);
        assert!(
            found
                .iter()
                .any(|query| query.starts_with("title") || query.starts_with("card")),
            "{text}: {found:?}"
        );
    }
}

#[test]
fn a_correction_after_a_held_title_does_not_queue_the_title() {
    for fragments in [
        "let us sing Amazing Grace || no sorry, Blessed Assurance",
        "Let's sing How Great Thou Art || actually, no, Blessed Assurance",
        "Let us sing Holy Holy Holy || no no not that one",
        "Let's sing How Great Thou Art || wait, wait",
        "Let us sing || Amazing Grace || no, How Great Thou Art",
        "Let's sing Amazing Grace || not that one, Blessed Assurance",
        "Let us sing Amazing Grace, sorry, Blessed Assurance",
        "Let us sing Amazing Grace || Sorry",
    ] {
        let found = spotted(fragments);
        assert!(
            !found.iter().any(|query| query.starts_with("title")),
            "{fragments}: {found:?}"
        );
    }
}

#[test]
fn the_title_after_a_correction_is_the_one_heard() {
    assert_eq!(
        spotted("let us sing Amazing Grace || no sorry, Blessed Assurance"),
        ["card Amazing Grace", "card Blessed Assurance"]
    );
    assert_eq!(
        spotted("Let us sing Amazing Grace, sorry, Blessed Assurance"),
        ["card Blessed Assurance"]
    );
    assert_eq!(
        spotted("Let us sing Holy Holy Holy || no no not that one"),
        ["card Holy Holy Holy"]
    );
}

#[test]
fn a_title_that_goes_on_after_a_cut_still_joins() {
    assert_eq!(
        spotted("Let's sing How Great || Thou Art")
            .last()
            .map(String::as_str),
        Some("title How Great Thou Art")
    );
    assert_eq!(
        spotted("Let us sing || Amazing Grace || let us stand")
            .last()
            .map(String::as_str),
        Some("title Amazing Grace")
    );
}

#[test]
fn a_hymn_number_can_grow_more_than_once() {
    assert_eq!(spotted("hymn four || hundred and || six"), ["hymn 406"]);
    assert_eq!(spotted("hymn four || hundred || and six"), ["hymn 406"]);
    assert_eq!(
        spotted("we will sing hymn 2 || hundred and || six"),
        ["hymn 206"]
    );
    assert_eq!(
        spotted("hymn || number || 3 || hundred and || twelve"),
        ["hymn 312"]
    );
}

#[test]
fn a_number_that_stops_growing_goes_out_once_and_late_is_a_card() {
    assert_eq!(spotted("hymn four || hundred and || amen"), ["hymn 400"]);
    let mut spotter = SongSpotter::new();
    let t0 = Instant::now();
    assert_eq!(spotter.spot_at("hymn four", t0), vec![]);
    assert_eq!(
        spotter.spot_at("hundred and", t0 + Duration::from_secs(2)),
        vec![]
    );
    let late = spotter.spot_at("amen", t0 + Duration::from_secs(15));
    assert!(matches!(
        &late[..],
        [SongQuery::HymnCard { number: 400, .. }]
    ));
}

#[test]
fn a_bare_no_or_a_lone_correction_word_makes_the_next_number_a_fix() {
    assert_eq!(spotted("hymn 245 no 254"), ["hymn 254"]);
    assert_eq!(spotted("hymn 245 || no || 254"), ["hymn 245", "hymn 254"]);
    assert_eq!(
        spotted("Hymn 245 || Sorry || 254"),
        ["hymn 245", "hymn 254"]
    );
    assert_eq!(spotted("hymn 245 || no || 3 people"), ["hymn 245"]);
}

#[test]
fn a_no_that_is_not_a_correction_changes_nothing() {
    assert_eq!(spotted("hymn 45 not 46"), ["hymn 45"]);
    assert_eq!(spotted("hymn 245, no, 3 verses only"), ["hymn 245"]);
    assert_eq!(spotted("number 5 no problem"), Vec::<String>::new());
    assert_eq!(spotted("hymn 245 no problem"), ["hymn 245"]);
}

#[test]
fn lowercase_function_word_phrases_are_not_titles() {
    for fragments in [
        "Let us all rise and sing to the glory of God",
        "Let us sing || to the glory of God || in this place",
        "the closing hymn will be sung by the choir",
        "Let us sing hymn || after the announcements",
    ] {
        assert_eq!(spotted(fragments), Vec::<String>::new(), "{fragments}");
    }
}

#[test]
fn a_capital_after_a_function_word_can_still_open_a_title() {
    for fragments in [
        "let us sing to God be the glory",
        "let us sing in Christ alone",
        "let us sing from the inside out",
        "let us sing || To God Be the Glory",
    ] {
        let found = spotted(fragments);
        assert!(!found.is_empty(), "{fragments}");
    }
}

#[test]
fn a_title_followed_by_a_correction_word_never_queues() {
    for fragments in [
        "Let us sing Amazing Grace, sorry",
        "Let us sing Amazing Grace, sorry, || let us stand",
        "Let us sing Amazing Grace, sorry || Blessed Assurance",
        "Let us sing Amazing Grace, I mean || Blessed Assurance",
    ] {
        let found = spotted(fragments);
        assert!(
            !found.iter().any(|query| query == "title Amazing Grace"),
            "{fragments}: {found:?}"
        );
    }
    assert_eq!(
        spotted("Let us sing Amazing Grace, sorry"),
        ["card Amazing Grace"]
    );
    let fix = spotted("Let us sing Amazing Grace, sorry || Blessed Assurance");
    assert_eq!(fix, ["card Amazing Grace", "card Blessed Assurance"]);
}

#[test]
fn a_whole_title_before_a_full_stop_still_queues() {
    assert_eq!(
        spotted("Let us sing Amazing Grace. || Please stand."),
        ["title Amazing Grace"]
    );
}

/// What `text` gives, in short: "sure 145", "card 145" or "title".
fn numbers_in(text: &str) -> Vec<String> {
    spot(text)
        .into_iter()
        .map(|query| match query {
            SongQuery::HymnNumber { number, .. } => format!("sure {number}"),
            SongQuery::HymnCard { number, .. } => format!("card {number}"),
            _ => "other".to_string(),
        })
        .collect()
}

#[test]
fn a_song_number_said_on_its_own_is_heard() {
    for (text, want) in [
        ("Please take your song books, song number 145.", "sure 145"),
        ("Please, song number 145, let's stand.", "sure 145"),
        ("Now song number 210, everybody.", "sure 210"),
        ("Turn to song number 145.", "sure 145"),
        ("Let's take song number 145.", "sure 145"),
        ("Our next song is song number 145.", "sure 145"),
        // With no call, or under ten, it may be a place on a list.
        ("Song number 145.", "card 145"),
        ("Song number one hundred and forty five.", "card 145"),
        ("Song 145.", "card 145"),
        ("Song number 5.", "card 5"),
        ("Let us sing song number 5.", "card 5"),
        ("Next Sunday, song number 145.", "card 145"),
    ] {
        assert_eq!(numbers_in(text), [want], "{text}");
    }
    for text in [
        "Song number 12 on the list is my favourite.",
        "Song number 3 was too loud.",
        "We have done song number 12 already.",
        "The song number 145 people came forward.",
        "My song number 20 on the album.",
        "We sang song number 145 last week.",
        "Song 2 verse 3 says I am sick of love.",
        "Song of Solomon chapter 2.",
        "Song 12, 14 and 20 were nice.",
        "That song has 12 verses.",
        "Song 2.",
    ] {
        assert_eq!(numbers_in(text), [""; 0], "{text}");
    }
}

#[test]
fn a_hymn_quoted_and_not_called_is_a_card() {
    for (text, want) in [
        (
            "If you look at hymn 200, it says when peace like a river.",
            "card 200",
        ),
        (
            "If you turn to hymn 200, it says when peace like a river.",
            "card 200",
        ),
        (
            "Hymn 200, the writer says when peace like a river.",
            "card 200",
        ),
        (
            "Hymn 200 verse 2, it says, though Satan should buffet.",
            "card 200",
        ),
        (
            "In hymn 200, Horatio Spafford says when peace like a river.",
            "card 200",
        ),
        (
            "Turn to hymn 200, it says when peace like a river.",
            "sure 200",
        ),
        (
            "Hymn 200, the one that says when peace like a river.",
            "sure 200",
        ),
        ("Let us sing hymn 200, it is well with my soul.", "sure 200"),
        ("Join me in hymn 200.", "sure 200"),
    ] {
        assert_eq!(numbers_in(text), [want], "{text}");
    }
}

#[test]
fn a_sentence_that_sends_people_to_a_book_or_quotes_a_verse_is_no_title() {
    for said in [
        "Turn to Isaiah.",
        "We're in Isaiah.",
        "Go to Proverbs.",
        "Open to Second Corinthians.",
        "The Word was with God, and the Word was God.",
    ] {
        assert_eq!(spotted(said), Vec::<String>::new(), "{said}");
    }
    for (said, title) in [
        ("Dare to Be a Daniel.", "Dare to Be a Daniel"),
        ("Abide with Me.", "Abide with Me"),
        ("Be Thou My Vision.", "Be Thou My Vision"),
    ] {
        assert_eq!(spotted(said), [format!("card {title}")], "{said}");
    }
}

#[test]
fn a_capital_no_or_not_can_open_a_title() {
    for (said, title) in [
        (
            "Let us sing No Longer Slaves || let us stand",
            "No Longer Slaves",
        ),
        (
            "Let us sing Not What My Hands Have Done || let us stand",
            "Not What My Hands Have Done",
        ),
    ] {
        assert_eq!(
            spotted(said).last(),
            Some(&format!("title {title}")),
            "{said}"
        );
    }
}

#[test]
fn no_and_not_as_corrections_do_not_open_a_title() {
    for said in [
        "Let us sing || no sorry, Blessed Assurance",
        "Let us sing || No, How Great Thou Art",
        "Let us sing || not that one",
        "Let us sing || Not that one, Blessed Assurance",
    ] {
        let found = spotted(said);
        assert!(
            !found.iter().any(|query| query.contains("No ")),
            "{said}: {found:?}"
        );
        assert!(
            !found.iter().any(|query| query.starts_with("title")),
            "{said}: {found:?}"
        );
    }
}

#[test]
fn digit_by_digit_speech_is_never_read_as_its_first_digit() {
    // Three digits read out one at a time are the number. Two, or four, are too unsure.
    for (said, want) in [
        ("Hymn number 2, 1, 2.", vec![212]),
        ("Hymn number three, three, zero.", vec![330]),
        ("Hymn 4 0 6, let us stand", vec![406]),
        ("Hymn number 3, 4.", vec![]),
        ("Hymn number 2, 1, 2, 3.", vec![]),
        ("Hymn number 0, 1, 2.", vec![]),
    ] {
        assert_eq!(numbers(said), want, "{said}");
    }
    let mut spotter = SongSpotter::new();
    let mut found = Vec::new();
    for text in ["Hymn number...", "2", "1 2"] {
        found.extend(numbers_after(&mut spotter, text));
    }
    assert!(found.iter().all(|number| *number != 2), "{found:?}");
    assert_eq!(numbers("Hymn number 212"), [212]);
}

#[test]
fn digits_read_out_across_fragments_are_one_number() {
    let said = |fragments: &[&str]| {
        let mut spotter = SongSpotter::new();
        let found: Vec<i32> = fragments
            .iter()
            .flat_map(|text| numbers_after(&mut spotter, text))
            .collect();
        found
    };
    assert_eq!(said(&["Hymn number five,", "six, two."]), [562]);
    assert_eq!(said(&["Hymn number 2,", "1, 2."]), [212]);
    assert_eq!(said(&["Hymn number...", "2", "1 2."]), [212]);
    assert_eq!(said(&["Hymn, uh,", "45."]), [45]);
    for fragments in [
        &["Hymn number...", "2", "1 2"][..],
        &["Hymn number five,", "six, two, three."],
        &["Hymn 5,", "2, 3 verses only."],
        &["Hymn number 2,", "1, 2, go!"],
        &["Hymn double four", "five."],
    ] {
        assert_eq!(said(fragments), Vec::<i32>::new(), "{fragments:?}");
    }
}

#[test]
fn a_hymn_number_is_read_however_its_digits_are_said() {
    for (said, want) in [
        ("Hymn three, nought, nine.", 309),
        ("Hymn five nought two.", 502),
        ("Hymn six o five.", 605),
        ("Hymn one-oh-one.", 101),
        ("Hymn 4-1-9.", 419),
        ("Hymn 6, 2, 1, let us stand.", 621),
        ("Hymn two double five.", 255),
        ("Hymn number double one four.", 114),
        ("Hymn two-fifty.", 250),
        ("Hymn three-sixty-five, please.", 365),
        ("Hymn 4 hundred and 9.", 409),
        ("Hymn four hundred, eighty two.", 482),
        ("Hymn one, oh, oh.", 100),
        ("Hymn five double oh.", 500),
        ("Hymn double four.", 44),
        ("Hymn, uh, 45.", 45),
        ("Hymn number, um, two, five, six.", 256),
        // Said again after a comma, digit by digit or whole.
        ("Hymn 60, six zero.", 60),
        ("Hymn number 145, one four five.", 145),
        ("Let us sing hymn 145, one four five, please.", 145),
        ("Hymn 245, two hundred and forty five.", 245),
    ] {
        assert_eq!(numbers(said), [want], "{said}");
    }
}

#[test]
fn a_hymn_number_said_twice_is_one_hymn() {
    for (said, want) in [
        ("Hymn 108 108.", 108),
        ("Hymn 108 108", 108),
        ("Hymn 108. 108.", 108),
        ("Him 108 108", 108),
        ("Him 108 108.", 108),
        ("Him 108. 108.", 108),
        ("Him 108, 108.", 108),
        ("Him 108 108.108.", 108),
        ("Hymn number 294 294.", 294),
        ("Let us sing hymn 45 45, please.", 45),
    ] {
        assert_eq!(numbers(said), [want], "{said}");
    }
    for said in [
        "Hymn 108 109.",
        "Hymn 3 3.",
        "Hymn 20 20 people came.",
        "Him 108 109.",
        "Give him 108 108.",
        "Him 20 20 times.",
    ] {
        assert_eq!(numbers(said), Vec::<i32>::new(), "{said}");
    }
}

#[test]
fn hymns_with_a_number_after_a_call_is_one_hymn() {
    assert_eq!(numbers("We will sing hymns number 44."), [44]);
    assert_eq!(numbers("Let us turn to hymns 312."), [312]);
    for said in [
        "We sang hymns 2 times this morning.",
        "Hymns 1 to 50 are about worship.",
        "The choir knows 300 hymns.",
        "We sing hymns, 3 of them every week.",
    ] {
        assert_eq!(numbers(said), Vec::<i32>::new(), "{said}");
    }
}

#[test]
fn a_number_that_goes_on_past_its_reading_is_never_sure() {
    for said in [
        "Hymn three, nought, nought, nine.",
        "Hymn one two three four.",
        "Hymn 6-2-1-4.",
        "Hymn three, fifteen.",
        "Hymn two-forty-forty.",
        "Hymn 1,000.",
        "Hymn one oh",
        "Hymn double oh.",
    ] {
        assert_eq!(numbers(said), Vec::<i32>::new(), "{said}");
    }
    // A number after the comma that counts something, or a cry, is talk about the hymn.
    assert_eq!(numbers("Hymn 45, one of my favourites."), [45]);
    assert_eq!(numbers("Hymn 3, oh what a joy."), [3]);
}

#[test]
fn him_with_a_number_said_straight_after_a_call_to_stand_is_a_hymn() {
    assert_eq!(numbers("Let us stand for him two, two, five."), [225]);
    assert_eq!(numbers("Let's all rise for him 503."), [503]);
    for said in [
        "Let us stand for him two minutes in silence.",
        "Stand for him, 1, 2, 3!",
        "Let us sing to him, 1, 2, 3, go!",
        "Let us kneel before him 5 minutes.",
        "Rise for him, a hundred people stood.",
        "Let us stand for him one more time.",
        "Rise for him 1, 2, 3, rise!",
        "We stand for him 7 days a week.",
    ] {
        assert_eq!(numbers(said), Vec::<i32>::new(), "{said}");
    }
}

#[test]
fn a_title_cannot_start_with_as_or_while() {
    for said in [
        "Let us sing as the ushers come forward",
        "Let us sing while the children go out",
    ] {
        assert_eq!(titles(&[said]), Vec::<String>::new(), "{said}");
    }
}

#[test]
fn talk_after_a_title_never_joins_it() {
    // "with" and "of" start talk as often as they finish a title, and a joined
    // title loses the library match the real one would get.
    for (said, title) in [
        (
            ["Let us sing Great Is Thy Faithfulness", "of the Lord"],
            "Great Is Thy Faithfulness",
        ),
        (
            ["Let us sing How Great Thou Art", "with all our hearts"],
            "How Great Thou Art",
        ),
    ] {
        let found = cued(&said);
        assert!(
            found.iter().all(|(text, _)| text == title),
            "{said:?}: {found:?}"
        );
    }
}

#[test]
fn thank_you_after_a_call_to_sing_is_not_a_title() {
    assert_eq!(titles(&["Let's sing", "Thank you"]), Vec::<String>::new());
    assert_eq!(titles(&["Let's sing", "Thanks"]), Vec::<String>::new());
}

#[test]
fn a_held_hymn_number_that_turns_out_to_be_a_count_is_dropped() {
    for said in [
        ["Our next hymn is 2", "minutes long"],
        ["Let's sing hymn 2", "times"],
        ["Let us sing hymn 3", "people should come and lead"],
    ] {
        assert_eq!(numbers_by_fragment(&said), [], "{said:?}");
    }
    assert_eq!(
        numbers_by_fragment(&["Let's sing hymn 2", "Amazing Grace"]),
        [(1, 2)]
    );
    assert_eq!(
        numbers_by_fragment(&["Let's sing hymn 2", "and then"]),
        [(1, 2)]
    );
    assert_eq!(
        numbers_by_fragment(&["Let's sing hymn 2", "verses 1 and 3"]),
        [(1, 2)]
    );
    // A called number is not a count just because a plural follows it.
    for said in [
        ["Let's sing hymn 2", "brothers and sisters, please stand"],
        ["Let's sing hymn two", "brothers and sisters"],
        ["Our next hymn is 2", "friends"],
        ["Let's sing hymn 2", "children, please rise"],
    ] {
        assert_eq!(numbers_by_fragment(&said), [(1, 2)], "{said:?}");
    }
    assert_eq!(
        numbers_by_fragment(&["Let's sing hymn 2 children please rise"]),
        [(0, 2)]
    );
}

#[test]
fn a_hedge_after_a_call_to_sing_takes_the_title_back() {
    for hedge in [
        "hmm, maybe not",
        "maybe not",
        "perhaps not",
        "on second thought",
        "or maybe",
        "Actually no",
        "oh wait",
        "no, sorry, not that one",
    ] {
        let found = cued(&["Let's sing Amazing Grace", hedge]);
        assert!(found.iter().all(|(_, cued)| !cued), "{hedge}: {found:?}");
    }
    assert_eq!(
        cued(&[
            "Let's sing Amazing Grace",
            "Amazing grace how sweet the sound"
        ]),
        [
            ("Amazing Grace".into(), false),
            ("Amazing Grace".into(), true)
        ]
    );
}

#[test]
fn a_long_chain_of_title_corrections_reads_the_last_title() {
    let chain = format!(
        "Let's sing Amazing Grace{}",
        ", sorry, Blessed Assurance".repeat(5000)
    );
    assert_eq!(titles(&[&chain]), ["Blessed Assurance"]);
    let short = "Let's sing Amazing Grace, sorry, Way Maker, sorry, Blessed Assurance";
    assert_eq!(titles(&[short]), ["Blessed Assurance"]);
}

/// Every hymn number the spotter emits over the fragments, in order.
fn hymns(fragments: &[&str]) -> Vec<i32> {
    let mut spotter = SongSpotter::new();
    fragments
        .iter()
        .flat_map(|text| numbers_after(&mut spotter, text))
        .collect()
}

#[test]
fn a_correction_phrase_replaces_a_hymn_number() {
    for said in [
        "hymn 245, my bad, 254",
        "hymn 245, pardon me, 254",
        "Let us sing hymn 245, let me correct myself, 254",
        "Let us sing hymn 245, I'm wrong, it's 254",
    ] {
        assert_eq!(hymns(&[said]), [254], "{said}");
    }
    // A one-digit fix could go on ("hymn 3" then "5"), so it is a card, not a queue.
    assert_eq!(
        hymns(&["Let's sing hymn 2", "my bad, hymn 3"]),
        Vec::<i32>::new()
    );
    // The first number was already out, so the fix arrives as the second.
    assert_eq!(
        hymns(&["Let's sing hymn 245", "pardon me, 254"]),
        [245, 254]
    );
}

#[test]
fn a_correction_phrase_replaces_a_title_without_junk() {
    for phrase in [
        "my bad",
        "I'm wrong",
        "pardon me",
        "let me correct myself",
        "sorry",
    ] {
        let said = format!("let us sing Amazing Grace, {phrase}, Blessed Assurance");
        assert_eq!(
            cued(&[&said]),
            [("Blessed Assurance".into(), false)],
            "{said}"
        );
    }
    let said = "let us sing Amazing Grace, I'm wrong, it's Blessed Assurance";
    assert_eq!(cued(&[said]), [("Blessed Assurance".into(), false)]);
    let across = cued(&["let us sing Amazing Grace", "my bad", "Blessed Assurance"]);
    assert!(
        across
            .iter()
            .all(|(text, cued)| text != "Amazing Grace" || !cued),
        "{across:?}"
    );
}

#[test]
fn a_trailing_hedge_takes_a_title_back() {
    for tail in [
        ", maybe not",
        ", perhaps not",
        ", on second thought, no",
        ", on second thought no",
        ". Maybe not.",
    ] {
        let said = format!("Let's sing Amazing Grace{tail}");
        let found = cued(&[&said]);
        assert!(found.iter().all(|(_, cued)| !cued), "{said}: {found:?}");
    }
    for next in [
        "not now",
        "not today",
        "maybe later",
        "maybe not now, later",
    ] {
        let found = cued(&["Let's sing Amazing Grace", next]);
        assert!(found.iter().all(|(_, cued)| !cued), "{next}: {found:?}");
        assert!(
            found.iter().all(|(text, _)| text == "Amazing Grace"),
            "{next}: {found:?}"
        );
    }
}

#[test]
fn a_trailing_hedge_takes_a_hymn_number_back() {
    for said in [
        "Let's sing hymn 2, maybe not",
        "Let's sing hymn 2, perhaps not",
        "Let's sing hymn 2, on second thought, no",
    ] {
        assert_eq!(hymns(&[said]), Vec::<i32>::new(), "{said}");
    }
}

#[test]
fn a_held_hymn_number_survives_a_hymn_book_or_a_stand_up() {
    for (call, next) in [
        ("Let's sing hymn number 4", "of the Methodist hymn book"),
        ("let us sing hymn 7", "of our hymnal"),
        ("let's sing hymn two hundred", "of the SDA hymnal"),
        ("Our closing hymn is 9", "of the Sankey"),
        ("Let us sing hymn 9", "you may remain seated"),
        ("Let us sing hymn 9", "people of God, stand"),
        ("Let us sing hymn 9", "men and women stand"),
    ] {
        assert_eq!(hymns(&[call, next]).len(), 1, "{call} / {next}");
    }
    for (call, next) in [
        ("Our next hymn is 2", "minutes long"),
        ("Let's sing hymn 2", "times"),
        ("Let us sing hymn 3", "people should come and lead"),
    ] {
        assert!(hymns(&[call, next]).is_empty(), "{call} / {next}");
    }
}

#[test]
fn words_after_a_hedge_make_no_title() {
    for next in [
        "maybe later we will",
        "maybe not now, we will",
        "not today we will",
    ] {
        let found = cued(&["Let's sing Amazing Grace", next]);
        assert_eq!(found, [("Amazing Grace".into(), false)], "{next}");
    }
    let found = cued(&[
        "Let's sing Amazing Grace",
        "maybe later, instead Blessed Assurance",
    ]);
    assert_eq!(found.last(), Some(&("Blessed Assurance".into(), false)));
    let found = cued(&["Let's sing Amazing Grace. Not now. Let's sing Blessed Assurance."]);
    assert!(
        found.iter().all(|(text, _)| !text.starts_with("Let's")),
        "{found:?}"
    );
}

#[test]
fn a_title_said_in_place_of_another_is_a_card_in_every_form() {
    let one = cued(&["Let's sing Amazing Grace. My bad. Blessed Assurance."]);
    assert_eq!(one, [("Blessed Assurance".into(), false)]);
    let comma = cued(&["Let's sing Amazing Grace, my bad, Blessed Assurance"]);
    assert_eq!(comma, one);
    let split = cued(&["Let's sing Amazing Grace", "my bad", "Blessed Assurance"]);
    assert_eq!(split.last(), Some(&("Blessed Assurance".into(), false)));
    assert!(split.iter().all(|(_, cued)| !cued), "{split:?}");
}

/// Joins `first`, `mark` and `rest` the four ways a speaker punctuates, split
/// the three ways a recogniser breaks fragments, in both cases. Calls `check`
/// with the fragments as `||` text and the split (0 same, 1 before, 2 after).
fn grid(first: &str, mark: &str, rest: &str, mut check: impl FnMut(&str, usize)) {
    for sep in [", ", ". ", " ", " - "] {
        for split in 0..3 {
            let text = match split {
                0 => format!("{first}{sep}{mark}{sep}{rest}"),
                1 => format!("{first} || {mark}{sep}{rest}"),
                _ => format!("{first}{sep}{mark} || {rest}"),
            };
            check(&text, split);
            check(&text.to_lowercase(), split);
        }
    }
}

fn markers() -> Vec<(String, bool)> {
    crate::direct::parser::marker_texts()
}

#[test]
fn grid_a_corrected_hymn_number_never_queues_the_first() {
    for (mark, _) in markers() {
        grid("Let us sing hymn 245", &mark, "254", |text, split| {
            let found = spotted(text);
            // Split before the marker, the first number is already out.
            if split != 1 {
                assert!(!found.contains(&"hymn 245".to_owned()), "{text}: {found:?}");
            }
            let known = found.iter().all(|q| q == "hymn 254" || q == "hymn 245");
            assert!(known, "{text}: {found:?}");
        });
    }
}

#[test]
fn grid_a_marker_closing_a_hymn_call_holds_the_number() {
    for (mark, _) in markers() {
        for text in [
            format!("Let us sing hymn 245, {mark}"),
            format!("Let us sing hymn 245. {mark}."),
            format!("let us sing hymn 245 - {mark}"),
        ] {
            let found = spotted(&text);
            assert!(found.is_empty(), "{text}: {found:?}");
        }
    }
}

#[test]
fn grid_a_corrected_title_is_never_cued_as_the_first() {
    for (mark, _) in markers() {
        grid(
            "Let's sing Amazing Grace",
            &mark,
            "Blessed Assurance",
            |text, split| {
                let found = spotted(text);
                if split != 1 {
                    let first = "title Amazing Grace".to_lowercase();
                    assert!(
                        found.iter().all(|q| q.to_lowercase() != first),
                        "{text}: {found:?}"
                    );
                }
                let cued = found.iter().filter(|q| q.starts_with("title"));
                let clean = cued.clone().all(|q| !q.to_lowercase().contains(&mark));
                assert!(clean, "{text}: {found:?}");
            },
        );
    }
}

#[test]
fn grid_c_a_hedge_makes_the_title_a_card() {
    for mark in hedge_texts() {
        grid(
            "Let's sing Amazing Grace",
            &mark,
            "we will",
            |text, split| {
                // "no we will" with no pause is too close to "no one came" to hedge, and a
                // refusal only counts when it closes its clause.
                let loose = mark == "no" || crate::direct::parser::refusal_texts().contains(&mark);
                if loose && !text.contains([',', '.', '-']) {
                    return;
                }
                let found = spotted(text);
                if split != 1 {
                    assert!(
                        found.iter().all(|q| !q.starts_with("title")),
                        "{text}: {found:?}"
                    );
                }
                // A cue-less card or nothing; "no, we will" may read as a new title.
                assert!(
                    found.iter().all(|q| !q.starts_with("title")),
                    "{text}: {found:?}"
                );
            },
        );
    }
}

#[test]
fn grid_c_a_hedge_drops_the_hymn_number() {
    for mark in hedge_texts() {
        grid("Let us sing hymn 245", &mark, "we will", |text, split| {
            // A refusal only counts when it closes its clause, so "that is wrong we will"
            // with no pause is talk.
            let loose = mark == "no" || crate::direct::parser::refusal_texts().contains(&mark);
            if loose && !text.contains([',', '.', '-']) {
                return;
            }
            let found = spotted(text);
            if split != 1 {
                assert!(
                    !found.iter().any(|q| q.starts_with("hymn")),
                    "{text}: {found:?}"
                );
            }
        });
    }
}

#[test]
fn grid_d_a_count_after_a_correction_is_not_a_hymn() {
    for (mark, _) in markers() {
        grid(
            "Let us sing hymn 60",
            &mark,
            "3 of us came late",
            |text, _| {
                let found = spotted(text);
                assert!(!found.contains(&"hymn 3".to_owned()), "{text}: {found:?}");
            },
        );
    }
}

#[test]
fn grid_the_listed_markers_are_not_empty() {
    assert!(markers().len() > 20);
    assert!(hedge_texts().len() > 20);
}

#[test]
fn grid_count_phrasings_after_a_correction_keep_the_first_number() {
    let nouns = [
        "announcements",
        "members",
        "things",
        "songs",
        "verses",
        "minutes",
        "people",
        "visitors",
        "items",
        "deacons",
        "guests",
        "prayers",
        "requests",
        "events",
        "children",
    ];
    for number in ["2", "3", "5"] {
        for modifier in ["more", "quick", "new", "extra", ""] {
            for noun in nouns {
                let said = format!("hymn 60, sorry, {number} {modifier} {noun}");
                assert_eq!(spotted(&said), ["hymn 60"], "{said}");
            }
        }
    }
    assert_eq!(spotted("hymn 60, sorry, 1 o'clock"), ["hymn 60"]);
    assert_eq!(spotted("hymn 60, sorry, 2 announcements"), ["hymn 60"]);
}

#[test]
fn grid_unknown_words_between_two_hymn_numbers_queue_neither() {
    for word in [
        "eh", "ehm", "honestly", "listen", "brethren", "or", "um", "uh",
    ] {
        let said = format!("hymn 60, {word}, 63");
        let got = spotted(&said);
        assert!(!got.contains(&"hymn 60".to_string()), "{said}: {got:?}");
    }
    for word in ["o", "church", "guys", "everyone", "brethren"] {
        let said = format!("hymn 60, sorry {word}, 63");
        assert_eq!(spotted(&said), ["hymn 63"], "{said}");
    }
}

#[test]
fn apologies_and_make_that_pick_the_new_hymn_number() {
    for said in [
        "hymn 60, make that 63",
        "hymn 60, my apologies, 63",
        "hymn 60, apologies, 63",
        "hymn 60, I made a mistake, 63",
        "hymn 60, I'm so sorry, 63",
    ] {
        assert_eq!(spotted(said), ["hymn 63"], "{said}");
    }
}

#[test]
fn a_bare_no_in_the_next_fragment_fixes_the_hymn_number() {
    assert_eq!(spotted("hymn 60 || no, 63"), ["hymn 60", "hymn 63"]);
    assert_eq!(spotted("hymn 60, sorry || everyone, 63"), ["hymn 63"]);
}

#[test]
fn grid_unknown_fillers_before_a_title_do_not_cue_it() {
    for word in ["um", "eh", "ehm", "honestly", "brethren", "possibly"] {
        let said = format!("let's sing Amazing Grace, {word}, Blessed Assurance");
        let got = cued(&[&said]);
        assert!(got.iter().all(|(_, cued)| !cued), "{said}: {got:?}");
    }
    let got = cued(&["let's sing Amazing Grace, possibly"]);
    assert!(got.iter().all(|(_, cued)| !cued), "{got:?}");
}

#[test]
fn a_capital_it_is_stays_in_a_title_after_a_correction() {
    for (said, title) in [
        ("let's sing Amazing Grace, sorry, It Is Well", "It Is Well"),
        (
            "let's sing Amazing Grace, sorry, It Is Finished",
            "It Is Finished",
        ),
        (
            "let's sing Amazing Grace, sorry, It's Your Blood",
            "It's Your Blood",
        ),
        (
            "let's sing Amazing Grace, sorry church, Blessed Assurance",
            "Blessed Assurance",
        ),
    ] {
        let got = cued(&[said]);
        assert!(got.iter().any(|(t, _)| t == title), "{said}: {got:?}");
        assert!(
            got.iter().all(|(t, _)| !t.starts_with("church")),
            "{said}: {got:?}"
        );
    }
}

#[test]
fn a_title_fix_across_fragments_is_not_cued_like_one_fragment() {
    let one = cued(&["let's sing Amazing Grace, no, Blessed Assurance"]);
    let two = cued(&["let's sing Amazing Grace, no", "Blessed Assurance"]);
    assert!(two.iter().all(|(_, cued)| !cued), "{two:?}");
    assert!(one.iter().all(|(_, cued)| !cued), "{one:?}");
}

#[test]
fn plain_hymn_calls_still_queue() {
    assert_eq!(spotted("Let us sing hymn 245"), ["hymn 245"]);
    assert_eq!(spotted("hymn 245 || 245"), ["hymn 245"]);
    assert_eq!(
        cued(&["Let's sing Amazing Grace."]),
        [("Amazing Grace".to_string(), true)]
    );
}

#[test]
fn a_plan_word_makes_a_second_hymn_number_a_card() {
    // Said in one fragment, the connector adds the second number as a card.
    for said in [
        "hymn 60 and 63",
        "hymn 60 then 63",
        "hymn 60, then 63",
        "hymn 60 and then 63",
        "hymn 60, after that 63",
        "hymn 60 followed by 63",
    ] {
        assert_eq!(spotted(said), ["hymn 60", "card hymn 63"], "{said}");
    }
    // The same connector opening the next fragment adds it too.
    for said in [
        "hymn 60 || then 63 || amen",
        "hymn 60 || followed by 63 || let us stand",
    ] {
        assert_eq!(spotted(said), ["hymn 60", "card hymn 63"], "{said}");
    }
    assert_eq!(spotted("hymn 60 || then 63"), ["hymn 60", "card hymn 63"]);
    // A number alone in the next fragment has no cue, so it names nothing.
    assert_eq!(spotted("hymn 60 || 63"), ["hymn 60"]);
}

#[test]
fn a_number_that_may_not_be_the_hymns_own_is_only_a_card() {
    for (said, want) in [
        ("Turn to page 250 in your hymnals.", "card hymn 250"),
        ("It is on page 250 in your hymn books.", "card hymn 250"),
        ("Let us sing song number 5.", "card hymn 5"),
        // The verse is quoted, not called.
        ("Hymn 45 verse 3 says it so well.", "card hymn 45"),
        ("Hymn 45, verse 3 is my favourite.", "card hymn 45"),
        ("Turn to number 250 in your hymnals.", "hymn 250"),
        ("Hymn 12 on page 250 in your hymnals.", "hymn 12"),
        ("Let us sing number 145.", "hymn 145"),
        ("We will sing song number 145 now.", "hymn 145"),
        ("Open your hymnals to song number 145.", "hymn 145"),
        (
            "Let us sing song number two hundred and. || six.",
            "hymn 206",
        ),
        ("Let us sing hymn 45, verse 3 is the last.", "hymn 45"),
        ("Hymn 45 verse 3.", "hymn 45"),
    ] {
        assert_eq!(spotted(said), [want], "{said}");
    }
    for said in [
        "We will not sing song number 145.",
        "The choir sang song number 5.",
    ] {
        assert!(spotted(said).is_empty(), "{said}: {:?}", spotted(said));
    }
}

#[test]
fn hymns_listed_for_another_day_are_only_cards() {
    for said in [
        "We will be singing hymn 300 and hymn 301 next Sunday.",
        "Hymn 300 and hymn 301 tomorrow.",
    ] {
        assert_eq!(spotted(said), ["card hymn 300", "card hymn 301"], "{said}");
    }
    assert_eq!(
        spotted("Let us sing hymn 300 and hymn 301."),
        ["hymn 300", "hymn 301"]
    );
}

#[test]
fn a_count_of_stanzas_after_a_hymn_number_is_not_a_hymn() {
    for said in [
        "turn to hymn 245 in your hymnals, 3 stanzas",
        "hymn 245 in your hymnals, 4 verses",
        "hymnal number 245, 2 verses",
        "open your hymnals to number 245, 2 stanzas",
    ] {
        assert_eq!(spotted(said), ["hymn 245"], "{said}");
    }
    let got = spotted("page 245 in the hymnal, 3 stanzas only");
    assert!(!got.contains(&"hymn 3".to_string()), "{got:?}");
}

#[test]
fn plain_hymn_calls_stay_queued_with_whatever_follows() {
    for (said, number) in [
        ("Let us sing hymn 60", 60),
        ("hymn 60, verse 3", 60),
        ("hymn 60, 3 verses only", 60),
        ("hymn 60, 3 stanzas", 60),
        ("hymn 245, Amazing Grace", 245),
        ("hymn number 60 || please stand", 60),
        ("hymn 60, please stand", 60),
        ("hymn 60, page 245", 60),
        ("hymn 60, the first and last stanza", 60),
        ("hymn 60, the first and last verse", 60),
        ("hymn 60, stanzas 1 and 3", 60),
        ("Our opening hymn is 25, please rise", 25),
        ("hymn 15, brothers and sisters, please stand", 15),
        ("hymn 60 || no, it's fine, sit down", 60),
        ("turn to hymn 245, 3 stanzas, then stand", 245),
        ("turn to hymn 245 in your hymnals, 3 stanzas", 245),
        ("hymn 245 in your hymnals, 4 verses", 245),
    ] {
        assert_eq!(spotted(said), [format!("hymn {number}")], "{said}");
    }
}

#[test]
fn a_name_or_a_first_line_after_a_sung_title_keeps_the_cue() {
    for said in [
        "Let's sing Amazing Grace, Pastor Mensah will lead.",
        "Let's sing Amazing Grace, Brother Kofi will lead.",
        "Let's sing Amazing Grace, the choir will lead.",
        "Let's sing Amazing Grace, Sister Ama on the keys.",
        "Let's sing Amazing Grace, now Brother Kofi will lead.",
        "Let's sing Blessed Assurance, Deacon Yaw Boateng will pray after.",
        "Let's sing Great Is Thy Faithfulness, Elder Owusu Ansah on the piano.",
        "Let's sing Rock of Ages, Sister Adwoa Mensah leading.",
        "Let's sing Way Maker, Mrs Asante will lead.",
        "Let's sing How Great Thou Art, O Lord My God.",
    ] {
        let got = cued(&[said]);
        assert!(
            !got.is_empty() && got.iter().all(|(_, cued)| *cued),
            "{said}: {got:?}"
        );
    }
}

#[test]
fn a_filler_before_a_second_title_still_blocks_the_cue() {
    for said in [
        "Let's sing Amazing Grace, um, Blessed Assurance.",
        "Let's sing Amazing Grace, honestly, Blessed Assurance",
        "Let's sing Amazing Grace, possibly",
    ] {
        let got = cued(&[said]);
        assert!(got.iter().all(|(_, cued)| !cued), "{said}: {got:?}");
    }
    let got = cued(&["Let's sing Amazing Grace", "um, Blessed Assurance"]);
    assert!(got.iter().all(|(_, cued)| !cued), "{got:?}");
}

#[test]
fn plain_title_calls_stay_cued() {
    for said in [
        "Let's sing Amazing Grace.",
        "Let's sing Amazing Grace together.",
        "Let's sing Amazing Grace, please stand.",
        "Let's sing Amazing Grace, God bless you.",
        "Let's sing Amazing Grace, then Blessed Assurance.",
        "Let's sing Amazing Grace, My Chains Are Gone.",
        "Let's sing It Is Well With My Soul.",
        "Let's sing Holy Holy Holy, Lord God Almighty.",
        "Let's sing Blessed Assurance, Jesus Is Mine.",
        "Let's sing How Great Thou Art, O Lord My God.",
        "Let's sing Amazing Grace, Pastor Mensah on the guitar.",
        "Let's sing Amazing Grace, Pastor Mensah will lead.",
        "Let's sing Amazing Grace, the choir will lead.",
        "Let's sing Amazing Grace, Sister Ama on the keys.",
        "Let's sing Great Is Thy Faithfulness, Elder Owusu Ansah on the piano.",
        "We'll close with Amazing Grace.",
    ] {
        let got = cued(&[said]);
        assert!(
            !got.is_empty() && got.iter().all(|(_, cued)| *cued),
            "{said}: {got:?}"
        );
    }
    for fragments in [
        ["Let's sing Amazing Grace", "Brother Kofi will lead"],
        ["Let's sing How Great Thou Art", "O Lord My God"],
    ] {
        let got = cued(&fragments);
        assert!(
            got.last().is_some_and(|(_, cued)| *cued),
            "{fragments:?}: {got:?}"
        );
    }
}

fn all_numbers(fragments: &[&str]) -> Vec<i32> {
    let mut spotter = SongSpotter::new();
    fragments
        .iter()
        .flat_map(|text| spotter.spot(text))
        .filter_map(|query| match query {
            SongQuery::HymnNumber { number, .. } => Some(number),
            SongQuery::HymnCard { .. } | SongQuery::Title(_) | SongQuery::HymnCode { .. } => None,
        })
        .collect()
}

#[test]
fn a_connector_between_two_hymn_numbers_queues_only_the_first() {
    for connector in [
        "and",
        "then",
        "and then",
        "also",
        "followed by",
        "after that",
    ] {
        let text = format!("hymn 60 {connector} 63");
        assert_eq!(all_numbers(&[&text]), [60], "{text}");
        let comma = format!("hymn 60, {connector} 63");
        assert_eq!(all_numbers(&[&comma]), [60], "{comma}");
    }
    assert_eq!(all_numbers(&["hymn 60 then 63 then 70"]), [60]);
    assert_eq!(all_numbers(&["hymn 245, all 4 stanzas"]), [245]);
}

#[test]
fn a_second_number_after_unlisted_words_queues_neither_hymn() {
    for between in ["quietly", "my friend", "in the morning"] {
        let text = format!("hymn 60, {between}, 63");
        assert_eq!(all_numbers(&[&text]), Vec::<i32>::new(), "{text}");
    }
}

#[test]
fn a_title_and_a_hymn_number_in_one_fragment_are_both_found() {
    let mut spotter = SongSpotter::new();
    let found = spotter.spot("Let us sing To God Be The Glory, then hymn 63");
    assert!(found.iter().any(|query| matches!(
        query,
        SongQuery::Title(title) if title.text == "To God Be The Glory" && title.cued
    )));
    assert!(found
        .iter()
        .any(|query| matches!(query, SongQuery::HymnNumber { number: 63, .. })));
}

#[test]
fn a_composer_after_a_title_keeps_the_cue() {
    for text in [
        "Let us sing Amazing Grace by John Newton",
        "Let us sing Amazing Grace, by John Newton",
    ] {
        assert_eq!(cued(&[text]), [("Amazing Grace".into(), true)], "{text}");
    }
}

#[test]
fn words_of_address_between_two_titles_leave_both_cards() {
    for between in ["my brother", "church", "everyone", "maybe"] {
        let text = format!("Let us sing Amazing Grace, {between}, Blessed Assurance");
        let got = cued(&[&text]);
        assert!(got.iter().all(|(_, cued)| !cued), "{text}: {got:?}");
    }
}

#[test]
fn a_connector_between_two_titles_keeps_the_cue() {
    for connector in ["then", "and then", "followed by", "plus", "also", "next"] {
        let text = format!("Let us sing Amazing Grace, {connector} Blessed Assurance");
        let got = cued(&[&text]);
        assert!(
            got.first().is_some_and(|(_, cued)| *cued),
            "{text}: {got:?}"
        );
    }
}

#[test]
fn titles_do_not_glue_across_an_aside_fragment() {
    for aside in ["um", "uh", "er"] {
        let got = titles(&["Let us sing Amazing Grace", aside, "Blessed Assurance"]);
        assert_eq!(got, ["Amazing Grace", "Blessed Assurance"], "{aside}");
    }
    assert_eq!(
        titles(&["Let us sing Amazing Grace, Blessed Assurance"]),
        ["Amazing Grace Blessed Assurance"],
    );
}

#[test]
fn a_title_that_may_be_replaced_stays_a_card_through_every_aside() {
    // Once doubted, a plain "um" after it doesn't make the title sure again.
    for asides in ["possibly, || um, || amen", "um, || possibly, || amen", "possibly, || um, || uh, || amen"] {
        let text = format!("Let us sing Amazing Grace, {asides}");
        assert!(!spotted(&text).contains(&"title Amazing Grace".into()), "{text}: {:?}", spotted(&text));
    }
}

#[test]
fn a_title_held_behind_an_aside_is_released_when_nothing_follows() {
    let got = cued(&["Let us sing Amazing Grace, um,", "let us stand"]);
    assert_eq!(got.last(), Some(&("Amazing Grace".to_string(), true)));
}

#[test]
fn a_title_refused_after_an_aside_is_only_a_card() {
    for said in ["not today", "We won't sing it today", "we won't sing it today"] {
        let got = cued(&["Let us sing Amazing Grace, um,", said]);
        assert_eq!(got.last(), Some(&("Amazing Grace".to_string(), false)), "{said}: {got:?}");
    }
}

#[test]
fn a_second_hymn_with_its_own_word_after_an_aside_replaces_the_first() {
    for aside in ["let me check", "hold on a second", "no wait"] {
        let text = format!("hymn 120, {aside}, hymn 121");
        assert_eq!(all_numbers(&[&text]), [121], "{text}");
    }
    assert_eq!(all_numbers(&["hymn 120, then hymn 121"]), [120, 121]);
    for said in [
        "Let us sing hymn 300 first and then hymn 301.",
        "Hymn 300 please and hymn 301.",
        "Hymn 300 today, and hymn 301.",
        "Let us sing hymn 300 now then hymn 301.",
    ] {
        assert_eq!(all_numbers(&[said]), [300, 301], "{said}");
    }
}

fn shown_as_cards(fragments: &[&str], at: &[u64]) -> (Vec<i32>, Vec<i32>) {
    let mut spotter = SongSpotter::new();
    let t0 = Instant::now();
    let (mut queued, mut cards) = (Vec::new(), Vec::new());
    for (text, secs) in fragments.iter().zip(at) {
        for query in spotter.spot_at(text, t0 + Duration::from_secs(*secs)) {
            match query {
                SongQuery::HymnNumber { number, .. } => queued.push(number),
                SongQuery::HymnCard { number, .. } => cards.push(number),
                SongQuery::Title(_) | SongQuery::HymnCode { .. } => {}
            }
        }
    }
    (queued, cards)
}

#[test]
fn a_hymn_open_past_the_hold_window_is_a_card() {
    assert_eq!(
        shown_as_cards(&["please open to hymn", "43"], &[0, 19]),
        (vec![], vec![43])
    );
    assert_eq!(
        shown_as_cards(&["please open to hymn", "43"], &[0, 5]),
        (vec![43], vec![])
    );
}

#[test]
fn a_held_title_is_cued_only_while_it_is_young_enough() {
    for (at, cued) in [(15, true), (70, false)] {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("let's sing Amazing Grace", t0);
        let late = s.spot_at("everyone stand.", t0 + Duration::from_secs(at));
        let any = late
            .iter()
            .any(|query| matches!(query, SongQuery::Title(t) if t.cued));
        assert_eq!(any, cued, "{at}: {late:?}");
    }
}

#[test]
fn a_held_hymn_stays_a_card_when_a_second_number_follows() {
    for talk in [
        &["hymn 5, uh,", "hymn 6"][..],
        &["Let us sing hymn 5, uh,", "number 6"],
        &["Let us sing hymn 5, uh,", "number 6, sorry"],
    ] {
        assert!(!all_numbers(talk).contains(&5), "{talk:?}");
    }
    assert_eq!(all_numbers(&["hymn 50, uh,", "Romans 8 28"]), [50]);
}

#[test]
fn a_short_hymn_number_before_a_bare_number_is_a_card() {
    for talk in [
        &["hymn 4", "56"][..],
        &["hymn number 3", "15"],
        &["hymn 1", "23."],
    ] {
        assert_eq!(all_numbers(talk), Vec::<i32>::new(), "{talk:?}");
    }
    assert_eq!(all_numbers(&["hymn 4.", "56"]), [4]);
    assert_eq!(all_numbers(&["hymn 4", "let us stand"]), [4]);
}

#[test]
fn a_call_to_sing_now_beats_a_past_tense_tail() {
    assert_eq!(
        all_numbers(&["Let's sing hymn 72 that we sang last week"]),
        [72]
    );
    assert_eq!(
        all_numbers(&["Hymn 72 we sang last week"]),
        Vec::<i32>::new()
    );
}

#[test]
fn a_hymn_sung_every_week_is_a_card() {
    for (said, number) in [
        ("Every Sunday we sing hymn 5.", 5),
        ("Every morning I sing hymn 20.", 20),
        ("The choir, they sing hymn 20.", 20),
        ("We sing hymn 45, we pray, we go home.", 45),
        (
            "We sing hymn 1, hymn 2, we do praise and worship for one hour.",
            2,
        ),
    ] {
        let found = spot(said);
        assert!(
            matches!(found[..], [SongQuery::HymnCard { number: n, .. }] if n == number),
            "{said}: {found:?}"
        );
    }
    for said in [
        "Now we sing hymn 20.",
        "This morning we sing hymn 20.",
        "Every one stand, we sing hymn 20.",
        "Let all the people sing hymn 20.",
        "We sing hymn 20, we stand to sing.",
        "We sing hymn 20, we do verses 1 and 3.",
    ] {
        assert_eq!(numbers(said), [20], "{said}");
    }
}

#[test]
fn only_a_plain_call_to_sing_beats_a_past_tense_tail() {
    for talk in [
        "We didn't sing hymn 72 last week",
        "We couldn't sing hymn 72 last week",
        "I wanted us to sing hymn 72 last week but we didn't",
        "Remember when we would sing hymn 72 last year",
        "We will not sing hymn 72",
        "Don't sing hymn 72 yet",
        "Let's not sing hymn 72 today",
    ] {
        assert_eq!(all_numbers(&[talk]), Vec::<i32>::new(), "{talk}");
    }
    for talk in [
        "Let us sing hymn 72",
        "We'll sing hymn 72 as we did last week",
        "Today we shall sing hymn number 72, we sang it last week",
    ] {
        assert_eq!(all_numbers(&[talk]), [72], "{talk}");
    }
}

#[test]
fn a_connected_number_is_a_card_and_the_first_still_queues() {
    for talk in [
        &["Hymn 120.", "and then 3", "of the elders will pray"][..],
        &["Let's sing hymn 120.", "and then 2", "ushers please come"],
        &["Hymn 120,", "and then 4", "of you will lead"],
    ] {
        assert_eq!(all_numbers(talk), [120], "{talk:?}");
    }
    assert_eq!(
        all_numbers(&["Hymn 120.", "and then 3", "let us stand"]),
        [120]
    );
    assert_eq!(all_numbers(&["Hymn 120.", "and then 3."]), [120]);
    assert_eq!(all_numbers(&["Hymn 120.", "and then 200"]), [120]);
    assert_eq!(
        spotted("Hymn 120. || and then 200"),
        ["hymn 120", "card hymn 200"]
    );
}

#[test]
fn a_connector_releases_the_held_hymn_and_its_number_is_a_card() {
    let card = "card hymn 120";
    assert_eq!(
        spotted("Hymn 120, || and then 121"),
        [card, "hymn 120", "card hymn 121"]
    );
    let stand = spotted("Hymn 120, || and then 121 || let us stand");
    assert_eq!(stand, [card, "hymn 120", "card hymn 121"]);
    let hedged = spotted("hymn 60, um, || and 63 || amen");
    assert_eq!(hedged, ["card hymn 60", "hymn 60", "card hymn 63"]);
    // A connector with a hymn word of its own is a plain call.
    assert_eq!(
        spotted("Hymn 120, || and then hymn 121"),
        [card, "hymn 120", "hymn 121"]
    );
    assert_eq!(
        spotted("Let us sing hymn 120 and hymn 121"),
        ["hymn 120", "hymn 121"]
    );
    assert_eq!(all_numbers(&["Hymn 120,", "and then we will pray"]), [120]);
}

#[test]
fn then_ends_a_title() {
    let said = "Let's sing How Great Thou Art then the offering";
    assert_eq!(titles(&[said]), ["How Great Thou Art"]);
}

#[test]
fn sing_inside_another_word_does_not_make_a_call_or_a_negation() {
    for said in [
        "The choir is singing so we won't sing hymn 72",
        "Our singers won't sing hymn 72 today",
        "Since we're closing early we won't sing hymn 72",
    ] {
        assert_eq!(spotted(said), ["card hymn 72"], "{said}");
    }
    // A negation before "so" belongs to another clause.
    assert_eq!(
        spotted("We don't have much time, so our closing hymn is 72"),
        ["hymn 72"]
    );
    assert_eq!(spotted("Our closing hymn is 72"), ["hymn 72"]);
    assert_eq!(
        spotted("The singers will lead us, let's sing hymn 72"),
        ["hymn 72"]
    );
}

#[test]
fn a_negation_cancels_a_call_only_when_it_belongs_to_the_call() {
    for said in [
        "I don't know but let's sing hymn 72",
        "Don't be shy let's sing hymn 72",
        "If you don't have a hymnal let's sing hymn 72 from the screen",
        "Never mind let's sing hymn 72",
        "Isn't it wonderful let us sing hymn 72",
        "we won't skip it let's sing hymn 40",
    ] {
        assert!(spotted(said)[0].starts_with("hymn "), "{said}");
    }
    for said in [
        "We will not sing hymn 72",
        "Let's not sing hymn 72",
        "Don't sing hymn 72",
        "We won't sing hymn 72",
        "We never sing hymn 72",
        "I don't think we'll sing hymn 72",
        "We don't know if we will sing hymn 72",
    ] {
        assert!(
            !spotted(said).iter().any(|found| found.starts_with("hymn ")),
            "{said}"
        );
    }
}

#[test]
fn a_connected_number_is_a_card_whatever_its_digits_or_what_follows() {
    for number in ["1", "10", "12", "20", "40", "121", "200"] {
        let want = ["hymn 120".to_string(), format!("card hymn {number}")];
        let first = format!("and then {number}");
        for said in [
            format!("Hymn 120. || {first}"),
            format!("Hymn 120. || {first},"),
            format!("Hymn 120. || {first} || let us stand"),
            format!("Hymn 120. || {first} || um || amen"),
            format!("Hymn 120. || {first} || thank offerings from the youth"),
            format!("Hymn 120 and then {number}"),
            format!("Hymn 120 and then {number} || noon we close"),
        ] {
            assert_eq!(spotted(&said), want, "{said}");
        }
    }
}

#[test]
fn a_connected_number_followed_by_talk_or_a_count_is_never_queued() {
    for next in [
        "minutes of prayer",
        "of the elders will pray",
        "days of fasting starts Monday",
        "more announcements",
        "more songs from the choir",
        "special numbers from the choir",
        "verses only",
        "noon we close",
    ] {
        for number in ["3", "12", "120"] {
            let said = format!("Hymn 120. || and then {number} || {next}");
            let found = spotted(&said);
            assert_eq!(found[0], "hymn 120", "{said}");
            assert!(
                !found[1..].iter().any(|f| f.starts_with("hymn ")),
                "{said}: {found:?}"
            );
        }
    }
}

#[test]
fn a_hymn_cue_after_a_connected_number_still_queues() {
    for next in [
        "amen",
        "let us stand",
        "please stand",
        "everyone please stand",
    ] {
        let said = format!("Hymn 120. || and then 3 || {next}");
        assert_eq!(spotted(&said), ["hymn 120", "card hymn 3"], "{said}");
    }
    let cue = spotted("Hymn 120. || and then 3 || hymn 50");
    assert_eq!(cue.first().map(String::as_str), Some("hymn 120"));
    assert!(cue.contains(&"card hymn 3".to_string()), "{cue:?}");
    assert!(cue.contains(&"hymn 50".to_string()), "{cue:?}");
    assert_eq!(
        spotted("Hymn 120. || and then 3."),
        ["hymn 120", "card hymn 3"]
    );
}

#[test]
fn a_hymn_correction_that_could_go_on_is_a_card() {
    for said in [
        "Hymn 72 || sorry, 2",
        "Hymn 72. || Sorry, 2",
        "hymn 72 || I mean 7",
    ] {
        let found = spotted(said);
        assert!(
            !found[1..].iter().any(|f| f.starts_with("hymn ")),
            "{said}: {found:?}"
        );
    }
    assert_eq!(spotted("hymn 245 || sorry, 254"), ["hymn 245", "hymn 254"]);
    assert_eq!(spotted("hymn 245, my bad, 254"), ["hymn 254"]);
}

#[test]
fn a_time_phrase_after_the_hymn_sentence_does_not_make_it_past_talk() {
    assert_eq!(
        spotted("Hymn 72. Thank you to everyone who came last week"),
        ["hymn 72"]
    );
    assert_eq!(spotted("Hymn 72. We sang it last week."), ["card hymn 72"]);
    assert_eq!(spotted("Hymn 72, we sang it last week"), ["card hymn 72"]);
}

#[test]
fn a_negation_before_the_number_makes_a_card_with_or_without_sing() {
    for said in [
        "We won't do hymn 72 today",
        "We'll skip hymn 72 today",
        "We will not use hymn 72 today",
        "We cannot sing hymn 72 today",
        "We can no longer sing hymn 72",
        "We no longer sing hymn 72",
        "We never do hymn 72 now",
    ] {
        assert_eq!(spotted(said), ["card hymn 72"], "{said}");
    }
    assert_eq!(spotted("hymn 45 not 46"), ["hymn 45"]);
    let two = spotted("let's sing hymn 72 and let's not sing hymn 73");
    assert_eq!(two, ["card hymn 73"]);
}

#[test]
fn let_us_all_sing_is_a_call_even_after_a_negation() {
    for said in [
        "Let's all sing hymn 72",
        "Let us all sing hymn 72",
        "Let us all stand and sing hymn 72",
        "Don't be shy let's all sing hymn 72",
        "Isn't God good let us all stand and sing hymn 72",
        "Let's all sing hymn 72 that we sang last week",
    ] {
        assert_eq!(spotted(said), ["hymn 72"], "{said}");
    }
}

#[test]
fn a_plain_single_call_is_unaffected_by_the_connector_rule() {
    assert_eq!(spotted("let us sing hymn 121"), ["hymn 121"]);
    assert_eq!(
        spotted("Let us sing hymn 120 and hymn 121"),
        ["hymn 120", "hymn 121"]
    );
    assert_eq!(spotted("hymn 120 || hymn 121"), ["hymn 120", "hymn 121"]);
}

#[test]
fn a_correction_with_fewer_digits_that_ends_the_fragment_is_a_card() {
    assert_eq!(spotted("hymn 245, sorry, 25"), ["card hymn 25"]);
    assert_eq!(
        spotted("hymn 245 || sorry, 25"),
        ["hymn 245", "card hymn 25"]
    );
    assert_eq!(spotted("hymn 245 || sorry, 254"), ["hymn 245", "hymn 254"]);
    assert_eq!(spotted("hymn 245, sorry, 254"), ["hymn 254"]);
    assert_eq!(spotted("Hymn 72 || sorry, 27"), ["hymn 72", "hymn 27"]);
    assert_eq!(spotted("Hymn 72, sorry, 27"), ["hymn 27"]);
}

/// Every way to break `sentence` after a word, joined with " || ".
fn splits(sentence: &str) -> Vec<String> {
    let words: Vec<&str> = sentence.split(' ').collect();
    (1..words.len())
        .map(|i| format!("{} || {}", words[..i].join(" "), words[i..].join(" ")))
        .collect()
}

fn queues_nothing(found: &[String]) -> bool {
    found
        .iter()
        .all(|f| f.starts_with("card ") || f.starts_with("title "))
}

#[test]
fn a_negated_call_in_the_previous_fragment_keeps_the_number_a_card() {
    for said in [
        "We won't sing || hymn 72",
        "we won't sing hymn || 72",
        "I don't think || we'll sing hymn 72",
        "We'll skip || hymn 72",
        "Last week we sang || hymn 72",
    ] {
        assert!(
            queues_nothing(&spotted(said)),
            "{said}: {:?}",
            spotted(said)
        );
    }
}

#[test]
fn a_negated_sentence_split_at_every_word_never_queues() {
    for sentence in [
        "We won't sing hymn 72 today",
        "I don't think we'll sing hymn 72",
        "Last week we sang hymn 72",
        "We'll skip hymn 72 today",
    ] {
        for said in splits(sentence) {
            assert!(
                queues_nothing(&spotted(&said)),
                "{said}: {:?}",
                spotted(&said)
            );
        }
    }
}

#[test]
fn a_plain_call_split_at_every_word_still_queues_72() {
    let sentences = [
        "Let us sing hymn 72",
        "Our closing hymn is 72",
        "Please turn to hymn 72",
    ];
    for sentence in sentences {
        for said in splits(sentence) {
            assert_eq!(spotted(&said), ["hymn 72"], "{said}");
        }
    }
}

#[test]
fn the_previous_fragment_is_forgotten_when_old() {
    let t0 = Instant::now();
    let mut s = SongSpotter::new();
    s.spot_at("We won't sing", t0);
    let late = s.spot_at("Let us sing hymn 72", t0 + Duration::from_secs(12));
    assert_eq!(kinds(&late), [(72, true)]);
}

#[test]
fn a_finished_sentence_does_not_carry_its_negation() {
    assert_eq!(
        spotted("We won't sing today. || Let us sing hymn 72"),
        ["hymn 72"]
    );
}

#[test]
fn a_second_number_after_a_connector_is_a_card_even_with_sing() {
    for said in [
        "we'll sing 2 || verses of hymn 63",
        "Hymn 120. || And then we'll sing 3 || of the choruses",
        "Hymn 120. || Then let's sing 4 || more songs",
        "Let's sing hymn 60 and then we'll sing 2 || verses of 63",
        "hymn 60 and then let's sing 2 || of the choir songs",
    ] {
        let found = spotted(said);
        // "hymn 63" has its own hymn word, so it may queue; a bare "63" may not.
        assert!(
            !found.contains(&"hymn 63".to_string()) || said.contains("hymn 63"),
            "{said}"
        );
        let queued: Vec<_> = found.iter().filter(|f| f.starts_with("hymn ")).collect();
        for wrong in ["hymn 2", "hymn 3", "hymn 4"] {
            assert!(!queued.iter().any(|q| **q == wrong), "{said}: {found:?}");
        }
    }
}

#[test]
fn hymn_60_and_sing_63_keeps_60_and_makes_63_a_card() {
    for said in ["hymn 60 and sing 63", "Let's sing hymn 60 and then sing 63"] {
        let found = spotted(said);
        assert!(found.contains(&"hymn 60".to_string()), "{said}: {found:?}");
        assert!(!found.contains(&"hymn 63".to_string()), "{said}: {found:?}");
    }
}

#[test]
fn a_bare_number_after_sing_is_never_an_auto_queue_when_it_counts_verses() {
    assert!(!spotted("we'll sing 2 || verses of it").contains(&"hymn 2".to_string()));
}

#[test]
fn a_correction_with_fewer_digits_is_a_card() {
    for said in [
        "hymn 245, sorry, twenty five",
        "hymn two forty five, sorry, twenty five",
        "hymn 245, sorry, 25, let us stand",
        "hymn 245, sorry, 25 verse 2",
        "Hymn 245 || sorry, 25 || let us stand",
    ] {
        assert!(
            !spotted(said).contains(&"hymn 25".to_string()),
            "{said}: {:?}",
            spotted(said)
        );
    }
    assert_eq!(spotted("hymn 245, sorry, 254"), ["hymn 254"]);
}

#[test]
fn a_correction_of_a_card_is_a_card() {
    let fixes = [
        "We won't sing hymn 72, sorry, 73",
        "We didn't sing hymn 72 last week || sorry, 73",
    ];
    for said in fixes {
        assert!(
            !spotted(said).contains(&"hymn 73".to_string()),
            "{said}: {:?}",
            spotted(said)
        );
    }
}

#[test]
fn a_hymn_after_instead_of_rather_than_or_not_is_never_queued() {
    assert_eq!(
        spotted("let us sing hymn 73 instead of hymn 72"),
        ["hymn 73"]
    );
    assert_eq!(
        spotted("let us sing hymn 73 rather than hymn 72"),
        ["hymn 73"]
    );
    assert_eq!(spotted("let us sing hymn 73 not 72"), ["hymn 73"]);
    assert_eq!(spotted("let us sing hymn 73 not hymn 72"), ["hymn 73"]);
}

#[test]
fn apostrophe_less_negations_and_later_negations_make_a_card() {
    for said in [
        "we wont sing hymn 72",
        "we dont sing hymn 72 today",
        "we cant sing hymn 72",
        "we didnt sing hymn 72",
        "we shouldnt sing hymn 72",
        "Hymn 72 won't be sung today",
        "We won't do hymn 72 today",
        "We cannot sing hymn 72",
    ] {
        assert!(
            queues_nothing(&spotted(said)),
            "{said}: {:?}",
            spotted(said)
        );
    }
    assert_eq!(spotted("we want to sing hymn 72"), ["hymn 72"]);
    assert_eq!(spotted("up front we will sing hymn 72"), ["hymn 72"]);
}

#[test]
fn a_negation_after_so_or_but_does_not_sink_a_plain_call() {
    for said in [
        "We have no choir today, so we will sing hymn 72",
        "We don't have much time, so our closing hymn is 72",
        "The choir won't be singing but we'll sing hymn 72",
    ] {
        assert_eq!(spotted(said), ["hymn 72"], "{said}");
    }
}

#[test]
fn any_negation_in_the_clause_makes_the_number_a_card() {
    for said in [
        "I don't think the choir will sing hymn 72",
        "I don't think we have time to sing hymn 72",
        "We don't have enough time to sing hymn 72 today",
        "I don't know if the choir will sing hymn 72",
        "I wasn't sure that the choir would sing hymn 72",
        "We didn't get time last Sunday to sing hymn 72",
        "I don't think || the choir will sing hymn 72",
        "There's no better way to end than hymn 72",
        // Accepted: a card is one press, a wrong queue is not.
        "I can't wait to sing hymn 72",
        "Don't forget that we will sing hymn 72",
    ] {
        assert_eq!(spotted(said), ["card hymn 72"], "{said}");
    }
    assert_eq!(spotted("Don't be shy let's sing hymn 72"), ["hymn 72"]);
}

#[test]
fn a_negated_sentence_split_at_every_word_never_queues_whoever_sings() {
    for sentence in [
        "I don't think the choir will sing hymn 72",
        "I don't know if we will sing hymn 72",
        "I wasn't sure that we'll sing hymn 72",
    ] {
        for said in splits(sentence) {
            assert!(
                queues_nothing(&spotted(&said)),
                "{said}: {:?}",
                spotted(&said)
            );
        }
    }
}

#[test]
fn a_call_beats_finished_talk_in_the_fragment_before() {
    // A negation or past talk stays open until a sentence end, so a plain call is a card.
    for said in [
        "the choir couldn't make it || we will sing hymn 72",
        "I couldn't come last week || we will sing hymn 72",
    ] {
        assert!(
            queues_nothing(&spotted(said)),
            "{said}: {:?}",
            spotted(said)
        );
    }
    assert_eq!(
        spotted("the choir couldn't make it || let's sing hymn 72"),
        ["hymn 72"]
    );
}

#[test]
fn a_call_does_not_beat_a_negation_the_fragment_before_left_hanging() {
    for said in [
        "I don't think || we will sing hymn 72",
        "I don't know if || we'll sing hymn 72",
        "I'm not sure that || we will sing hymn 72",
    ] {
        assert!(
            queues_nothing(&spotted(said)),
            "{said}: {:?}",
            spotted(said)
        );
    }
}

#[test]
fn a_call_in_the_fragment_before_counts_only_right_before_the_number() {
    for said in [
        "let us sing amazing grace || it reminds me of hymn 72 we sang last week",
        "Let us sing || Amazing Grace || hymn 72 we sang last week was lovely too",
        "Let us sing Amazing Grace || hymn 72 that we sang last week was lovely too",
    ] {
        assert!(
            !spotted(said).contains(&"hymn 72".to_string()),
            "{said}: {:?}",
            spotted(said)
        );
    }
    assert_eq!(
        spotted("Let us sing || hymn 72 that we sang last week"),
        ["hymn 72"]
    );
    assert_eq!(spotted("Let us sing || hymn number 72"), ["hymn 72"]);
    assert_eq!(spotted("Let us sing hymn || 72"), ["hymn 72"]);
}

#[test]
fn a_number_finishes_the_clause_it_was_said_in() {
    assert!(queues_nothing(&spotted(
        "We will not sing hymn 72 || we will sing hymn 73"
    )));
    assert_eq!(
        spotted("We won't sing hymn 72 || let us sing hymn 73"),
        ["card hymn 72", "hymn 73"]
    );
}

#[test]
fn a_negation_is_carried_while_fragments_follow_within_twelve_seconds() {
    let t0 = Instant::now();
    for (times, queued) in [([0, 2, 4], false), ([0, 8, 16], false), ([0, 13, 16], true)] {
        let mut s = SongSpotter::new();
        s.spot_at("We won't sing", t0);
        s.spot_at(
            "and the choir will lead us",
            t0 + Duration::from_secs(times[1]),
        );
        let later = s.spot_at("with hymn 72", t0 + Duration::from_secs(times[2]));
        assert_eq!(kinds(&later), [(72, queued)], "{times:?}");
    }
}

#[test]
fn a_negation_two_fragments_back_still_counts() {
    assert!(queues_nothing(&spotted(
        "We didn't || get to sing || hymn 72"
    )));
}

#[test]
fn a_one_word_fragment_keeps_the_negation_before_it() {
    for said in [
        "We won't sing || um || hymn 72",
        "We won't sing || and || hymn 72",
        "I don't think || um || we'll sing hymn 72",
    ] {
        assert!(
            queues_nothing(&spotted(said)),
            "{said}: {:?}",
            spotted(said)
        );
    }
}

fn spotted_at(fragments: &[(&str, f64)]) -> Vec<String> {
    let mut spotter = SongSpotter::new();
    let t0 = Instant::now();
    let mut out = Vec::new();
    for &(text, secs) in fragments {
        for query in spotter.spot_at(text, t0 + Duration::from_secs_f64(secs)) {
            out.push(match query {
                SongQuery::HymnNumber { number, .. } => format!("hymn {number}"),
                SongQuery::HymnCard { number, .. } => format!("card hymn {number}"),
                SongQuery::Title(t) if t.cued => format!("title {}", t.text),
                SongQuery::Title(t) => format!("card {}", t.text),
                SongQuery::HymnCode { code, .. } => format!("code {code}"),
            });
        }
    }
    out
}

#[test]
fn a_hedge_before_a_call_split_at_a_pause_keeps_it_a_card() {
    for said in [
        "I don't really think || we'll sing hymn 72",
        "I really don't think personally || we will sing hymn 72",
        "I don't think that || given the time || we'll sing hymn 72",
        "I don't think, || we'll sing hymn 72",
    ] {
        assert!(
            queues_nothing(&spotted(said)),
            "{said}: {:?}",
            spotted(said)
        );
    }
}

#[test]
fn a_comma_does_not_end_a_negation() {
    for said in [
        "I don't think, uh, we'll sing hymn 72.",
        "I don't think, honestly, the choir will sing hymn 72",
    ] {
        assert!(
            queues_nothing(&spotted(said)),
            "{said}: {:?}",
            spotted(said)
        );
    }
}

#[test]
fn a_negation_holds_across_a_pause_up_to_twelve_seconds() {
    let said = [
        ("I don't think we have time to sing", 0.0),
        ("hymn 72", 10.5),
    ];
    assert!(
        queues_nothing(&spotted_at(&said)),
        "{:?}",
        spotted_at(&said)
    );
    let said = [
        ("I don't think we have time to sing", 0.0),
        ("hymn 72", 13.0),
    ];
    assert_eq!(spotted_at(&said), ["hymn 72"]);
}

#[test]
fn a_title_after_a_negated_call_is_not_cued() {
    for said in [
        "I don't think we'll sing Amazing Grace.",
        "I don't think the choir will sing How Great Thou Art.",
    ] {
        assert!(
            queues_nothing(&spotted(said)),
            "{said}: {:?}",
            spotted(said)
        );
        assert!(
            spotted(said).iter().all(|found| found.starts_with("card ")),
            "{said}"
        );
    }
}

#[test]
fn a_call_the_choir_made_last_week_is_a_card() {
    assert_eq!(
        spotted("Last week the choir led us in hymn 72"),
        ["card hymn 72"]
    );
}

#[test]
fn plain_calls_still_queue() {
    assert_eq!(spotted("Let us sing hymn 72."), ["hymn 72"]);
    assert_eq!(spotted("Our last hymn is 72"), ["hymn 72"]);
    assert_eq!(spotted("for our last hymn let us sing 72"), ["hymn 72"]);
    assert_eq!(spotted("Don't be shy let's sing hymn 72"), ["hymn 72"]);
}

#[test]
fn a_number_split_from_its_title_is_still_the_hymn() {
    for said in [
        "We will sing hymn || 72 Great is thy faithfulness.",
        "Hymn || 72 Great is thy faithfulness",
        "we will sing hymn || 72 great is thy faithfulness",
    ] {
        assert_eq!(spotted(said), ["hymn 72"], "{said}");
    }
    for said in [
        "We will sing hymn || 72 people came last week",
        "hymn || 2 things",
    ] {
        assert!(spotted(said).is_empty(), "{said}: {:?}", spotted(said));
    }
    // A number that does not open the fragment is no title for the hymn before it.
    let said = "Hymn 120. || then 2 ushers will collect the offering";
    assert_eq!(spotted(said), ["hymn 120"]);
}

#[test]
fn talk_after_as_we_sing_is_no_title() {
    for said in [
        "Let us sing hymn 72. || And as we sing, ushers will come forward for the offering.",
        "As we sing, think about his greatness.",
    ] {
        assert!(
            spotted(said)
                .iter()
                .all(|found| !found.starts_with("title ")),
            "{said}"
        );
    }
}

#[test]
fn a_pronoun_before_a_comma_is_not_part_of_the_title() {
    assert_eq!(
        spotted("Let's sing it, Blessed Assurance."),
        ["title Blessed Assurance"]
    );
}

#[test]
fn a_hymn_word_ending_past_talk_does_not_wait_for_its_number() {
    assert!(spotted("Last week the choir led us in hymn || 72").is_empty());
}

#[test]
fn a_negation_that_does_not_govern_the_call_leaves_it_queued() {
    for said in [
        "Never mind, hymn 72",
        "Not 72, hymn 73",
        "Don't forget your envelopes as we sing hymn 72",
        "I don't think so, but we'll sing hymn 72",
        "I don't think so but we'll sing hymn 72",
        "Please stand and sing hymn 72",
        "I no go lie, we go sing hymn 72",
        "Let us sing hymn 72 and don't forget your envelopes",
    ] {
        let found = spotted(said);
        assert!(
            found.last().is_some_and(|f| f.starts_with("hymn ")),
            "{said}: {found:?}"
        );
    }
}

#[test]
fn a_negated_call_or_statement_with_a_negation_is_a_card() {
    for said in [
        "We are not singing hymn 72",
        "We will not sing hymn 72",
        "Let's not sing hymn 72",
        "Hymn 72 won't be sung today",
        "I'm not so sure we'll sing hymn 72",
        "It's not so easy to sing hymn 72",
        "We won't have so much time for hymn 72",
        "We have no choir today so we will sing hymn 72",
        "We don't have much time so our closing hymn is 72",
        "I don't think the hymn, uh, we'll sing hymn 72",
        "I'm not sure about the hymnal, uh, we'll sing hymn 72",
        "I don't think, uh, hymn 72 and hymn 73",
    ] {
        let found = spotted(said);
        assert!(
            !found.iter().any(|f| f.starts_with("hymn ")),
            "{said}: {found:?}"
        );
    }
}

#[test]
fn every_number_in_a_fragment_is_checked() {
    assert_eq!(
        spotted("We are not singing hymn 72. We will sing hymn 73."),
        ["card hymn 72", "hymn 73"]
    );
    assert!(!spotted("We will not sing hymn 72. Hymn 73 instead").contains(&"hymn 72".into()));
    assert!(!spotted("We won't sing hymn 72. Let us sing hymn 73").contains(&"hymn 72".into()));
    assert!(spotted("We won't sing hymn 72. Let us sing hymn 73").contains(&"hymn 73".into()));
    for said in [
        "Last week the choir led hymn 72 and hymn 73",
        "We won't sing || hymn 72 and hymn 73",
    ] {
        let found = spotted(said);
        assert!(
            !found.iter().any(|f| f.starts_with("hymn ")),
            "{said}: {found:?}"
        );
    }
}

#[test]
fn a_held_hymn_reads_what_comes_after_its_number() {
    for said in [
        "Hymn || 72 won't be sung today",
        "hymn || 72 is not for today",
    ] {
        assert!(
            !spotted(said).iter().any(|f| f.starts_with("hymn ")),
            "{said}"
        );
    }
    assert_eq!(
        spotted("Last week we sang hymn 105 and today we will sing hymn || 106").last(),
        Some(&"hymn 106".to_string())
    );
}

#[test]
fn past_talk_reads_the_same_for_hymns_as_for_verses() {
    for said in [
        "Two weeks ago the choir led us in hymn 72",
        "Last week, and today I want to say, we sang hymn 72",
        "Hymn 72 last week",
    ] {
        let found = spotted(said);
        assert!(
            !found.iter().any(|f| f.starts_with("hymn ")),
            "{said}: {found:?}"
        );
    }
    assert_eq!(
        spotted("We sang hymn 72 last week. Today let us sing hymn 73"),
        ["hymn 73"]
    );
}

#[test]
fn a_title_from_a_carry_is_never_a_one_word_lyric() {
    for said in [
        "Let us sing Hosanna || Loud Hosanna the little children sang",
        "We will sing Amazing || Grace after the offering",
    ] {
        assert!(
            !spotted(said).iter().any(|f| f.starts_with("title ")),
            "{said}"
        );
    }
    assert_eq!(
        spotted("Let us sing Amazing Grace || Okay, let us stand."),
        ["card Amazing Grace", "title Amazing Grace"]
    );
    assert_eq!(
        spotted("Let us sing this, Blessed Assurance."),
        ["title Blessed Assurance"]
    );
}

#[test]
fn a_number_that_is_no_hymn_number_is_not_queued() {
    for said in [
        "We will sing hymn || 1 last time church",
        "We will sing hymn || 5 o'clock is closing time",
        "Our closing hymn is hymn 300 and twenty",
    ] {
        let found = spotted(said);
        let queued = |n: &str| found.contains(&format!("hymn {n}"));
        assert!(
            !(queued("1") || queued("5") || queued("300")),
            "{said}: {found:?}"
        );
    }
}

#[test]
fn a_hedged_or_negated_hymn_call_is_a_card() {
    for said in [
        "I don't think we sing hymn 72 today",
        "Make we no sing hymn 72",
        "Make we no sing hymn 72 today",
        "Let's never ever again sing hymn 72",
        "Hymn 72 we no go sing am",
        "Nobody should sing hymn 72",
        "No one should sing hymn 72",
        "None of us should sing hymn 72",
    ] {
        assert!(
            queues_nothing(&spotted(said)),
            "{said}: {:?}",
            spotted(said)
        );
        assert!(!spotted(said).is_empty(), "{said}");
    }
    for said in [
        "Make we sing hymn 72",
        "Let's sing hymn 72",
        "We no dey sing hymn 72 again, sing hymn 73",
    ] {
        assert!(
            spotted(said).iter().any(|f| f.starts_with("hymn ")),
            "{said}"
        );
    }
}

#[test]
fn talk_before_the_comma_does_not_stop_a_hymn_call() {
    for said in [
        "The pastor said it was time, sing hymn 72",
        "I was told it was late, let us sing hymn 72",
    ] {
        assert_eq!(spotted(said), ["hymn 72"], "{said}");
    }
    assert!(queues_nothing(&spotted("We sang hymn 72 last week")));
}

#[test]
fn a_hymn_hundred_at_the_end_of_a_fragment_waits_for_the_rest() {
    let found = spotted("Hymn 300 || and twenty");
    assert!(!found.contains(&"hymn 300".to_string()), "{found:?}");
    assert!(spotted("Hymn 100. || Amen").contains(&"hymn 100".to_string()));
}

#[test]
fn a_number_before_oclock_or_a_clock_mark_is_not_a_hymn() {
    for said in [
        "Hymn 5 o'clock is closing time",
        "Hymn 5 || o'clock is closing time",
        "Hymn 5 o'clock",
        "Hymn 5 a.m.",
        "Hymn 5 p.m. is when we meet",
    ] {
        assert!(spotted(said).is_empty(), "{said}: {:?}", spotted(said));
    }
    assert_eq!(spotted("Let us sing hymn 12"), ["hymn 12"]);
}

#[test]
fn a_negation_or_deferral_after_a_comma_makes_a_hymn_a_card() {
    for said in [
        "Hymn 72, we no go sing am",
        "Hymn 72, we are not singing it today",
        "Hymn 72, we will not sing it now",
        "Hymn 72, which we are not going to sing",
        "Hymn 72, we'll get to it next week",
        "Hymn 72, we no dey sing am today",
        "Hymn 72 next Sunday",
    ] {
        assert_eq!(spotted(said), ["card hymn 72"], "{said}");
    }
    for said in [
        "Hymn 72, we love this one",
        "Hymn 72, fear not",
        "Hymn 72, I shall not want",
    ] {
        assert_eq!(spotted(said), ["hymn 72"], "{said}");
    }
}

#[test]
fn a_hymn_call_follows_the_same_subject_and_pidgin_rules_as_a_verse() {
    for said in [
        "I don't think the children sing hymn 72 today",
        "I don't think you all sing hymn 72 today",
        "I'm not sure when we sing hymn 72",
        "We no dey sing hymn 72 today",
        "Mama no wan sing hymn 72",
        "We will sing hymn 72 next Sunday",
        "Not today, we sing hymn 72 next week",
    ] {
        assert_eq!(spotted(said), ["card hymn 72"], "{said}");
    }
    for said in [
        "Let us sing hymn 72",
        "Please stand and sing hymn 72",
        "Everybody sing hymn 72",
        "Don't be shy, everybody sing hymn 72",
        "Make we sing hymn 72",
        "Church, we sing hymn 72 now",
        "Una sing hymn 72",
    ] {
        assert_eq!(spotted(said), ["hymn 72"], "{said}");
    }
}

#[test]
fn a_fragment_break_is_a_pause_for_the_subject_of_a_hymn_call() {
    assert_eq!(spotted("Don't be shy || we sing hymn 72"), ["hymn 72"]);
    assert_eq!(
        spotted("I don't have time || we sing hymn 72 now"),
        ["hymn 72"]
    );
    assert_eq!(spotted("Don't be shy we sing hymn 72"), ["card hymn 72"]);
    assert_eq!(
        spotted("I don't think || we sing hymn 72"),
        ["card hymn 72"]
    );
}

#[test]
fn digits_and_words_agree_on_a_hundred_with_tens_after_it() {
    for fragments in [
        "Hymn three hundred || and twenty",
        "Hymn 300 || and twenty",
        "Let us sing hymn 300 || and twenty",
        "Let us sing hymn 300 || and 20",
        "Let us sing hymn 300 and twenty",
        "Our closing hymn is hymn 300 and twenty",
    ] {
        let found = spotted(fragments);
        assert!(
            found.contains(&"hymn 320".to_owned()),
            "{fragments}: {found:?}"
        );
        assert!(
            !found.contains(&"hymn 300".to_owned()),
            "{fragments}: {found:?}"
        );
    }
}

#[test]
fn a_hymn_with_a_later_is_never_queued() {
    for said in [
        "Hymn 72, we'll come to it later",
        "We will sing hymn 72 later",
        "Hymn 72, not yet",
    ] {
        assert!(queues_nothing(&spotted(said)), "{said}");
    }
}

#[test]
fn a_bare_tens_after_a_hundred_is_a_card_for_the_sum() {
    assert_eq!(
        spotted("Hymn 300 || 20"),
        ["card hymn 300", "card hymn 320"]
    );
    assert_eq!(spotted("Hymn 400 || and 5"), ["card hymn 400", "hymn 405"]);
}

#[test]
fn a_verse_after_a_held_hundred_releases_it_once() {
    for fragments in [
        "Let us sing hymn 300 || Romans 8:28",
        "Hymn 300 || John 3:16",
    ] {
        let found = spotted(fragments);
        assert_eq!(
            found.iter().filter(|f| *f == "hymn 300").count(),
            1,
            "{found:?}"
        );
    }
}

#[test]
fn a_counted_noun_after_and_tens_leaves_the_hundred_a_card() {
    assert_eq!(spotted("Hymn 100 and 1 people came"), ["card hymn 100"]);
    assert_eq!(spotted("Hymn 100 and 20 people came"), ["card hymn 100"]);
}

#[test]
fn a_hymn_in_past_talk_or_said_by_someone_else_is_not_a_call() {
    for said in [
        "Last week we sang hymn 72",
        "I remember hymn 12",
        "As we said last week, let us sing hymn 72",
    ] {
        let found = spotted(said);
        if said.starts_with("As we") {
            assert_eq!(found, ["hymn 72"], "{said}");
        } else {
            assert!(queues_nothing(&found), "{said}: {found:?}");
        }
    }
}

#[test]
fn a_pidgin_no_before_a_sing_call_in_the_next_fragment_keeps_the_hymn_a_card() {
    let found = spotted("We no || sing hymn 72 today");
    assert!(queues_nothing(&found), "{found:?}");
    assert_eq!(spotted("Let us sing hymn 72"), ["hymn 72"]);
}

#[test]
fn a_pidgin_no_before_a_comma_and_a_filler_keeps_the_hymn_a_card() {
    let found = spotted("Make we no, uh, sing hymn 72");
    assert!(queues_nothing(&found), "{found:?}");
    assert_eq!(spotted("Make we sing hymn 72"), ["hymn 72"]);
}

fn hymns_queued(fragments: &str) -> Vec<String> {
    spotted(fragments)
        .into_iter()
        .filter(|found| found.starts_with("hymn "))
        .collect()
}

#[test]
fn a_deferral_or_refusal_after_a_held_hymn_is_read_as_one_fragment_reads_it() {
    for said in [
        "Hymn 72, || after the sermon",
        "Hymn 72, || we'll sing it after the sermon",
        "Hymn 72, || after the service",
        "Hymn 72, || later in the service",
        "Hymn 72, || it's not in the new hymnal",
        "Hymn 72, || e no dey for the book",
    ] {
        assert!(hymns_queued(said).is_empty(), "{said}: {:?}", spotted(said));
    }
    assert_eq!(spotted("Hymn 72, after the sermon"), ["card hymn 72"]);
    // "Later" puts the hymn off, or opens talk of something else.
    assert_eq!(spotted("Let's sing hymn 72, later"), ["card hymn 72"]);
    assert_eq!(spotted("Let's sing hymn 72, later we will hear the choir"), ["hymn 72"]);
    assert_eq!(
        spotted("Hymn 72, it is not in the new hymnal"),
        ["card hymn 72"]
    );
}

#[test]
fn a_number_said_again_or_taken_back_in_the_next_fragment() {
    assert_eq!(hymns_queued("Hymn 72, || 72"), ["hymn 72"]);
    assert_eq!(hymns_queued("Hymn 72, || number 72"), ["hymn 72"]);
    assert_eq!(hymns_queued("Hymn 72, || not 72, 73"), ["hymn 73"]);
    assert_eq!(spotted("Hymn 72, not 72, 73"), ["hymn 73"]);
    assert_eq!(spotted("Hymn 72, not 72, number 73"), ["hymn 73"]);
}

#[test]
fn a_round_hundred_with_and_tens_is_summed_with_or_without_a_comma() {
    for said in [
        "Hymn 300 || and 20",
        "Hymn 300, || and 20",
        "Hymn 300, and 20",
        "Let's sing hymn 300, and 20",
    ] {
        assert_eq!(
            spotted(said).last().map(String::as_str),
            Some("hymn 320"),
            "{said}"
        );
        assert!(
            !spotted(said).iter().any(|found| found.contains(" 20")),
            "{said}"
        );
    }
    for said in [
        "Hymn 300, || and 20 next week",
        "Hymn 300 || and 20 next week",
    ] {
        assert!(hymns_queued(said).is_empty(), "{said}: {:?}", spotted(said));
        assert!(
            spotted(said).contains(&"card hymn 320".to_string()),
            "{said}"
        );
    }
    assert_eq!(spotted("Hymn 100, verse 3"), ["hymn 100"]);
    assert_eq!(
        hymns_queued("Hymn 300 || and 2 more announcements"),
        ["hymn 300"]
    );
}

#[test]
fn a_title_ending_on_a_comma_is_held_for_a_refusal_or_deferral() {
    for said in [
        "Let's sing Amazing Grace, we won't sing it today",
        "Let's sing Amazing Grace, || we won't sing it today",
        "Let's sing Amazing Grace, || later",
        "Let's sing Amazing Grace, || not now",
    ] {
        assert!(
            spotted(said).iter().all(|found| found.starts_with("card ")),
            "{said}"
        );
    }
    for said in [
        "Let's sing Amazing Grace, || amen",
        "Let's sing Amazing Grace, church, || everybody stand",
        "Let's sing Abide With Me, || fast falls the eventide",
    ] {
        assert!(
            spotted(said)
                .iter()
                .any(|found| found.starts_with("title ")),
            "{said}"
        );
        assert!(
            !spotted(said).iter().any(|found| found.contains("stand")),
            "{said}"
        );
    }
}

#[test]
fn a_time_word_inside_a_title_stays_in_it() {
    for title in [
        "I Know Who Holds Tomorrow",
        "Morning Has Broken",
        "Sweet Hour of Prayer",
        "Abide With Me",
        "Until Then",
        "Some Glad Morning",
    ] {
        assert_eq!(titles(&[&format!("Let's sing {title}")]), [title]);
    }
    assert_eq!(
        titles(&["Let's sing Amazing Grace after the sermon"]),
        ["Amazing Grace"]
    );
    assert_eq!(
        titles(&["Let's sing Amazing Grace next week"]),
        ["Amazing Grace"]
    );
    let named = titles(&["Let's sing Amazing Grace, Brethren, Blessed Assurance"]);
    assert_eq!(named, ["Amazing Grace"]);
}

#[test]
fn a_lyric_or_a_refused_stanza_after_a_title_does_not_take_the_song_back() {
    assert_eq!(
        cued(&["Let's sing Because He Lives", "I can face tomorrow"]).last(),
        Some(&("Because He Lives".to_string(), true)),
    );
    assert_eq!(
        cued(&[
            "Let's sing Blessed Assurance",
            "we're not singing the last verse"
        ])
        .last(),
        Some(&("Blessed Assurance".to_string(), true)),
    );
    let found = cued(&["Let us sing Blessed Assurance and do not be late next week"]);
    assert!(found.iter().all(|(_, cued)| !cued), "{found:?}");
}

#[test]
fn a_hymn_reads_the_words_after_it_as_a_verse_does() {
    for said in [
        "Hymn 72, it's not our hymn today",
        "Hymn 72 will not be sung",
        "Hymn 72, it's not in the new hymnal",
        "After the sermon we'll sing hymn 45.",
        "After the announcements we'll sing hymn 86",
        "On Easter Sunday we sing hymn 72",
    ] {
        assert_eq!(spotted(said).len(), 1, "{said}");
        assert!(spotted(said)[0].starts_with("card"), "{said}");
    }
    for (said, number) in [
        ("Let us sing hymn 72, it is not long", 72),
        ("Hymn 72, it's not a hard one", 72),
        ("Let us sing hymn 72, e no easy o", 72),
        ("Before we go, let's sing hymn 45", 45),
    ] {
        assert_eq!(spotted(said), [format!("hymn {number}")], "{said}");
    }
}

#[test]
fn a_hymn_held_on_not_or_and_reads_the_next_fragment_as_one_would() {
    assert!(spotted("Hymn 72, not || 72, 73")
        .iter()
        .all(|found| found.starts_with("card")));
    assert!(spotted("Hymn 72, and || 73").contains(&"card hymn 73".to_owned()));
    assert!(spotted("Hymn 72, and || please stand.").contains(&"hymn 72".to_owned()));
    assert!(spotted("Hymn 72, they\u{2019}re not || singing it today")
        .iter()
        .all(|found| !found.starts_with("hymn")));
    assert!(spotted("Hymn 300, and || 20").contains(&"hymn 320".to_owned()));
    let both = spotted("Let us sing hymn 72, and || hymn 73");
    assert!(["hymn 72", "hymn 73"]
        .iter()
        .all(|said| both.contains(&said.to_string())));
}

#[test]
fn a_title_that_ends_on_not_or_a_refusing_start_waits_for_the_next_fragment() {
    for (first, next) in [
        ("Let us sing Amazing Grace, not", "today"),
        (
            "Let us sing Amazing Grace, we\u{2019}re not",
            "singing it today",
        ),
    ] {
        let got = cued(&[first, next]);
        assert!(got.iter().all(|(_, cued)| !cued), "{first}: {got:?}");
    }
}

#[test]
fn a_refusal_clause_never_makes_a_title() {
    for second in [
        "actually we will not sing it, the choir will do the verses",
        "no, we are not singing that hymn today",
        "not this song, sorry",
    ] {
        let got = cued(&["Let's sing Amazing Grace", second]);
        let plain = got
            .iter()
            .all(|(text, cued)| text == "Amazing Grace" && !cued);
        assert!(plain, "{second}: {got:?}");
    }
    let got = cued(&["Let's sing Amazing Grace", "we won't sing the last verse"]);
    assert!(got.iter().any(|(_, cued)| *cued), "{got:?}");
}

#[test]
fn a_hymn_number_after_a_turn_to_him_with_me_is_a_hymn() {
    assert_eq!(numbers("Turn with me to him 459."), [459]);
    for books in ["hymn books", "hymnbooks", "hymnals"] {
        assert_eq!(numbers(&format!("Take your {books} to him 54.")), [54], "{books}");
    }
    assert_eq!(numbers("Open with me to him 100."), [100]);
    // A comma starts afresh, so the call before it is no part of what is said to him.
    assert_eq!(numbers("Church, him number 72."), [72]);
    assert_eq!(numbers("Let us all turn to him 300."), [300]);
    for talk in [
        "Turn to him in prayer for 2 minutes.",
        "Turn with me to him who loved us 2000 years ago.",
        "Open your heart to him 1 more time.",
        "Turn to him 7 days a week.",
        "Give him 5 cedis.",
    ] {
        assert_eq!(numbers(talk), Vec::<i32>::new(), "{talk}");
    }
}

#[test]
fn a_number_called_in_the_fragment_after_a_hymn_book_is_a_hymn() {
    for (books, call, number) in [
        (
            "Brethren, kindly take your hymn book.",
            "We are singing 357.",
            357,
        ),
        ("Please take your hymnals.", "We'll be singing 462.", 462),
        (
            "Brothers and sisters, reach for your hymn books.",
            "Let's go to 100.",
            100,
        ),
        (
            "Kindly pick up the SDA hymnal.",
            "We are singing 108 this morning.",
            108,
        ),
        ("Get your hymn books ready.", "Our first song is 300.", 300),
        ("Everybody take a hymnal.", "Turn to 250.", 250),
    ] {
        assert_eq!(
            numbers_by_fragment(&[books, call]),
            [(1, number)],
            "{books} / {call}"
        );
    }
    for (books, talk) in [
        ("Take your hymn books.", "We have 3 visitors today."),
        (
            "Please take your hymnals.",
            "I want to share 2 things with you.",
        ),
        ("Take your hymnals.", "We are singing in 5 minutes."),
        ("Take your hymn books.", "Read with me John 3:16."),
        ("Open your hymnals.", "We are on page 12 of the bulletin."),
        (
            "My grandmother kept her hymn book for 40 years.",
            "She sang 3 songs every morning.",
        ),
    ] {
        assert_eq!(
            spotted(&format!("{books} || {talk}")),
            Vec::<String>::new(),
            "{books} / {talk}"
        );
    }
}

#[test]
fn a_title_announced_with_another_verb_than_sing_is_a_call() {
    for (said, title) in [
        (
            "The choir will now minister Balm in Gilead.",
            "Balm in Gilead",
        ),
        (
            "Let's worship the King with Crown Him With Many Crowns.",
            "Crown Him With Many Crowns",
        ),
        (
            "The praise team will now lead us in Great Is Thy Faithfulness.",
            "Great Is Thy Faithfulness",
        ),
        (
            "The youth will bless us with Blessed Assurance.",
            "Blessed Assurance",
        ),
        (
            "We'll be praising God with Rock of Ages this morning.",
            "Rock of Ages",
        ),
        (
            "Sister Ama will take us through What a Friend We Have in Jesus.",
            "What a Friend We Have in Jesus",
        ),
        (
            "The choir will usher us in with Standing on the Promises.",
            "Standing on the Promises",
        ),
        ("Let us glorify God with Rock of Ages.", "Rock of Ages"),
    ] {
        assert_eq!(cued(&[said]), [(title.to_string(), true)], "{said}");
    }
    for talk in [
        "The Lord will bless us with peace in this new year.",
        "Let's worship the King with our whole heart.",
        "The elders will now lead us in prayer.",
        "The choir will minister to the sick after service.",
        "We praise God with the Holy Spirit in our midst.",
        "Pastor will take us through Romans this quarter.",
        "God has blessed us with Jesus Christ His Son.",
        "Moses will lead us into the Promised Land.",
    ] {
        assert_eq!(titles(&[talk]), Vec::<String>::new(), "{talk}");
    }
}

#[test]
fn a_group_spoken_to_before_the_call_is_a_singer() {
    for (said, title) in [
        (
            "Children, sing This Little Light of Mine.",
            "This Little Light of Mine",
        ),
        (
            "Youth, give us Stand Up, Stand Up for Jesus.",
            "Stand Up Stand Up for Jesus",
        ),
        ("Everybody, sing Amazing Grace.", "Amazing Grace"),
        ("Everybody, sing Amazing Grace with me.", "Amazing Grace"),
        ("Let's sing Blessed Assurance with us.", "Blessed Assurance"),
        (
            "Mummies, lead us in What a Friend We Have in Jesus.",
            "What a Friend We Have in Jesus",
        ),
        (
            "Church, sing It Is Well With My Soul.",
            "It Is Well With My Soul",
        ),
    ] {
        assert_eq!(cued(&[said]), [(title.to_string(), true)], "{said}");
    }
    for talk in [
        "Children, sing to the Lord a new song.",
        "Everybody, give us a clap offering.",
        "Youth, give us your attention for a moment.",
        "Church, sing it like you mean it.",
        "Mummies, lead us in the closing prayer.",
    ] {
        assert_eq!(titles(&[talk]), Vec::<String>::new(), "{talk}");
    }
    for (said, title) in [
        ("Let's sing Abide with me.", "Abide with me"),
        ("Let's sing Jesus Walk With Me.", "Jesus Walk With Me"),
    ] {
        assert_eq!(titles(&[said]), [title], "{said}");
    }
    assert_eq!(titles(&["Church, sing it with me."]), Vec::<String>::new());
}

#[test]
fn a_few_words_about_the_song_can_stand_between_the_call_and_its_title() {
    for (said, title) in [
        (
            "Let's sing that old song, Softly and Tenderly.",
            "Softly and Tenderly",
        ),
        (
            "Let's sing that old hymn, The Old Rugged Cross.",
            "The Old Rugged Cross",
        ),
        (
            "We'll sing the hymn of the month, Great Is Thy Faithfulness.",
            "Great Is Thy Faithfulness",
        ),
        (
            "Choir, give us that classic, Blessed Assurance.",
            "Blessed Assurance",
        ),
        (
            "Let's sing our theme song, To God Be the Glory.",
            "To God Be the Glory",
        ),
        (
            "Let us sing that beautiful hymn, It Is Well With My Soul.",
            "It Is Well With My Soul",
        ),
    ] {
        assert_eq!(cued(&[said]), [(title.to_string(), true)], "{said}");
    }
    for talk in [
        "Let's sing that old song again.",
        "Let's sing that old song, Brother Kwame.",
        "Give us that classic, you know the one.",
        "Let's sing that song, Pastor Mensah, before you preach.",
    ] {
        assert_eq!(titles(&[talk]), Vec::<String>::new(), "{talk}");
    }
}

fn whole_titles(fragments: &[&str]) -> Vec<(String, bool, bool)> {
    let mut spotter = SongSpotter::new();
    fragments
        .iter()
        .flat_map(|text| spotter.spot(text))
        .filter_map(|query| match query {
            SongQuery::Title(title) => Some((title.text, title.cued, title.whole)),
            SongQuery::HymnNumber { .. }
            | SongQuery::HymnCard { .. }
            | SongQuery::HymnCode { .. } => None,
        })
        .collect()
}

#[test]
fn a_title_said_alone_after_a_call_to_worship_is_a_guess() {
    for (lead, said, title) in [
        (
            "Everybody.",
            "'Tis so sweet to trust in Jesus.",
            "'Tis so sweet to trust in Jesus",
        ),
        (
            "Clap your hands, church.",
            "Power in the blood.",
            "Power in the blood",
        ),
        (
            "Let's go down on our knees.",
            "Fill my cup, Lord.",
            "Fill my cup, Lord",
        ),
        (
            "Let's all stand.",
            "Great is thy faithfulness.",
            "Great is thy faithfulness",
        ),
        (
            "Lift your voices, church.",
            "What a friend we have in Jesus.",
            "What a friend we have in Jesus",
        ),
        ("All together now.", "Rock of ages.", "Rock of ages"),
        (
            "Everyone, on your feet.",
            "Standing on the promises.",
            "Standing on the promises",
        ),
    ] {
        assert_eq!(
            whole_titles(&[lead, said]),
            [(title.to_string(), false, true)],
            "{lead} / {said}"
        );
    }
    for talk in [
        &[
            "The prophet wrote in Lamentations,",
            "Great is thy faithfulness.",
        ][..],
        &["How is your soul today?", "It is well."],
        &[
            "When I was little my mother told me one thing.",
            "Jesus loves me.",
        ],
        &["Amazing grace!"],
        &["And the children sang,", "Jesus loves me."],
        &["Rock of ages."],
        &["Somebody say amen.", "Great is thy faithfulness."],
        &["Together, church!", "One thing alone may not look good."],
        &[
            "Let us stand for the reading of God's word.",
            "The Lord is my shepherd.",
        ],
        &["Let's bow our heads for prayer.", "Lord, we thank you."],
        &["Let's all stand.", "We will read from Psalm 23."],
    ] {
        assert_eq!(titles(talk), Vec::<String>::new(), "{talk:?}");
    }
}

#[test]
fn a_low_number_after_a_call_is_a_card() {
    // "Sing 9" may count verses, where nobody sings ten.
    assert_eq!(kinds(&spot("let us sing 9")), [(9, false)]);
    assert_eq!(kinds(&spot("let us sing 10")), [(10, true)]);
}

#[test]
fn a_time_said_long_before_the_song_still_announces_it() {
    let title = |cued| Some(("Amazing Grace".to_string(), cued));
    assert_eq!(
        cued_title("We will all come together as one body and sing Amazing Grace."),
        title(true)
    );
    assert_eq!(
        cued_title("Tonight at 7, we will all come together as one body and sing Amazing Grace."),
        title(false)
    );
}

#[test]
fn the_choir_will_sing_waits_for_a_title_in_any_case() {
    // "Will sing" alone waits for a capital, and "choir will sing" says more.
    assert_eq!(
        titles(&["The choir will sing", "amazing grace"]),
        ["amazing grace"]
    );
    assert_eq!(
        titles(&["Kofi will sing", "Amazing Grace"]),
        ["Amazing Grace"]
    );
    assert_eq!(
        titles(&["Kofi will sing", "amazing grace"]),
        Vec::<String>::new()
    );
}

/// Each new piece of a call gives the speaker the full wait again, counted from that piece.
#[test]
fn a_call_that_keeps_coming_in_pieces_is_waited_for_from_its_last_piece() {
    // "Hymn", then "number", then the number itself 28 seconds after the first word.
    let got = run(&[("let us sing hymn", 0), ("number", 14), ("forty five", 28)]);
    assert_eq!(said_numbers(&got[2]), [45], "{got:?}");
    // "Four" came late and could still grow.
    let got = run(&[
        ("let us sing hymn", 0),
        ("four", 14),
        ("hundred and six", 22),
    ]);
    assert_eq!(said_numbers(&got[2]), [406], "{got:?}");
    // A title taken back, then the right one after a pause.
    let got = run(&[
        ("Let us sing Amazing Grace,", 0),
        ("my bad", 8),
        ("Blessed Assurance", 24),
    ]);
    assert_eq!(named(&got[2]), ["Blessed Assurance"], "{got:?}");
}

fn said_numbers(found: &[SongQuery]) -> Vec<i32> {
    kinds(found).into_iter().map(|(number, _)| number).collect()
}

fn named(found: &[SongQuery]) -> Vec<&str> {
    found
        .iter()
        .filter_map(|query| match query {
            SongQuery::Title(title) => Some(title.text.as_str()),
            _ => None,
        })
        .collect()
}

/// "Children of the Heavenly King, let's stand" names a hymn or the people spoken to, so only a
/// title the songbook has word for word may take it. A title said to nobody needs no such care.
#[test]
fn a_head_that_may_be_the_room_only_counts_as_a_whole_title() {
    for (said, whole) in [
        ("Children of the Heavenly King, let us sing.", true),
        ("Rock of Ages, let us sing.", false),
    ] {
        let found = whole_titles(&[said]);
        assert_eq!(
            found.iter().map(|title| title.2).collect::<Vec<_>>(),
            [whole],
            "{said}: {found:?}"
        );
    }
}

#[test]
fn a_title_that_comes_long_after_its_call_is_only_a_card() {
    for (at, cued) in [(4, true), (14, false)] {
        let got = run(&[("Let us sing", 0), ("Amazing Grace, church.", at)]);
        let SongQuery::Title(title) = &got[1][0] else {
            panic!("{got:?}");
        };
        assert_eq!((&*title.text, title.cued), ("Amazing Grace", cued), "{at}");
    }
}
