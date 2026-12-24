//! What counts as asking for a Bible, line by line.

use super::*;

/// Lines from sermons that name a Bible, or a word that is also one, and ask for nothing.
const TALK: &[&str] = &[
    "The message of the cross is foolishness to those who are perishing.",
    "The French Revolution changed how people thought about the church.",
    "There is power in the message.",
    "I want you to get the message this morning.",
    "The title of my message is grace.",
    "In the message this morning we saw three things.",
    "God can use the message you heard as a child.",
    "Go to the message he preached last week.",
    "Send me a message after the service.",
    "He preached in French for an hour.",
    "In French, the word is grace with a cedilla.",
    "She learned to pray in Spanish.",
    "The Spanish speaking service starts at six.",
    "The Portuguese came to Elmina in fourteen eighty two.",
    "Our Spanish brothers and sisters are with us today.",
    "Cast the net on the right side of the boat.",
    "There were so many fish in the net.",
    "Peter put it in the net.",
    "They left the net and followed him.",
    "The net was full of a hundred and fifty three fish.",
    "This is good news for the poor.",
    "I have good news for you.",
    "Lord, give me good news this week.",
    "The good news is that he is risen.",
    "They brought good news to the city.",
    "His fears were amplified by the storm.",
    "The sound was amplified so everybody could hear.",
    "Turn the amp down, please.",
    "King James was a king who loved the church.",
    "King James commissioned forty seven scholars.",
    "In King James' day nobody read it for themselves.",
    "I grew up on the King James.",
    "My grandmother had a King James Bible by her bed.",
    "The King James Version was published in sixteen eleven.",
    "I love the New Living Translation.",
    "The NIV was published in nineteen seventy eight.",
    "Some of you have the NIV, some have the ESV.",
    "That word is not in the NIV.",
    "You won't find that phrase in the ESV.",
    "The NIV says love where the KJV says charity.",
    "They studied at the New International Bible College.",
    "We are called to new living, not old habits.",
    "The new American church was planted by missionaries.",
    "He raised the standard, the Christian standard, for all of us.",
    "That is the English standard of politeness.",
    "The Berean church searched the scriptures every day.",
    "The Chinese church is growing.",
    "Martin Luther gave Germany a German Bible.",
    "Put that in contemporary English and it says he was fed up.",
    "He read it in French and the people wept.",
    "They sang it in Portuguese.",
    "The French translation of this word is interesting.",
    "How do you say it in French?",
    "There is joy in new living.",
    "Don't read it in the NIV.",
    "Have you heard it in the message?",
    "Turn with me to the message of the cross.",
    "King James and his men worked for seven years.",
    "They had the NIV, the ESV, the NLT.",
    "Tell me about the Bible.",
    "This is a MP from Accra.",
    "Give us a MP who prays.",
];

