use super::commands::{extract_chapter_and_verse, extract_verse_number};
use super::stems::stem;
use super::*;

fn sample_verses() -> Vec<(i32, String)> {
    vec![
        (28, "For it seemed good to the Holy Ghost, and to us, to lay upon you no greater burden than these necessary things;".to_string()),
        (29, "That ye abstain from meats offered to idols, and from blood, and from things strangled, and from fornication: from which if ye keep yourselves, ye shall do well. Fare ye well.".to_string()),
        (30, "So when they were dismissed, they came to Antioch: and when they had gathered the multitude together, they delivered the epistle:".to_string()),
        (31, "Which when they had read, they rejoiced for the consolation.".to_string()),
    ]
}

#[test]
fn test_starts_inactive() {
    let rm = ReadingMode::new();
    assert!(!rm.is_active());
    assert!(rm.current_verse().is_none());
}

#[test]
fn test_start_activates() {
    let mut rm = ReadingMode::new();

    assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
    assert!(rm.is_active());
    assert_eq!(rm.current_verse(), Some(28));
}

#[test]
fn test_advance_on_next_verse_match() {
    let mut rm = ReadingMode::new();

    assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));

    let r = rm.check_transcript("it seemed good to the Holy Ghost and to us to lay upon you no greater burden than these necessary things");
    assert!(r.is_none());

    let r = rm.check_transcript("that ye abstain from meats offered to idols and from blood and from things strangled and from fornication");
    assert!(r.is_some());
    let advance = r.unwrap();
    assert_eq!(advance.verse, 29);
    assert_eq!(advance.reference, "Acts 15:29");
}

#[test]
fn a_verse_named_after_a_long_pause_is_still_heard() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
    rm.last_match_time = Instant::now()
        .checked_sub(std::time::Duration::from_secs(181))
        .expect("the machine has been up for three minutes");

    // Three minutes of something else pause it, and reading words no longer move it.
    assert!(rm.check_transcript("now let me tell you about my father").is_none());
    assert!(!rm.is_active());
    assert!(rm.check_transcript("that ye abstain from meats offered to idols and from blood").is_none());

    let advance = rm.check_transcript("verse thirty").expect("the verse named");
    assert_eq!(advance.reference, "Acts 15:30");
    assert!(rm.is_active());
}

/// Acts 15:28, three minutes after its last word was read.
fn paused_reading() -> ReadingMode {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
    rm.last_match_time = Instant::now()
        .checked_sub(std::time::Duration::from_secs(181))
        .expect("the machine has been up for three minutes");
    assert_eq!(rm.check_transcript("now let me tell you about my father"), None);
    assert!(!rm.is_active());
    rm
}

#[test]
fn only_the_word_verse_wakes_a_paused_reading() {
    for said in ["Next.", "The next one.", "Go back.", "Twenty-nine.", "29"] {
        let mut rm = paused_reading();
        assert_eq!(rm.check_transcript(said), None, "{said}");
        assert!(!rm.is_active(), "{said}");
        // It is still there for the verse named next.
        assert_eq!(rm.check_transcript("Look at verse 30.").map(|a| a.verse), Some(30), "{said}");
    }
    assert_eq!(paused_reading().check_transcript("Next verse.").map(|a| a.verse), Some(29));
}

#[test]
fn a_song_called_for_ends_the_reading_it_follows() {
    let songs = [
        "Let us sing hymn number 245.",
        "Take your hymnals, number 245.",
        "We sing verse one and verse thirty.",
        "Look at the second song, verse 30.",
        "Choir, take it from verse 30.",
        "The choir sang so well, now the hymn.",
    ];
    for song in songs {
        let mut while_reading = ReadingMode::new();
        assert!(while_reading.start(1, 44, "Acts", 15, 28, sample_verses()));
        for (mut rm, when) in [(while_reading, "reading"), (paused_reading(), "paused")] {
            for said in [song, "Verse 30.", "Verse twenty-nine.", "Next verse.", "Go back."] {
                assert_eq!(rm.check_transcript(said), None, "{when}: {song} {said}");
            }
        }
    }
}

#[test]
fn a_song_the_passage_itself_speaks_of_does_not_end_the_reading() {
    let mut rm = ReadingMode::new();
    let verses = chapter(&[
        "O sing unto the LORD a new song: sing unto the LORD, all the earth.",
        "Sing unto the LORD, bless his name; shew forth his salvation from day to day.",
        "Declare his glory among the heathen, his wonders among all people.",
    ]);
    assert!(rm.start(1, 19, "Psalms", 96, 1, verses));
    assert_eq!(rm.check_transcript("O sing unto the Lord a new song"), None);
    assert_eq!(rm.check_transcript("Let us sing to him, he says."), None);
    assert_eq!(rm.check_transcript("Verse 3.").map(|a| a.verse), Some(3));
}

#[test]
fn reading_on_after_a_song_was_named_finds_the_place_again() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
    assert_eq!(rm.check_transcript("You know the song, it is well with my soul."), None);
    let read = "that ye abstain from meats offered to idols and from blood and from things strangled and from fornication";
    assert_eq!(rm.check_transcript(read).map(|a| a.verse), Some(29));
    assert_eq!(rm.check_transcript("Verse 30.").map(|a| a.verse), Some(30));
}

#[test]
fn a_song_or_a_report_in_passing_leaves_the_reading_its_place() {
    let passing = [
        "I got the report from my doctor and I was afraid.",
        "My father played in a band when I was small.",
        "My mother loved that hymn.",
        "She used to sing in the kitchen every morning.",
        "I was in the choir for 30 years.",
        "My son is in the choir.",
        "The choir sang so well this morning, and I was blessed.",
        "Last week we sang hymn 245.",
        "As the hymn writer says, it is well.",
        "My uncle wrote a poem about it, and the whole town cried.",
        "I got the report from my doctor, but God had the last word.",
        "Our choir sang that song for us this morning.",
        "That song has blessed us.",
        "The choir sang that song just now.",
    ];
    for said in passing {
        let mut while_reading = ReadingMode::new();
        assert!(while_reading.start(1, 44, "Acts", 15, 28, sample_verses()));
        for mut rm in [while_reading, paused_reading()] {
            assert_eq!(rm.check_transcript(said), None, "{said}");
            let next = rm.check_transcript("Look at verse 30.");
            assert_eq!(next.map(|a| a.verse), Some(30), "{said}");
        }
        // One breath can bring both.
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
        let both = rm.check_transcript(&format!("{said} Look at verse 30."));
        assert_eq!(both.map(|a| a.verse), Some(30), "{said}");
    }
}

#[test]
fn every_way_of_calling_a_song_ends_the_reading() {
    for song in [
        "Let's sing.",
        "Shall we sing?",
        "We will now sing It Is Well.",
        "Let us all stand and sing.",
        "Take your hymn books.",
        "Please open your hymnals.",
        "Our closing hymn is Amazing Grace.",
        "We take the next song.",
        "Hymn 245.",
        "Turn with me in your hymnals to number 245.",
        "The song Amazing Grace, verse two.",
        "Verse two of that hymn says it better.",
        "Choir, please.",
        "Worship team, are you ready?",
        "Make we sing.",
        "Now a song from the choir.",
        "Brother Kofi will lead us in a song.",
        "When the offering comes, we'll sing Trust and Obey.",
        "I wanted us to sing It Is Well.",
        "The hymn I chose this morning is Blessed Assurance.",
        "Everybody sing.",
        "Back to the chorus.",
        "Time for a hymn.",
        "We have prayed, hymn 245.",
    ] {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
        for said in [song, "Verse 30.", "Next verse."] {
            assert_eq!(rm.check_transcript(said), None, "{song} {said}");
        }
    }
}

