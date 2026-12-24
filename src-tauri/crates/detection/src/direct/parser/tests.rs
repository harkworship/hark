use super::address::{parse_address, Address};
use super::after_item::{negates_after, says_no_after};
use super::before_item::told_to_others;
use super::clauses::clause_words;
use super::holds::{ends_on, trails_off, unfinished};
use super::later::{defers, defers_item, opens_deferred};
use super::numbers::{chapter_before, number_prefix};
use super::put_offs::{puts_off, PutOff};
use super::refusals::after_refusal;
use super::tokens::tokenize;

#[test]
fn every_number_word_and_its_ordinal_is_read() {
    let words = [
        ("one", "first"),
        ("two", "second"),
        ("three", "third"),
        ("four", "fourth"),
        ("five", "fifth"),
        ("six", "sixth"),
        ("seven", "seventh"),
        ("eight", "eighth"),
        ("nine", "ninth"),
        ("ten", "tenth"),
        ("eleven", "eleventh"),
        ("twelve", "twelfth"),
        ("thirteen", "thirteenth"),
        ("fourteen", "fourteenth"),
        ("fifteen", "fifteenth"),
        ("sixteen", "sixteenth"),
        ("seventeen", "seventeenth"),
        ("eighteen", "eighteenth"),
        ("nineteen", "nineteenth"),
        ("twenty", "twentieth"),
        ("thirty", "thirtieth"),
        ("forty", "fortieth"),
        ("fifty", "fiftieth"),
        ("sixty", "sixtieth"),
        ("seventy", "seventieth"),
        ("eighty", "eightieth"),
        ("ninety", "ninetieth"),
    ];
    for ((word, ordinal), value) in words.into_iter().zip((1..20).chain((20..100).step_by(10))) {
        assert_eq!(number_prefix(word), Some((value, "")), "{word}");
        let said = format!("the {ordinal} chapter of");
        assert_eq!(chapter_before(&tokenize(&said), &said), Some(value), "{said}");
    }
}

#[test]
fn a_time_phrase_after_a_bare_clause_or_two_opens_a_deferral() {
    for said in [
        "next sunday, turn to",
        "brothers and sisters, next sunday, turn to",
        "so, tomorrow, turn to",
        "church, not today, turn to",
        "tomorrow at the youth service, turn to",
        "on sunday evening, turn to",
        "in two weeks, turn to",
        "later this evening, turn to",
    ] {
        assert!(opens_deferred(said), "{said}");
    }
    for said in [
        "not today, satan, turn to",
        "please don't be late next sunday, turn to",
        "when i was a boy we said next week, turn to",
        "turn to",
    ] {
        assert!(!opens_deferred(said), "{said}");
    }
}

#[test]
fn it_is_not_is_a_refusal_unless_only_or_about_follows() {
    for said in [
        "it's not the verse i want",
        "it is not in the hymnal",
        "it's not for today",
    ] {
        let words = clause_words(said);
        assert!(says_no_after(&words, true), "{said}");
    }
    for said in ["it's not only about love", "it is not just about love"] {
        let words = clause_words(said);
        assert!(!says_no_after(&words, true), "{said}");
    }
}

#[test]
fn an_after_the_noun_phrase_defers_the_item() {
    for said in [
        "after the service",
        "after the sermon",
        "later in the service",
    ] {
        let words = clause_words(said);
        assert!(defers_item(&words, true, false), "{said}");
    }
    assert!(!defers_item(
        &clause_words("i can face tomorrow"),
        true,
        false
    ));
}

#[test]
fn a_service_part_a_calendar_day_or_an_event_defers() {
    for said in [
        "after the sermon",
        "after our offering",
        "after my message",
        "this wednesday",
        "in a fortnight",
        "in two weeks",
        "on christmas eve",
        "on good friday",
        "at easter",
        "in december",
        "at the youth service",
        "at bible study",
        "during the carol service",
        "next sabbath",
        "on sabbath",
        "we will sing it next sabbath",
        "not this sabbath",
    ] {
        assert!(defers(&clause_words(said)).is_some(), "{said}");
    }
    for said in [
        "this morning",
        "now",
        "at this time",
        "before we pray",
        "before we go",
        "after the flesh",
        "after the order of melchisedec",
        "in three days",
        "this sunday",
        "this sabbath",
        "preached to them the next sabbath",
        "on the sabbath day",
    ] {
        assert!(defers(&clause_words(said)).is_none(), "{said}");
    }
}