/// Requests, as preachers say them and as Whisper and Deepgram write them, and the Bible asked for.
const REQUESTS: &[(&str, &str)] = &[
    ("Read it in the ASV.", "ASV"),
    ("Let's read it in the NIV.", "NIV"),
    ("read it in the n i v", "NIV"),
    ("Read it in the N.I.V.", "NIV"),
    ("Can we see that in the N-I-V?", "NIV"),
    ("Give me the N IV.", "NIV"),
    ("Read it in the A M P.", "AMP"),
    ("give me the a s v", "ASV"),
    ("Switch to the N K J V, please.", "NKJV"),
    ("NIV.", "NIV"),
    ("Okay, NIV, please.", "NIV"),
    ("King James Version", "KJV"),
    ("King James Version, please.", "KJV"),
    ("John 3:16 NIV", "NIV"),
    ("John 3:16, NIV.", "NIV"),
    ("I love the NIV. Next slide, ESV.", "ESV"),
    ("John three sixteen, ESV.", "ESV"),
    ("Romans 8 verse 28 in the Amplified.", "AMP"),
    ("NIV, John 3:16.", "NIV"),
    ("NLT First Corinthians 13.", "NLT"),
    ("John 3:16, King James.", "KJV"),
    ("John 3:16 in the message.", "MSG"),
    ("John 3 verse 16 to 18 in the message.", "MSG"),
    ("Psalm 23 in French.", "FreJND"),
    ("Let us read it in King James.", "KJV"),
    ("In the King James it says charity.", "KJV"),
    ("Let's look at that in the New King James Version.", "NKJV"),
    ("Let's go to the ESV.", "ESV"),
    ("Go back to the King James.", "KJV"),
    ("Switch from the NIV to the ESV.", "ESV"),
    ("Change it to the New Living Translation.", "NLT"),
    ("Change the Bible to NASB.", "NASB"),
    ("Can you put it in the message?", "MSG"),
    ("Can we have that in the Message Bible, please?", "MSG"),
    ("Let us hear it in the Good News.", "GNT"),
    ("Give me the Good News Bible.", "GNT"),
    ("Show us that in the Good News Translation.", "GNT"),
    ("Why don't we read it in the CSB?", "CSB"),
    ("I want to read that from the message.", "MSG"),
    ("Use the Amplified.", "AMP"),
    ("Let's use the English Standard Version.", "ESV"),
    ("I'm reading from the New American Standard.", "NASB"),
    ("We are reading from the NRSV this morning.", "NRSV"),
    ("This is the New Living Translation.", "NLT"),
    ("Please read verse five in Spanish.", "SpaRV"),
    ("Let's have it in French now.", "FreJND"),
    ("Can I have that in Portuguese?", "PorBLivre"),
    ("Read it in Reina Valera.", "SpaRV"),
    ("Read it in the Berean Standard Bible.", "BSB"),
    ("Give me the BSB.", "BSB"),
    ("Show me Young’s Literal Translation.", "YLT"),
    ("Read that in the YLT.", "YLT"),
    ("Let's see the American Standard Version.", "ASV"),
    ("Can we read it in German?", "GerElb1905"),
    ("Read it in the Elberfelder.", "GerElb1905"),
    ("Please show it in Chinese.", "ChiUn"),
    ("Read it in the NET.", "NET"),
    ("Switch to the NET Bible.", "NET"),
    (
        "Let's read the same verse in the Contemporary English Version.",
        "CEV",
    ),
    ("Not the KJV. Give me the RSV.", "RSV"),
    ("Can I have it in the NIV, and then in the ESV?", "ESV"),
    ("Holman Christian Standard Bible, please.", "HCSB"),
    ("Not the NIV, the ESV.", "ESV"),
    ("Next slide, NIV.", "NIV"),
    ("French, please.", "FreJND"),
    ("What does the NIV say?", "NIV"),
    ("The Amplified Bible says it like this.", "AMP"),
    ("Give me the message version of verse five.", "MSG"),
    ("I'll be reading from the New King James.", "NKJV"),
    (
        "Our text is taken from the New International Version.",
        "NIV",
    ),
];

#[test]
fn talk_that_names_a_bible_changes_nothing() {
    let wrong: Vec<_> = TALK
        .iter()
        .filter_map(|line| Some((line, translation_command(line)?)))
        .collect();
    assert!(wrong.is_empty(), "{} switched: {wrong:#?}", wrong.len());
}

#[test]
fn a_request_changes_the_bible() {
    let wrong: Vec<_> = REQUESTS
        .iter()
        .map(|(line, bible)| (line, translation_command(line), bible))
        .filter(|(_, got, bible)| got.as_deref() != Some(**bible))
        .collect();
    assert!(wrong.is_empty(), "{} missed: {wrong:#?}", wrong.len());
}

/// Unfinished words, which the provider may still add to.
#[test]
fn an_unfinished_line_waits_for_a_word_that_could_change_it() {
    let waits = [
        "Give me the message",
        "Give me the message.",
        "Read it in the message",
        "Let's read it in French",
        "In the King James",
        "NIV",
        "Let's use the new living",
    ];
    for line in waits {
        assert_eq!(early_translation_command(line), None, "{line}");
        assert!(translation_command(line).is_some(), "{line}");
    }
    let sure = [
        ("Read it in the NIV", "NIV"),
        ("John 3:16 NIV", "NIV"),
        ("Give me the message, and then", "MSG"),
        ("In the King James it says", "KJV"),
        ("Let's use the New Living Translation", "NLT"),
        ("Switch to the ESV", "ESV"),
    ];
    for (line, bible) in sure {
        assert_eq!(
            early_translation_command(line).as_deref(),
            Some(bible),
            "{line}"
        );
    }
}