#[test]
fn a_line_of_the_passage_in_other_words_calls_for_no_song() {
    // "Let us offer the sacrifice of praise", read from another version.
    let mut rm = ReadingMode::new();
    let verses = chapter(&[
        "Here have we no continuing city, but we seek one to come.",
        "By him therefore let us offer the sacrifice of praise to God continually, that is, the fruit of our lips giving thanks to his name.",
        "But to do good and to communicate forget not: for with such sacrifices God is well pleased.",
    ]);
    assert!(rm.start(1, 58, "Hebrews", 13, 2, verses));
    rm.check_transcript("By him, let us offer a song of praise.");
    assert_eq!(rm.check_transcript("Verse 3.").map(|a| a.verse), Some(3));
}

#[test]
fn an_advance_carries_the_translation_its_chapter_was_loaded_in() {
    let mut rm = ReadingMode::new();

    // Loaded in translation 3. A later switch elsewhere doesn't change these words.
    assert!(rm.start(3, 44, "Acts", 15, 28, sample_verses()));
    let advance = rm
        .check_transcript("that ye abstain from meats offered to idols and from blood and from things strangled and from fornication")
        .unwrap();
    assert_eq!(advance.translation_id, 3);
}

#[test]
fn a_word_and_its_th_noun_are_the_same_word() {
    let verses = vec![
        (
            1,
            "Hear my prayer, O LORD, and give ear unto my supplications.".to_string(),
        ),
        (
            2,
            "Consider the breadth and length thereof, the depth and height of his strength."
                .to_string(),
        ),
        (
            3,
            "Praise ye the LORD from the earth, ye dragons and all deeps.".to_string(),
        ),
    ];
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 19, "Psalms", 200, 1, verses));
    assert!(rm
        .check_transcript("Lord, hear my prayer and listen to my pleas.")
        .is_none());
    let advance =
        rm.check_transcript("See how broad and long, how deep and high and strong he is.");
    assert_eq!(advance.map(|advance| advance.verse), Some(2));
}

#[test]
fn test_no_match_returns_none() {
    let mut rm = ReadingMode::new();

    assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));

    let r = rm.check_transcript("the weather is nice today and I like coffee");
    assert!(r.is_none());
}

#[test]
fn kjv_and_modern_forms_share_a_stem() {
    for group in [
        &["maketh", "makes", "make"][..],
        &["cometh", "comes", "come", "coming"],
        &["leadeth", "leads", "lead"],
        &["enemies", "enemy"],
        &["condemned", "condemn"],
        &["waters", "water"],
        &["cried", "cries", "criest", "crieth", "cry", "crying"],
        &["carried", "carrieth", "carry"],
        &["stopped", "stopping", "stop"],
        &["sinned", "sin"],
    ] {
        let stems: Vec<String> = group.iter().map(|w| stem(w)).collect();
        assert!(
            stems.iter().all(|s| *s == stems[0]),
            "{group:?} gave {stems:?}"
        );
    }
    assert_eq!(stem("thing"), "thing");
    assert_eq!(stem("darkness"), "darkness");
    assert_eq!(stem("called"), "call");
    assert_eq!(stem("passed"), "pass");
}

#[test]
fn stopwords_and_possessives_drop_out() {
    let stems: Vec<String> = content_stems("For his name's sake, I shall not want.").collect();
    assert_eq!(stems, vec!["nam", "sak", "want"]);
    // Quote marks around a word aren't part of it.
    let quoted: Vec<String> = content_stems("'the' \u{2019}his\u{2019} 'Love'").collect();
    assert_eq!(quoted, content_stems("love").collect::<Vec<_>>());
}

#[test]
fn test_extract_verse_number_with_prefix() {
    assert_eq!(extract_verse_number("let's go to verse five"), Some(5));
    assert_eq!(extract_verse_number("give me verse nine"), Some(9));
    assert_eq!(extract_verse_number("go to verse 4"), Some(4));
    assert_eq!(extract_verse_number("let's go to verse twenty"), Some(20));
}

/// "This verse two weeks ago" counts weeks. The number is no verse to go to.
#[test]
fn a_number_that_counts_something_is_no_verse() {
    for (said, want) in [
        ("let us read this verse one more time.", None),
        ("say the verse two times with me.", None),
        ("say the verse two or three times.", None),
        ("this verse two weeks ago changed my life.", None),
        ("in this verse two words stand out.", None),
        ("this verse three things we learn.", None),
        ("read this verse one last time.", None),
        ("that verse one more, please.", None),
        ("this verse two of you will read.", None),
        ("take each verse two at a time.", None),
        ("say verse one more time.", None),
        ("in this universe two things last.", None),
        // The verse asked for can still come after it.
        ("let us read this verse one more time. verse 9.", Some(9)),
        // The number is the verse, whatever is said about it.
        ("verse 9 one more time.", Some(9)),
        ("read verse nine two times.", Some(9)),
        ("verse 5 again.", Some(5)),
        ("verse 5 of this chapter.", Some(5)),
        ("verse 5 points us to jesus.", Some(5)),
        ("that verse 16 is the heart of it.", Some(16)),
        // Words of the verse itself.
        ("verse 2, day unto day uttereth speech.", Some(2)),
        ("verse 2 day unto day uttereth speech.", Some(2)),
        ("verse 10 more to be desired are they than gold.", Some(10)),
        ("verse 1 man that is born of a woman.", Some(1)),
        ("verse 1 children, obey your parents.", Some(1)),
        ("verse 4 man shall not live by bread alone.", Some(4)),
    ] {
        assert_eq!(extract_verse_number(said), want, "{said}");
    }
}

#[test]
fn spoken_verse_keeps_both_halves_of_a_compound() {
    assert_eq!(extract_verse_number("now verse thirty-three"), Some(33));
}

#[test]
fn test_extract_verse_number_direct() {
    assert_eq!(extract_verse_number("verse eight"), Some(8));
    assert_eq!(extract_verse_number("verse eight,"), Some(8));
    assert_eq!(extract_verse_number("verse 3"), Some(3));
    assert_eq!(extract_verse_number("verse three."), Some(3));
}

#[test]
fn test_extract_verse_number_bare() {
    assert_eq!(extract_verse_number("3."), Some(3));
    assert_eq!(extract_verse_number("12"), Some(12));
}

fn psalm_103() -> Vec<(i32, String)> {
    [
        "Bless the Lord, O my soul: and all that is within me, bless his holy name.",
        "Bless the Lord, O my soul, and forget not all his benefits:",
        "Who forgiveth all thine iniquities; who healeth all thy diseases;",
        "Who redeemeth thy life from destruction; who crowneth thee with lovingkindness and tender mercies;",
        "Who satisfieth thy mouth with good things; so that thy youth is renewed like the eagle\u{2019}s.",
        "The Lord executeth righteousness and judgment for all that are oppressed.",
        "He made known his ways unto Moses, his acts unto the children of Israel.",
        "The Lord is merciful and gracious, slow to anger, and plenteous in mercy.",
        "He will not always chide: neither will he keep his anger for ever.",
        "He hath not dealt with us after our sins; nor rewarded us according to our iniquities.",
        "For as the heaven is high above the earth, so great is his mercy toward them that fear him.",
        "As far as the east is from the west, so far hath he removed our transgressions from us.",
    ]
    .iter()
    .zip(1..)
    .map(|(text, verse)| (verse, text.to_string()))
    .collect()
}

/// Feeds fragments in order and checks where each one leaves the reading.
fn follow(start: i32, steps: &[(&str, Option<i32>)]) {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 19, "Psalms", 103, start, psalm_103()));
    for (text, want) in steps {
        let got = rm.check_transcript(text).map(|advance| advance.verse);
        assert_eq!(got, *want, "after {text:?}");
    }
}