#[test]
fn a_feast_or_service_defers_only_after_a_time_word_and_not_with_this() {
    for said in [
        "on good friday",
        "at the youth service",
        "for christmas",
        "in december",
    ] {
        assert!(defers(&clause_words(said)).is_some(), "{said}");
    }
    for said in [
        "on this good friday",
        "welcome to the youth service",
        "this easter",
    ] {
        assert!(defers(&clause_words(said)).is_none(), "{said}");
    }
    for said in ["after the sermon, ", "after our offering, "] {
        assert!(opens_deferred(said), "{said}");
    }
    for said in ["after the prayer, turn to", "after the reading, let us"] {
        assert!(opens_deferred(said), "{said}");
    }
}

#[test]
fn after_a_communion_or_a_benediction_defers_and_not_with_a_time_defers() {
    for said in [
        "after the communion",
        "after the lord's supper",
        "after the benediction",
        "not this morning",
        "not tonight",
        "not this sunday",
        "not this week",
        "not this time",
    ] {
        assert!(defers(&clause_words(said)).is_some(), "{said}");
    }
    for said in ["not this one", "not this verse"] {
        assert!(defers(&clause_words(said)).is_none(), "{said}");
    }
}

#[test]
fn a_fragment_ending_on_a_bare_speaker_word_trails_off() {
    for said in [
        "John 3:16, we",
        "John 3:16, we're",
        "John 3:16, I'm",
        "John 3:16, they're",
        "John 3:16, we'll",
        "John 3:16, I'll",
        "John 3:16, I",
    ] {
        assert!(trails_off(&tokenize(said)), "{said}");
    }
    for said in [
        "John 3:16, I'm so glad",
        "John 3:16, all of it",
        "John 3:16, read it",
    ] {
        assert!(!trails_off(&tokenize(said)), "{said}");
    }
}

#[test]
fn a_full_stop_ends_the_clause_that_would_hold_an_item() {
    for said in [", we", ", brethren, not", ", but"] {
        assert!(unfinished(&tokenize(said)), "{said}");
    }
    for said in ["", ".", ". We", ". But"] {
        assert!(!unfinished(&tokenize(said)), "{said}");
    }
}

#[test]
fn only_a_not_before_the_verse_just_read_turns_it_down() {
    let left = |said: &str| after_refusal(&tokenize(said), false, (3, 16)).map(<[_]>::len);
    let right_one = Some(tokenize("3:18").len());
    assert_eq!(left("not 3:16, 3:18"), right_one);
    assert_eq!(left("no be 3:16, na 3:18"), right_one);
    assert_eq!(left("not 16"), Some(0));
    for said in ["3:16, 3:18", "16", "not 3:17, 3:18", "not 4:16"] {
        assert_eq!(left(said), None, "{said}");
    }
}

#[test]
fn a_speaker_with_nt_after_an_item_refuses_only_at_the_start_of_the_clause() {
    for said in [
        "we don't read it today",
        "we won't sing it",
        "i'm not reading it",
        "we don't sing it this week",
    ] {
        assert!(negates_after(&format!(", {said}")), "{said}");
    }
    for said in [
        "we don't deserve it",
        "i can't do it on my own",
        "i don't care what the doctor said",
        "i don't know about you, but",
        "it is not something we have seen",
    ] {
        assert!(!negates_after(&format!(", {said}")), "{said}");
    }
}

#[test]
fn a_fragment_ends_on_and_or_trails_off_with_any_apostrophe() {
    assert!(ends_on("John 3:16, And", "and"));
    assert!(!ends_on("John 3:16, and so", "and"));
    for said in [
        "John 3:16, they're not",
        "John 3:16, we\u{2019}re not",
        "John 3:16, and",
    ] {
        assert!(trails_off(&tokenize(said)), "{said}");
    }
}