#[test]
fn follows_kjv_modern_wording_a_skip_and_next_one() {
    follow(
        1,
        &[
            ("Bless the Lord O my soul and all that is within me", None),
            ("bless his holy name", None),
            (
                "Bless the Lord, O my soul, and forget not all his benefits",
                Some(2),
            ),
            (
                "who forgives all your sins and heals all your diseases",
                Some(3),
            ),
            ("who redeems your life from the pit", Some(4)),
            ("and crowns you with love and compassion", None),
            (
                "The Lord executeth righteousness and judgment for all that are oppressed",
                Some(6),
            ),
            ("Next one.", Some(7)),
            ("The Lord is merciful and gracious, slow to anger", Some(8)),
            ("and plenteous in mercy.", None),
        ],
    );
}

#[test]
fn preaching_after_the_reading_stays_put() {
    follow(
        8,
        &[
            (
                "The Lord is merciful and gracious, slow to anger, and plenteous in mercy.",
                None,
            ),
            ("Slow to anger.", None),
            ("Aren't you glad he does not stay angry with you?", None),
            ("He does not hold a grudge forever.", None),
            ("He does not treat us as our sins deserve.", None),
            ("One thing I know.", None),
            (
                "Three times Peter denied him, and three times he was restored.",
                None,
            ),
            ("Fear him, and you will find mercy.", None),
            ("Our sins are gone, church.", None),
        ],
    );
}

fn mark_4() -> Vec<(i32, String)> {
    [
        "And the same day, when the even was come, he saith unto them, Let us pass over unto the other side.",
        "And when they had sent away the multitude, they took him even as he was in the ship. And there were also with him other little ships.",
        "And there arose a great storm of wind, and the waves beat into the ship, so that it was now full.",
        "And he was in the hinder part of the ship, asleep on a pillow: and they awake him, and say unto him, Master, carest thou not that we perish?",
        "And he arose, and rebuked the wind, and said unto the sea, Peace, be still. And the wind ceased, and there was a great calm.",
        "And he said unto them, Why are ye so fearful? how is it that ye have no faith?",
        "And they feared exceedingly, and said one to another, What manner of man is this, that even the wind and the sea obey him?",
    ]
    .iter()
    .zip(35..)
    .map(|(text, verse)| (verse, text.to_string()))
    .collect()
}

#[test]
fn a_fragment_of_stopwords_is_not_an_echo() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 41, "Mark", 4, 37, mark_4()));
    rm.check_transcript(
        "And there arose a great storm of wind, and the waves beat into the ship, so that it was now full.",
    );
    assert!(!rm.preaching);
    assert_eq!(rm.check_transcript("And."), None);
    assert!(!rm.preaching, "a lone stopword is not preaching");
}

#[test]
fn follows_a_modern_reading_through_words_the_kjv_says_differently() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 41, "Mark", 4, 37, mark_4()));
    for (text, want) in [
        ("A fierce storm came up and the waves were breaking over the boat, so it was nearly swamped.", None),
        ("Jesus was in the stern, sleeping on a cushion. They woke him and said, Teacher, don't you care if we drown?", Some(38)),
        ("He got up, rebuked the wind and said to the waves, Quiet! Be still! Then the wind stopped and it was completely calm.", Some(39)),
        ("He said to them, Why are you so afraid? Do you still have no faith?", Some(40)),
        ("They were terrified and asked each other, Who is this? Even the wind and the waves obey him!", Some(41)),
    ] {
        assert_eq!(rm.check_transcript(text).map(|a| a.verse), want, "after {text:?}");
    }
}

fn genesis_12() -> Vec<(i32, String)> {
    [
        "Now the Lord had said unto Abram, Get thee out of thy country, and from thy kindred, and from thy father\u{2019}s house, unto a land that I will shew thee:",
        "And I will make of thee a great nation, and I will bless thee, and make thy name great; and thou shalt be a blessing:",
        "And I will bless them that bless thee, and curse him that curseth thee: and in thee shall all families of the earth be blessed.",
        "So Abram departed, as the Lord had spoken unto him; and Lot went with him: and Abram was seventy and five years old when he departed out of Haran.",
        "And Abram took Sarai his wife, and Lot his brother\u{2019}s son, and all their substance that they had gathered, and the souls that they had gotten in Haran; and they went forth to go into the land of Canaan; and into the land of Canaan they came.",
    ]
    .iter()
    .zip(1..)
    .map(|(text, verse)| (verse, text.to_string()))
    .collect()
}

#[test]
fn preaching_that_borrows_the_next_verses_stays_put() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 1, "Genesis", 12, 1, genesis_12()));
    for text in [
        "Now the Lord had said unto Abram, Get thee out of thy country, and from thy kindred,",
        "and from thy father's house, unto a land that I will shew thee:",
        "Get thee out.",
        "God asked this man to leave everything behind.",
        "And God promised to bless him.",
        "So Abram went, and Lot went with him. Seventy five years old.",
        "Five.",
        "Seventy five years old, church! It is never too late.",
    ] {
        assert_eq!(
            rm.check_transcript(text).map(|a| a.verse),
            None,
            "after {text:?}"
        );
    }
}

#[test]
fn reading_on_after_a_repeat_still_moves() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 1, "Genesis", 12, 1, genesis_12()));
    for (text, want) in [
        (
            "Now the Lord had said unto Abram, Get thee out of thy country, and from thy kindred,",
            None,
        ),
        (
            "and from thy father's house, unto a land that I will shew thee:",
            None,
        ),
        ("Get thee out of thy country.", None),
        (
            "And I will make of thee a great nation, and I will bless thee,",
            Some(2),
        ),
        (
            "and make thy name great; and thou shalt be a blessing:",
            None,
        ),
        (
            "And I will bless them that bless thee, and curse him that curseth thee:",
            Some(3),
        ),
    ] {
        assert_eq!(
            rm.check_transcript(text).map(|a| a.verse),
            want,
            "after {text:?}"
        );
    }
}

#[test]
fn a_reader_who_goes_back_three_verses_does_not_move_the_screen_on() {
    let mut rm = ReadingMode::new();
    let blessed = [
        "Blessed are the poor in spirit: for theirs is the kingdom of heaven.",
        "Blessed are they that mourn: for they shall be comforted.",
        "Blessed are the meek: for they shall inherit the earth.",
        "Blessed are they which do hunger and thirst after righteousness: for they shall be filled.",
        "Blessed are the merciful: for they shall obtain mercy.",
        "Blessed are the pure in heart: for they shall see God.",
        "Blessed are the peacemakers: for they shall be called the children of God.",
        "Blessed are they which are persecuted for righteousness' sake: for theirs is the kingdom of heaven.",
    ];
    assert!(rm.start(1, 40, "Matthew", 5, 7, chapter(&blessed)));
    for (text, want) in [
        ("Blessed are the peacemakers: for they shall be called the children of God.", None),
        ("Blessed are they which do hunger and thirst after righteousness", None),
        ("Blessed are they which are persecuted for righteousness' sake", Some(8)),
    ] {
        assert_eq!(rm.check_transcript(text).map(|a| a.verse), want, "after {text:?}");
    }
}

fn chapter(texts: &[&str]) -> Vec<(i32, String)> {
    texts
        .iter()
        .zip(1..)
        .map(|(text, verse)| (verse, (*text).to_string()))
        .collect()
}

fn psalm_23() -> Vec<(i32, String)> {
    chapter(&[
        "The Lord is my shepherd; I shall not want.",
        "He maketh me to lie down in green pastures: he leadeth me beside the still waters.",
        "He restoreth my soul: he leadeth me in the paths of righteousness for his name\u{2019}s sake.",
        "Yea, though I walk through the valley of the shadow of death, I will fear no evil: for thou art with me; thy rod and thy staff they comfort me.",
        "Thou preparest a table before me in the presence of mine enemies: thou anointest my head with oil; my cup runneth over.",
        "Surely goodness and mercy shall follow me all the days of my life: and I will dwell in the house of the Lord for ever.",
    ])
}

fn psalm_1() -> Vec<(i32, String)> {
    chapter(&[
        "Blessed is the man that walketh not in the counsel of the ungodly, nor standeth in the way of sinners, nor sitteth in the seat of the scornful.",
        "But his delight is in the law of the Lord; and in his law doth he meditate day and night.",
        "And he shall be like a tree planted by the rivers of water, that bringeth forth his fruit in his season; his leaf also shall not wither; and whatsoever he doeth shall prosper.",
        "The ungodly are not so: but are like the chaff which the wind driveth away.",
    ])
}

fn john_3() -> Vec<(i32, String)> {
    chapter(&[
        "There was a man of the Pharisees, named Nicodemus, a ruler of the Jews:",
        "The same came to Jesus by night, and said unto him, Rabbi, we know that thou art a teacher come from God: for no man can do these miracles that thou doest, except God be with him.",
        "Jesus answered and said unto him, Verily, verily, I say unto thee, Except a man be born again, he cannot see the kingdom of God.",
        "Nicodemus saith unto him, How can a man be born when he is old? can he enter the second time into his mother\u{2019}s womb, and be born?",
    ])
}

/// Talk right after the passage is named, before any of it is read, moves nothing.
#[test]
fn talk_before_the_first_verse_is_read_stays_put() {
    for (verses, said) in [
        (psalm_23(), "I was walking through the valley last week."),
        (psalm_23(), "Let us lie down our burdens."),
        (psalm_23(), "My enemies set a table for me once."),
        (psalm_1(), "The law of this country says otherwise."),
        (psalm_1(), "I planted a tree by the river when I was a boy."),
        (john_3(), "Nicodemus was afraid, so he came at night."),
        (john_3(), "Jesus answered him."),
    ] {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 19, "Psalms", 1, 1, verses));
        assert_eq!(rm.check_transcript(said).map(|a| a.verse), None, "{said}");
        assert_eq!(rm.current_verse(), Some(1), "{said}");
    }
}

/// A reader whose first verse was missed is still followed once they read the next one.
#[test]
fn a_reading_whose_first_verse_was_missed_is_picked_up() {
    for (verses, said, want) in [
        (psalm_23(), "He makes me lie down in green pastures.", 2),
        (psalm_1(), "But his delight is in the law of the Lord.", 2),
        (john_3(), "The same came to Jesus by night and said unto him, Rabbi, we know that thou art a teacher", 2),
        (psalm_23(), "He restores my soul, he leads me in paths of righteousness", 3),
    ] {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 19, "Psalms", 1, 1, verses));
        assert_eq!(rm.check_transcript(said).map(|a| a.verse), Some(want), "{said}");
    }
}

/// A lone number right after the passage is named is not a verse. Once the verse is read,
/// or a verse was asked for, it is.
#[test]
fn a_lone_number_before_the_reading_starts_is_not_a_verse() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 19, "Psalms", 23, 1, psalm_23()));
    assert_eq!(rm.check_transcript("Three."), None);
    assert_eq!(rm.check_transcript("Six."), None);
    assert_eq!(
        rm.check_transcript("The Lord is my shepherd; I shall not want."),
        None
    );
    assert_eq!(rm.check_transcript("Three."), None);
    assert_eq!(rm.check_transcript("Two.").map(|a| a.verse), Some(2));

    assert!(rm.start(1, 19, "Psalms", 23, 1, psalm_23()));
    assert_eq!(
        rm.check_transcript("Verse three.").map(|a| a.verse),
        Some(3)
    );
    assert_eq!(rm.check_transcript("Four.").map(|a| a.verse), Some(4));
}

/// "Let us read Psalm 23." asks for no verse, so verse 1 is given once it is read, and only
/// then. Named by its number it was given already.
#[test]
fn a_whole_chapter_gives_its_first_verse_once_it_is_read() {
    let start = || {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 19, "Psalms", 23, 1, psalm_23()));
        rm
    };
    let first = "The Lord is my shepherd; I shall not want.";
    let second = "He makes me lie down in green pastures.";

    // The chapter waited for a verse, so the fragment that sends it is often verse 1.
    let mut rm = start();
    assert_eq!(rm.named(first, true).map(|a| a.verse), Some(1));
    assert_eq!(rm.check_transcript(second).map(|a| a.verse), Some(2));

    // Released by a quiet room, with talk before the reading.
    let mut rm = start();
    assert_eq!(rm.named("", true), None);
    assert_eq!(
        rm.check_transcript("I want us to look at this together."),
        None
    );
    assert_eq!(rm.check_transcript("My father was a shepherd."), None);
    assert_eq!(rm.check_transcript("He kept goats."), None);
    assert_eq!(
        rm.check_transcript(first).map(|a| a.reference),
        Some("Psalms 23:1".into())
    );
    assert_eq!(rm.check_transcript(second).map(|a| a.verse), Some(2));

    // Read in two pieces.
    let mut rm = start();
    assert_eq!(rm.named("The Lord is", true), None);
    assert_eq!(
        rm.check_transcript("my shepherd; I shall not want.")
            .map(|a| a.verse),
        Some(1)
    );

    // The reader's first verse was missed: verse 1 still comes first, then the one read on.
    let mut rm = start();
    assert_eq!(rm.named("", true), None);
    assert_eq!(rm.check_transcript(second).map(|a| a.verse), Some(1));
    assert_eq!(
        rm.check_transcript("He leads me beside the still waters.")
            .map(|a| a.verse),
        Some(2)
    );
    assert_eq!(
        rm.check_transcript("He restores my soul.").map(|a| a.verse),
        Some(3)
    );

    // A later verse read out whole is where the reader is.
    for verse in 2..=5 {
        let mut rm = start();
        assert_eq!(rm.named("", true), None);
        let read = &psalm_23()[verse - 1].1;
        assert_eq!(
            rm.check_transcript(read).map(|a| a.verse),
            i32::try_from(verse).ok(),
            "{read}"
        );
    }

    // Talk about the chapter that says a later verse's words never skips the first.
    let mut rm = start();
    assert_eq!(rm.named("", true), None);
    for (said, want) in [
        (
            "This psalm was written by David when he was a shepherd boy.",
            None,
        ),
        ("He knew about green pastures and still waters.", Some(1)),
        ("He was only a boy.", None),
        (first, None),
        (second, Some(2)),
    ] {
        assert_eq!(rm.check_transcript(said).map(|a| a.verse), want, "{said}");
    }

    let mut rm = start();
    assert_eq!(rm.named(first, false), None);
    assert_eq!(rm.check_transcript(first), None);
}

/// "Chapter" said about the last passage says nothing about the number after a new one.
#[test]
fn a_new_passage_forgets_that_a_chapter_was_expected() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 43, "John", 3, 1, john_3()));
    assert!(rm.check_chapter_command("John chapter").is_none());
    assert!(rm.start(1, 19, "Psalms", 23, 1, psalm_23()));
    rm.named("Turn to Psalm chapter 23 verse 1.", false);
    assert!(rm.check_chapter_command("Three.").is_none());
}

/// Talk right after a short first verse is read moves nothing, however well a few of its
/// words fit a later verse.
#[test]
fn talk_after_the_first_verse_is_read_stays_put() {
    for (verses, read, said) in [
        (
            psalm_23(),
            "The Lord is my shepherd; I shall not want.",
            "I was walking through the valley last week.",
        ),
        (
            psalm_23(),
            "The Lord is my shepherd; I shall not want.",
            "Some of you are walking through a dark valley right now.",
        ),
        (
            psalm_23(),
            "The Lord is my shepherd; I shall not want.",
            "He leads us, church.",
        ),
        (
            psalm_1(),
            "Blessed is the man that walketh not in the counsel of the ungodly",
            "The law of this country says otherwise.",
        ),
        (
            psalm_1(),
            "Blessed is the man that walketh not in the counsel of the ungodly",
            "I planted a tree by the river when I was a boy.",
        ),
    ] {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 19, "Psalms", 1, 1, verses));
        assert_eq!(rm.check_transcript(read), None, "{read}");
        assert_eq!(rm.check_transcript(said).map(|a| a.verse), None, "{said}");
        assert_eq!(rm.current_verse(), Some(1), "{said}");
    }
}