#[test]
fn a_not_after_an_item_refuses_it_only_with_a_time_a_speaker_a_call_or_its_role() {
    for said in [
        "it is not our text today",
        "it's not the verse i want",
        "this is not the reading",
        "it is not in the new hymnal",
        "is not our text today",
        "we are not reading it today",
        "we're not going to read it",
        "not today",
        "will not be sung",
        "is not",
    ] {
        assert!(negates_after(said), "{said}");
        assert!(negates_after(&format!(", {said}")), ", {said}");
    }
    for said in [
        "it is not by might",
        "it's not you who chose me",
        "this is not of yourselves",
        "this is not the end",
        "it is not a long verse",
        "e no easy o",
        "it's not hard to find",
    ] {
        assert!(!negates_after(said), "{said}");
        assert!(!negates_after(&format!(", {said}")), ", {said}");
    }
}

#[test]
fn the_words_after_a_reference_are_read_past_every_form_of_it() {
    for said in [
        " verse 16 is not our text today",
        " 3 verse 16, not today",
        " chapter 3 verse 16, not today",
        " 3 v 16, not today",
        " three sixteen, not today",
        " 28 to 30 is not our text today",
        " 3:16 and 17 is not our text today",
        " three sixteen we will read later",
    ] {
        assert!(negates_after(said), "{said}");
    }
    assert!(!negates_after(" 3 verse 16, it's not by might"));
}

#[test]
fn an_address_word_is_no_name_told_off_in_either_order() {
    for word in [
        "church",
        "brethren",
        "saints",
        "family",
        "everybody",
        "beloved",
        "brother",
    ] {
        assert!(
            opens_deferred(&format!("not today, {word}, turn to")),
            "{word}"
        );
        assert!(
            opens_deferred(&format!("{word}, not today, turn to")),
            "{word}"
        );
    }
    assert!(!opens_deferred("not today, satan, turn to"));
}

#[test]
fn a_fragment_ending_on_not_or_and_after_an_item_is_held_like_a_comma() {
    for said in [
        "John 3:16, not",
        "Hymn 300, and",
        "Hymn 72, not",
        "John 3:16, we're not",
        "John three sixteen, not",
    ] {
        assert!(trails_off(&tokenize(said)), "{said}");
    }
    for said in ["Isaiah 41:10, fear not", "John 3:16, it is well"] {
        assert!(!trails_off(&tokenize(said)), "{said}");
    }
}

fn range_of(said: &str) -> Option<(Option<i32>, i32, Option<i32>)> {
    match parse_address(&tokenize(said), false)? {
        Address::Verse {
            chapter,
            first,
            end,
            ..
        } => Some((chapter, first, end)),
        _ => None,
    }
}

#[test]
fn a_range_may_run_to_the_end_of_a_verse_or_all_the_way_to_it() {
    for (said, want) in [
        ("16 from verse 15 to the end of verse 18", (16, 15, 18)),
        ("2 from verse 8 until verse 14", (2, 8, 14)),
        ("91 verse 1 down to the end of verse 6", (91, 1, 6)),
        ("1 verse 1 all the way to verse 14", (1, 1, 14)),
        ("8:31 all the way down to 39", (8, 31, 39)),
    ] {
        let (chapter, first, end) = want;
        assert_eq!(
            range_of(said),
            Some((Some(chapter), first, Some(end))),
            "{said}"
        );
    }
    // "the end of the chapter" names no verse.
    assert_eq!(
        range_of("3:16 to the end of the chapter"),
        Some((Some(3), 16, None))
    );
}

#[test]
fn a_comma_verse_may_close_with_for_us_or_please() {
    for said in [
        "29, 11 for us",
        "10, 9 please",
        "46, 10 with me",
        "41, 10 this morning",
    ] {
        assert!(
            range_of(said).is_some_and(|(_, first, _)| first > 1),
            "{said}"
        );
    }
    for said in [
        "14, 6 chairs are missing",
        "12, 5 pm for the rehearsal",
        "23, 4 for the ushers",
    ] {
        assert_eq!(range_of(said), None, "{said}");
    }
}

#[test]
fn a_list_may_name_its_next_chapter_in_words() {
    for said in [
        "9:6, and chapter 53 verse 3",
        "5:8 and also chapter 53 verse 3",
        "1:1, then chapter 53 verse 3",
    ] {
        let Some(Address::Verse { also, .. }) = parse_address(&tokenize(said), false) else {
            panic!("{said}");
        };
        assert_eq!(also.len(), 1, "{said}");
    }
    let said = "3:16, and chapter 2 of the study guide";
    let Some(Address::Verse { also, .. }) = parse_address(&tokenize(said), false) else {
        panic!("{said}");
    };
    assert!(also.is_empty());
}

#[test]
fn asking_the_room_to_wait_holds_the_item() {
    for said in [
        "We will sing that later",
        "The pastor said wait for me",
        "we must wait for the choir",
        "Please make una chill",
        "First let us pray",
        "come back to it",
        "small time",
    ] {
        assert_eq!(puts_off(&tokenize(said)), Some(PutOff::Wait), "{said}");
    }
}

#[test]
fn a_sermon_that_says_wait_stop_or_first_holds_nothing() {
    for said in [
        "Jesus said wait for me",
        "you must wait for your season",
        "Don't wait for tomorrow",
        "Stop! God so loved the world",
        "Stop and think about it",
        "Second Timothy",
        "First, let us pray",
        "come back to Jesus",
        "more time with God",
    ] {
        assert_eq!(puts_off(&tokenize(said)), None, "{said}");
    }
}

#[test]
fn instead_names_an_item_in_a_few_words_and_never_in_a_story() {
    for said in ["we'll do hosanna instead", "we sing for rain instead"] {
        assert_eq!(puts_off(&tokenize(said)), Some(PutOff::Instead), "{said}");
    }
    for said in [
        "we will sing that beautiful old hosanna instead",
        "we prayed for rain instead",
    ] {
        assert_eq!(puts_off(&tokenize(said)), None, "{said}");
    }
}

/// How many verses `said` names after the first one or the first range.
fn listed(said: &str) -> usize {
    match parse_address(&tokenize(said), false) {
        Some(Address::Verse { also, .. }) => also.len(),
        _ => panic!("no verse in {said}"),
    }
}

#[test]
fn a_number_after_and_is_a_verse_only_when_nothing_counts_with_it() {
    for said in ["3:16 and 18", "3:16 and 40", "3:16 and 40."] {
        assert_eq!(listed(said), 1, "{said}");
    }
    for said in [
        "3:16 and 40 were saved",
        "3:16 and 18 of the men",
        "3:16 and 20 people",
        // The number after the "um" may not have come yet.
        "3:16 and um 18",
    ] {
        assert_eq!(listed(said), 0, "{said}");
    }
}

#[test]
fn a_filler_between_two_verses_keeps_the_comma_after_it() {
    assert_eq!(range_of("8:28, um, 29"), Some((Some(8), 28, Some(29))));
    assert_eq!(listed("8:28, um, 30 and 32"), 2);
}

#[test]
fn a_dash_after_a_list_is_not_the_end_of_its_first_verse() {
    assert_eq!(range_of("1:1, 1:14 - 18"), Some((Some(1), 1, None)));
    assert_eq!(listed("1:1, 1:14 - 18"), 1);
}

#[test]
fn a_reading_given_to_somebody_else_or_done_every_day_is_no_call() {
    for before in [
        "I like to read",
        "every morning we read",
        "My pastor asked us to turn to",
        "I told him, read",
        "He made me read",
        "I told him to turn to",
    ] {
        assert!(told_to_others(before), "{before}");
    }
    for before in [
        "We would like to read",
        "I've asked Sister Ama to read",
        "The pastor asked us to turn to",
        "I told him read",
        "I made a mistake, read",
        "I told him to wait, turn to",
    ] {
        assert!(!told_to_others(before), "{before}");
    }
}