/// Verse 1 read, then a jump to the verse the reader wants, is still followed.
#[test]
fn a_reader_who_skips_after_the_first_verse_is_followed() {
    for (said, want) in [
        (
            "He makes me rest in green pastures and leads me beside quiet waters.",
            2,
        ),
        (
            "He restores my soul, he leads me in the paths of righteousness",
            3,
        ),
        (
            "Yea, though I walk through the valley of the shadow of death",
            4,
        ),
    ] {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 19, "Psalms", 23, 1, psalm_23()));
        rm.check_transcript("The Lord is my shepherd; I shall not want.");
        assert_eq!(
            rm.check_transcript(said).map(|a| a.verse),
            Some(want),
            "{said}"
        );
    }
}

/// "Verse 2, he maketh me to lie down" names the verse and reads its first words.
#[test]
fn the_words_said_with_a_verse_number_count_as_read() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 19, "Psalms", 23, 1, psalm_23()));
    let named = rm.check_transcript("Verse 2, he maketh me to lie down in green pastures");
    assert_eq!(named.map(|a| a.verse), Some(2));
    assert!(!rm.unread);
    rm.check_transcript("Verse 4.");
    assert!(rm.unread);
}

#[test]
fn a_number_starting_a_sentence_is_not_a_verse() {
    assert_eq!(
        extract_verse_number("one thing alone may not look good"),
        None
    );
    assert_eq!(
        extract_verse_number("three things i want to tell you"),
        None
    );
    assert_eq!(extract_verse_number("first, not second"), None);
    assert_eq!(extract_verse_number("first five"), Some(5));
}

#[test]
fn spoken_next_and_back_commands() {
    let verses: Vec<(i32, String)> = (1..=10).map(|i| (i, format!("Verse {i} text."))).collect();
    for (said, want) in [
        ("Next.", Some(4)),
        ("Next one.", Some(4)),
        ("The next one.", Some(4)),
        ("Okay, next verse please.", Some(4)),
        ("The next verse.", Some(4)),
        ("Go back.", Some(2)),
        ("Previous one.", Some(2)),
        ("And now the previous verse, please.", Some(2)),
        ("Alright, previous verse.", Some(2)),
        ("Next, we pray.", None),
    ] {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 5, 3, verses.clone()));
        assert_eq!(rm.check_transcript(said).map(|a| a.verse), want, "{said}");
    }
}

#[test]
fn test_extract_verse_number_no_match() {
    assert_eq!(extract_verse_number("hello world"), None);
    assert_eq!(extract_verse_number("the weather is nice"), None);
}

#[test]
fn test_backward_verse_navigation() {
    let mut rm = ReadingMode::new();
    let verses: Vec<(i32, String)> = (1..=10)
        .map(|i| (i, format!("Verse {i} text content here.")))
        .collect();

    assert!(rm.start(1, 1, "Genesis", 5, 6, verses));
    assert_eq!(rm.current_verse(), Some(6));

    let r = rm.check_transcript("verse three");
    assert!(r.is_some());
    assert_eq!(r.unwrap().verse, 3);
}

#[test]
fn test_start_positions_cursor_at_start_verse() {
    let mut rm = ReadingMode::new();
    let verses: Vec<(i32, String)> = (1..=31).map(|i| (i, format!("Verse {i} text."))).collect();

    assert!(rm.start(1, 44, "Acts", 15, 28, verses));
    assert_eq!(rm.current_verse(), Some(28));
}

/// A chapter command followed by a fragment of reading.
fn said_then_read_on(rm: &mut ReadingMode, said: &str) -> Option<ChapterChange> {
    assert_eq!(
        rm.check_chapter_command(said),
        None,
        "{said} waits for the next fragment"
    );
    rm.check_chapter_command("And it came to pass.")
}

#[test]
fn a_chapter_without_a_verse_waits_for_the_next_fragment() {
    let verses: Vec<(i32, String)> = (1..=10).map(|i| (i, format!("Verse {i} text."))).collect();
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 1, "Genesis", 5, 1, verses.clone()));
    assert_eq!(rm.check_chapter_command("Let's go to chapter 7."), None);
    // The empty check after a held fragment is released keeps it waiting.
    assert_eq!(rm.check_chapter_command(""), None);
    let change = rm.check_chapter_command("Verse 3.").unwrap();
    assert_eq!((change.new_chapter, change.start_verse), (7, Some(3)));
    assert_eq!(rm.check_chapter_command("Verse 4."), None);

    // A newer chapter command replaces the waiting one.
    assert!(rm.start(1, 1, "Genesis", 5, 1, verses));
    assert_eq!(rm.check_chapter_command("Chapter 7."), None);
    assert_eq!(rm.check_chapter_command("Sorry, chapter 8."), None);
    let change = rm.check_chapter_command("Verse 2.").unwrap();
    assert_eq!((change.new_chapter, change.start_verse), (8, Some(2)));
}

#[test]
fn a_held_chapter_number_does_not_move_the_old_chapter() {
    let verses: Vec<(i32, String)> = (1..=10).map(|i| (i, format!("Verse {i} text."))).collect();
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 1, "Genesis", 5, 1, verses));
    // In the order stt.rs runs them: the chapter command, then the verse check.
    assert_eq!(rm.check_chapter_command("Genesis chapter"), None);
    assert_eq!(rm.check_transcript("Genesis chapter"), None);
    assert_eq!(rm.check_chapter_command("7"), None);
    assert_eq!(rm.check_transcript("7"), None);
    let change = rm.check_chapter_command("Verse 3.").unwrap();
    assert_eq!((change.new_chapter, change.start_verse), (7, Some(3)));
}

#[test]
fn next_chapter_twice_moves_two_chapters() {
    let verses: Vec<(i32, String)> = (1..=10).map(|i| (i, format!("Verse {i} text."))).collect();
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 1, "Genesis", 5, 1, verses));
    assert_eq!(rm.check_chapter_command("Next chapter."), None);
    assert_eq!(rm.check_chapter_command("Next chapter."), None);
    let change = rm.check_chapter_command("Verse 2.").unwrap();
    assert_eq!((change.new_chapter, change.start_verse), (7, Some(2)));
}

/// Talk of what was read before or is still to come is not a call to go there.
#[test]
fn a_verse_looked_back_on_or_ahead_to_leaves_the_reading_its_place() {
    let verses: Vec<(i32, String)> = (1..=12).map(|i| (i, format!("Verse {i} text."))).collect();
    let reading = || {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 49, "Ephesians", 2, 8, verses.clone()));
        rm
    };
    for said in [
        "Last week we read verse 5.",
        "We looked at verse 4 yesterday.",
        "We saw verse 6 last Sunday.",
        "I preached on verse 5 last month.",
        "Verse 9 is what we read last week.",
        "Next week we will read verse 10.",
        "Next week, verse 10.",
        "Tomorrow we will continue from verse 11.",
        "Don't read verse 9.",
        "We read chapter 1 verse 3 last week.",
    ] {
        let mut rm = reading();
        assert_eq!(rm.check_chapter_command(said), None, "{said}");
        assert_eq!(rm.check_transcript(said), None, "{said}");
        assert_eq!(rm.check_transcript("Verse 7.").map(|a| a.verse), Some(7), "{said}");
    }
    for (said, want) in [
        ("Let's look back at verse 5.", 5),
        ("Let us go back to verse 1.", 1),
        ("Verse 9. Not of works, lest any man should boast.", 9),
        ("Now look at verse 10.", 10),
        ("Remember verse 3.", 3),
        ("Read verse 9 one more time.", 9),
        ("Now skip to verse 12.", 12),
        ("Read verse 5, then we will pray.", 5),
        ("Let's skip ahead to verse 11.", 11),
    ] {
        assert_eq!(reading().check_transcript(said).map(|a| a.verse), Some(want), "{said}");
    }
    let change = reading().check_chapter_command("Read chapter 1 verse 3 one more time.");
    assert_eq!(change.map(|c| (c.new_chapter, c.start_verse)), Some((1, Some(3))));
}

/// The verse said in one breath with "next chapter" is in that chapter, never in the old one.
#[test]
fn next_chapter_takes_the_verse_said_with_it() {
    let verses: Vec<(i32, String)> = (1..=12).map(|i| (i, format!("Verse {i} text."))).collect();
    let reading = || {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 43, "John", 3, 1, verses.clone()));
        rm
    };
    for (said, want) in [
        ("Next chapter, verse 7.", (4, 7)),
        ("Next chapter from verse 7.", (4, 7)),
        ("Turn to the next chapter and read verse 7.", (4, 7)),
        ("Let us go to the next chapter, verse seven.", (4, 7)),
        ("Let's go to the previous chapter, verse 11.", (2, 11)),
    ] {
        let change = reading().check_chapter_command(said).expect(said);
        assert_eq!((change.new_chapter, change.start_verse), (want.0, Some(want.1)), "{said}");
    }
    for said in [
        "In the next chapter, verse 7, he meets a woman.",
        "Verse 5 of the next chapter.",
        "We saw it in the previous chapter, verse 4.",
        "In the last chapter, verse 9, he said so.",
    ] {
        let mut rm = reading();
        assert_eq!(rm.check_chapter_command(said), None, "{said}");
        assert_eq!(rm.check_transcript(said), None, "{said}");
        assert_eq!(rm.check_transcript("Verse 10.").map(|a| a.verse), Some(10), "{said}");
    }
}

#[test]
fn next_and_previous_chapter_after_a_filler() {
    let verses: Vec<(i32, String)> = (1..=12).map(|i| (i, format!("Verse {i} text."))).collect();
    for (said, then, want) in [
        ("Sorry, previous chapter.", "Verse 11.", Some((4, Some(11)))),
        (
            "Okay, let's go to the next chapter.",
            "And it came to pass.",
            Some((6, None)),
        ),
        (
            "We'll read that in the next chapter.",
            "And it came to pass.",
            None,
        ),
        ("The previous chapter told us why.", "Verse 2.", None),
    ] {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 5, 1, verses.clone()));
        assert_eq!(rm.check_chapter_command(said), None, "{said}");
        let got = rm
            .check_chapter_command(then)
            .map(|c| (c.new_chapter, c.start_verse));
        assert_eq!(got, want, "{said} then {then}");
    }
}

/// Isaiah 41:10 just named, then five sentences of preaching on it.
fn preached_past() -> ReadingMode {
    let mut rm = ReadingMode::new();
    let verses = chapter(&[
        "Fear thou not; for I am with thee: be not dismayed; for I am thy God.",
        "Behold, all they that were incensed against thee shall be ashamed.",
    ]);
    assert!(rm.start(1, 23, "Isaiah", 41, 1, verses));
    for said in [
        "Fear thou not, for I am with thee. Be not dismayed, for I am thy God.",
        "There are five things I want you to notice in that one verse.",
        "The man who wrote that was not writing in a time of peace.",
        "The army was at the gate.",
        "The people had every reason to be afraid.",
        "If any of you lack wisdom, let him ask of God.",
    ] {
        assert_eq!(rm.check_chapter_command(said), None, "{said}");
        assert_eq!(rm.check_transcript(said), None, "{said}");
    }
    rm
}

#[test]
fn a_chapter_talked_of_long_after_the_reading_brings_up_no_verse() {
    let next = |said: &str| {
        let mut rm = preached_past();
        assert_eq!(rm.check_chapter_command(said), None, "{said}");
        rm.check_chapter_command("Somebody say amen.").map(|change| change.new_chapter)
    };
    for said in [
        "Chapter 7, begin with another hard word. We will leave that one for next Sunday.",
        "Chapter 7, begins with another hard word.",
        "Chapter 7, my friends, is a hard one.",
    ] {
        assert_eq!(next(said), None, "{said}");
    }
    for said in [
        "Chapter 42.",
        "Chapter 42, behold my servant, whom I uphold.",
        "Chapter 42, please.",
        "Let us go to chapter 42, my friends.",
    ] {
        assert_eq!(next(said), Some(42), "{said}");
    }
}

#[test]
fn a_chapter_named_in_passing_opens_only_while_the_verse_is_being_read() {
    let verse = "Fear thou not, for I am with thee. Be not dismayed, for I am thy God.";
    let after = |said: &[&str]| {
        let mut rm = ReadingMode::new();
        let verses = chapter(&[verse, "Behold, all they that were incensed against thee."]);
        assert!(rm.start(1, 23, "Isaiah", 41, 1, verses));
        for line in said {
            assert_eq!(rm.check_transcript(line), None, "{line}");
        }
        assert_eq!(rm.check_chapter_command("Chapter 42, my friends, is a hard one."), None);
        rm.chapter_to_come()
    };
    assert_eq!(after(&[verse]), Some(42));
    // Saying the verse again is preaching on it.
    assert_eq!(after(&[verse, "Fear thou not, for I am with thee."]), None);
}

#[test]
fn a_chapter_only_talked_of_stays_put() {
    let verses: Vec<(i32, String)> = (1..=12).map(|i| (i, format!("Verse {i} text."))).collect();
    let next = |said: &str| {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 43, "John", 3, 1, verses.clone()));
        assert_eq!(rm.check_chapter_command(said), None, "{said}");
        rm.check_chapter_command("And it came to pass.")
            .map(|change| change.new_chapter)
    };
    for said in [
        "In chapter 4 Jesus meets a woman at the well.",
        "In chapter 4, Jesus meets a woman at the well.",
        "Remember what we read in chapter 2 about the wedding at Cana?",
        "Remember chapter 2.",
        "This is the story we read in chapter 2.",
        "We read chapter 2 last week.",
        "We will look at chapter 5 next week.",
        "If you go to chapter 4 you will see her again.",
        "When we get to chapter 11 we will meet Lazarus.",
        "When we come to chapter 11 we will meet Lazarus.",
        "Have you read chapter 4?",
        "You have read chapter 4.",
        "He goes on in chapter 4 to say it again.",
        "Chapter 4 tells us about the woman at the well.",
        "And chapter 4 is about living water.",
        "From chapter 4 we learn that God is spirit.",
        "Go home and read chapter 4 this week.",
        "That is the story of chapter 4.",
        "It took me a week to read chapter 4.",
        "We see chapter 4 as the story of a thirsty woman.",
        "They follow chapter 4 closely.",
        "Chapter 4 worries a lot of people.",
        "Chapter 4 left us at the well.",
        "I was reading chapter 4 this morning.",
        "When you go home open chapter 4 and read it.",
        "If you have time, read chapter 4 tonight.",
        "That takes us back to chapter 4 and the wilderness.",
        "Let's remember chapter 4.",
        "Let us not forget chapter 4.",
    ] {
        assert_eq!(next(said), None, "{said}");
    }
    for said in [
        "Chapter 4.",
        "Chapter 4. When therefore the Lord knew.",
        "Chapter 4, when therefore the Lord knew.",
        "Chapter 4 when therefore the Lord knew.",
        "And now chapter 4.",
        "John chapter 4.",
        "Sorry, chapter 4.",
        "We are in chapter 4.",
        "Let's go to chapter 4.",
        "Let\u{2019}s go to chapter 4.",
        "Let us go to chapter 4 where Jesus meets a woman.",
        "Let us continue in chapter 4.",
        "We continue in chapter 4.",
        "Now we turn to chapter 4.",
        "So let us all turn our Bibles to chapter 4 please.",
        "If you have your Bibles turn to chapter 4.",
        "If you turn with me to chapter 4.",
        "Would you turn to chapter 4?",
        "I want us to read chapter 4.",
        "We are reading from chapter 4.",
        "Please open to chapter 4.",
        "Now we come to chapter 4.",
        "Amen. Moving on to chapter 4.",
        "Let's take chapter 4.",
        "Let's read the whole of chapter 4.",
        "Your Bibles, chapter 4.",
        "Follow me to chapter 4.",
        "Join me in chapter 4.",
        "Quickly, let's see chapter 4.",
        "Let us hear chapter 4.",
        "Still in John, chapter 4.",
        "Same book, chapter 4.",
    ] {
        assert_eq!(next(said), Some(4), "{said}");
    }
}

#[test]
fn a_missing_start_verse_leaves_the_cursor_alone() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 44, "Acts", 15, 29, sample_verses()));

    assert!(!rm.start(
        1,
        40,
        "Matthew",
        17,
        21,
        vec![(20, "Faith.".into()), (22, "Galilee.".into())]
    ));

    assert_eq!((rm.current_book(), rm.current_verse()), (44, Some(29)));
}

#[test]
fn verse_numbers_wait_until_the_reader_is_found_again() {
    let verse_29 = "that ye abstain from meats offered to idols and from blood and from things strangled and from fornication";
    let lost = || {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
        assert_eq!(
            said_then_read_on(&mut rm, "chapter 40").map(|c| c.new_chapter),
            Some(40)
        );
        assert!(!rm.start(1, 44, "Acts", 40, 1, vec![]));
        for text in ["30", "verse 30", "next verse", "go back"] {
            assert_eq!(rm.check_transcript(text), None, "{text}");
        }
        assert_eq!(rm.check_chapter_command("next chapter"), None);
        rm
    };

    let mut read_on = lost();
    assert_eq!(
        read_on.check_transcript(verse_29).map(|a| a.verse),
        Some(29)
    );
    assert_eq!(
        read_on.check_transcript("verse 31").map(|a| a.verse),
        Some(31)
    );

    let mut named = lost();
    assert_eq!(named.check_chapter_command("back in chapter 15"), None);
    assert_eq!(
        named.check_transcript("verse 31").map(|a| a.verse),
        Some(31)
    );
}

#[test]
fn a_few_shared_words_do_not_find_a_lost_reader() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
    assert_eq!(
        rm.check_transcript("For it seemed good to the Holy Ghost, and to us,"),
        None
    );
    assert!(!rm.start(1, 44, "Acts", 40, 1, vec![]));
    assert_eq!(
        rm.check_transcript("The Holy Ghost was good to them."),
        None
    );
    assert!(rm.is_lost());
    assert_eq!(rm.check_transcript("verse 30"), None);

    assert_eq!(
        rm.check_transcript(
            "For it seemed good to the Holy Ghost, and to us, to lay upon you no greater burden"
        ),
        None
    );
    assert!(!rm.is_lost());
    assert_eq!(rm.check_transcript("verse 30").map(|a| a.verse), Some(30));
}

#[test]
fn a_reference_that_cannot_open_drops_the_waiting_chapter() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
    assert_eq!(rm.check_chapter_command("Let's go to chapter 7."), None);
    assert!(!rm.start(
        1,
        43,
        "John",
        3,
        90,
        vec![(16, "For God so loved the world.".into())]
    ));
    assert_eq!(rm.check_chapter_command("And it came to pass."), None);

    // A chapter named after that is still counted from.
    assert_eq!(rm.check_chapter_command("Let's go to chapter 7."), None);
    assert_eq!(rm.check_chapter_command("Next chapter."), None);
    let change = rm.check_chapter_command("Verse 2.").unwrap();
    assert_eq!((change.new_chapter, change.start_verse), (8, Some(2)));
}

#[test]
fn a_missing_verse_in_the_open_chapter_keeps_verse_numbers_working() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
    assert!(!rm.start(1, 44, "Acts", 15, 90, sample_verses()));
    assert_eq!(rm.check_transcript("verse 30").map(|a| a.verse), Some(30));
}

#[test]
fn blank_verses_are_never_shown() {
    let mut rm = ReadingMode::new();
    let verses = vec![(1, "One.".into()), (2, " ".into()), (3, "Three.".into())];
    assert!(rm.start(1, 40, "Matthew", 17, 1, verses));

    assert_eq!(rm.check_transcript("verse 2"), None);
    assert_eq!(rm.current_verse(), Some(1));
    assert_eq!(
        rm.check_transcript("next verse").map(|a| a.reference),
        Some("Matthew 17:3".into())
    );
}

#[test]
fn test_chapter_command_detected() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(
        1,
        1,
        "Genesis",
        5,
        1,
        vec![(1, "In the beginning.".to_string())]
    ));

    let result = said_then_read_on(&mut rm, "let's go to chapter seven");
    assert_eq!(
        result,
        Some(ChapterChange {
            book_number: 1,
            book_name: "Genesis".to_string(),
            new_chapter: 7,
            start_verse: None,
        })
    );
}

#[test]
fn test_chapter_command_with_digit() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]));

    let result = said_then_read_on(&mut rm, "let's go to chapter 8");
    assert!(result.is_some());
    assert_eq!(result.unwrap().new_chapter, 8);
}

#[test]
fn test_chapter_command_same_chapter_ignored() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]));

    let result = rm.check_chapter_command("chapter five");
    assert_eq!(result, None);
}

#[test]
fn test_chapter_command_no_verses_ignored() {
    let mut rm = ReadingMode::new();
    let result = rm.check_chapter_command("chapter seven");
    assert_eq!(result, None);
}

#[test]
fn test_next_chapter_command() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]));

    let result = said_then_read_on(&mut rm, "next chapter");
    assert!(result.is_some());
    assert_eq!(result.unwrap().new_chapter, 6);
}

#[test]
fn test_previous_chapter_command() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]));

    let result = said_then_read_on(&mut rm, "previous chapter");
    assert!(result.is_some());
    assert_eq!(result.unwrap().new_chapter, 4);
}

#[test]
fn test_previous_chapter_at_chapter_1() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 1, "Genesis", 1, 1, vec![(1, "Text.".to_string())]));

    let result = said_then_read_on(&mut rm, "previous chapter");
    assert_eq!(result, None);
}

#[test]
fn test_chapter_verse_command() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(
        1,
        1,
        "Genesis",
        1,
        1,
        vec![(1, "In the beginning.".to_string())]
    ));

    let result = rm.check_chapter_command("chapter 3 verse 5");
    assert!(result.is_some());
    let change = result.unwrap();
    assert_eq!(change.new_chapter, 3);
    assert_eq!(change.start_verse, Some(5));
}

#[test]
fn test_number_verse_command() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(
        1,
        1,
        "Genesis",
        1,
        1,
        vec![(1, "In the beginning.".to_string())]
    ));

    let result = rm.check_chapter_command("3 verse 5");
    assert!(result.is_some());
    let change = result.unwrap();
    assert_eq!(change.new_chapter, 3);
    assert_eq!(change.start_verse, Some(5));
}

#[test]
fn test_spoken_chapter_verse_command() {
    let mut rm = ReadingMode::new();
    assert!(rm.start(
        1,
        1,
        "Genesis",
        1,
        1,
        vec![(1, "In the beginning.".to_string())]
    ));

    let result = rm.check_chapter_command("chapter three verse five");
    assert!(result.is_some());
    let change = result.unwrap();
    assert_eq!(change.new_chapter, 3);
    assert_eq!(change.start_verse, Some(5));
}

#[test]
fn test_extract_chapter_and_verse() {
    assert_eq!(extract_chapter_and_verse("chapter 3"), Some((3, None)));
    assert_eq!(
        extract_chapter_and_verse("chapter 3 verse 5"),
        Some((3, Some(5)))
    );
    assert_eq!(extract_chapter_and_verse("3 verse 5"), Some((3, Some(5))));
    assert_eq!(
        extract_chapter_and_verse("chapter three verse five"),
        Some((3, Some(5)))
    );
    assert_eq!(
        extract_chapter_and_verse("chapter three verse five."),
        Some((3, Some(5)))
    );
    assert_eq!(extract_chapter_and_verse("hello world"), None);
    assert_eq!(extract_chapter_and_verse("3, verse 5"), Some((3, Some(5))));
    assert_eq!(extract_chapter_and_verse("1 corinthians 13 verse 4."), None);
    assert_eq!(extract_chapter_and_verse("2 timothy 3 verse 16"), None);
}

#[test]
fn test_extract_verse_number_spoken() {
    assert_eq!(extract_verse_number("five"), Some(5));
    assert_eq!(extract_verse_number("three"), Some(3));
    assert_eq!(extract_verse_number("five?"), Some(5));
    assert_eq!(extract_verse_number("verse five"), Some(5));
    assert_eq!(extract_verse_number("5"), Some(5));

    // check_chapter_command handles two numbers.
    assert_eq!(extract_verse_number("five two"), None);
    assert_eq!(extract_verse_number("5 2"), None);
    assert_eq!(extract_verse_number("three five"), None);
    assert_eq!(extract_verse_number("3 5"), None);
}

#[test]
fn test_bare_number_as_chapter_after_chapter_keyword() {
    let mut rm = ReadingMode::new();
    let verses: Vec<(i32, String)> = (1..=10).map(|i| (i, format!("Verse {i} text."))).collect();
    assert!(rm.start(1, 1, "Genesis", 1, 1, verses));

    let result = rm.check_chapter_command("chapter");
    assert_eq!(result, None); // No navigation yet, just context set

    let result = said_then_read_on(&mut rm, "5");
    assert!(result.is_some());
    let change = result.unwrap();
    assert_eq!(change.new_chapter, 5);
    assert_eq!(change.start_verse, None);
}

#[test]
fn test_bare_two_numbers_as_chapter_verse() {
    let mut rm = ReadingMode::new();
    let verses: Vec<(i32, String)> = (1..=10).map(|i| (i, format!("Verse {i} text."))).collect();
    assert!(rm.start(1, 1, "Genesis", 1, 1, verses));

    let _ = rm.check_chapter_command("chapter");

    let result = rm.check_chapter_command("5 2");
    assert!(result.is_some());
    let change = result.unwrap();
    assert_eq!(change.new_chapter, 5);
    assert_eq!(change.start_verse, Some(2));
}

#[test]
fn test_spoken_numbers_in_context() {
    let mut rm = ReadingMode::new();
    let verses: Vec<(i32, String)> = (1..=10).map(|i| (i, format!("Verse {i} text."))).collect();
    assert!(rm.start(1, 1, "Genesis", 1, 1, verses));

    let _ = rm.check_chapter_command("chapter");

    let result = said_then_read_on(&mut rm, "five");
    assert!(result.is_some());
    let change = result.unwrap();
    assert_eq!(change.new_chapter, 5);
}

#[test]
fn test_context_resets_after_full_reference() {
    let mut rm = ReadingMode::new();
    let verses: Vec<(i32, String)> = (1..=10).map(|i| (i, format!("Verse {i} text."))).collect();
    assert!(rm.start(1, 1, "Genesis", 1, 1, verses));

    let _ = rm.check_chapter_command("chapter");

    let result = rm.check_chapter_command("chapter 3 verse 5");
    assert!(result.is_some());
    let change = result.unwrap();
    assert_eq!(change.new_chapter, 3);
    assert_eq!(change.start_verse, Some(5));
}

#[test]
fn a_verse_past_a_hundred_is_followed_when_said_in_words() {
    let verses = (1..=176).map(|verse| (verse, format!("Words of verse {verse}."))).collect();
    for said in ["Verse one oh five.", "Let us go to verse one hundred and five."] {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 19, "Psalms", 119, 100, Vec::clone(&verses)));
        let advance = rm.check_transcript(said).map(|advance| advance.verse);
        assert_eq!(advance, Some(105), "{said}");
    }
}

/// A reading of John 3, with 36 verses.
fn reading_john_3() -> ReadingMode {
    let mut rm = ReadingMode::new();
    let verses = (1..=36).map(|verse| (verse, format!("Words of verse {verse}."))).collect();
    assert!(rm.start(1, 43, "John", 3, 16, verses));
    rm
}

/// The chapter and verse `said` moves a reading of John 3 to.
fn john_3_moved_to(said: &str) -> Option<(i32, Option<i32>)> {
    let mut rm = reading_john_3();
    rm.check_chapter_command(said).map(|change| (change.new_chapter, change.start_verse))
}

#[test]
fn a_chapter_of_another_book_never_moves_the_reading() {
    for said in [
        "Kings chapter 18 verse 21.",
        "Corinthians, chapter 13, verse 4.",
        "The letter to the Corinthians, chapter 13 verse 4.",
        "In the book of Samuel, chapter 7, verse 14.",
        "Peter chapter 5 verse 7.",
        "The third book of Kings chapter 2 verse 3.",
        "Chapter 18 of Kings, verse 21.",
        "Chapter thirteen of the first letter to the Corinthians, verse 4.",
        "Romans chapter 8 verse 28.",
        "First Corinthians 13.",
        "Paul says it in Romans 8.",
    ] {
        let mut rm = reading_john_3();
        assert_eq!(rm.check_chapter_command(said), None, "{said}");
        assert_eq!(rm.check_transcript(said), None, "{said}");
        assert_eq!(rm.check_transcript("Verse 5."), None, "{said} then verse 5");
    }
}

#[test]
fn a_chapter_beside_no_other_book_is_the_open_ones() {
    for said in [
        "Chapter 5 verse 24.",
        "In this book, chapter 5 verse 24.",
        "John chapter 5 verse 24.",
        "In his book chapter 5 verse 24.",
        "Kings and priests. Chapter 5 verse 24.",
        "One of the kings, chapter 5 verse 24.",
        "We read Kings last week. Chapter 5 verse 24.",
    ] {
        assert_eq!(john_3_moved_to(said), Some((5, Some(24))), "{said}");
    }
    let verses = (1..=36).map(|verse| (verse, format!("Words of verse {verse}."))).collect();
    let mut rm = ReadingMode::new();
    assert!(rm.start(1, 46, "1 Corinthians", 3, 1, verses));
    let change = rm.check_chapter_command("Corinthians chapter 5 verse 24.");
    assert_eq!(change.map(|change| change.new_chapter), Some(5));
}

#[test]
fn a_waiting_chapter_gives_way_to_another_book() {
    for said in ["Romans 8.", "Romans, chapter 8.", "First Kings 18.", "Corinthians 13."] {
        let mut rm = reading_john_3();
        assert_eq!(rm.check_chapter_command("Next chapter."), None);
        assert_eq!(rm.check_chapter_command(said), None, "{said}");
        assert_eq!(rm.chapter_to_come(), None, "{said}");
    }
    for said in ["Romans says the same.", "Romans 8 says the same."] {
        let mut rm = reading_john_3();
        assert_eq!(rm.check_chapter_command("Next chapter."), None);
        let change = rm.check_chapter_command(said);
        assert_eq!(change.map(|change| change.new_chapter), Some(4), "{said}");
    }
}

#[test]
fn a_verse_named_after_a_verse_with_no_number_is_followed() {
    for (said, verse) in [
        ("The next verse, verse seventeen, says it again.", 17),
        ("Look at this verse, verse 18.", 18),
        ("In that verse, verse 21, we see truth.", 21),
    ] {
        let mut rm = reading_john_3();
        let advance = rm.check_transcript(said).map(|advance| advance.verse);
        assert_eq!(advance, Some(verse), "{said}");
    }
}
