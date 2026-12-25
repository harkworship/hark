pub(crate) const BIBLE_BOOKS: [&str; 66] = [
    "Genesis",
    "Exodus",
    "Leviticus",
    "Numbers",
    "Deuteronomy",
    "Joshua",
    "Judges",
    "Ruth",
    "1 Samuel",
    "2 Samuel",
    "1 Kings",
    "2 Kings",
    "1 Chronicles",
    "2 Chronicles",
    "Ezra",
    "Nehemiah",
    "Esther",
    "Job",
    "Psalms",
    "Proverbs",
    "Ecclesiastes",
    "Song of Solomon",
    "Isaiah",
    "Jeremiah",
    "Lamentations",
    "Ezekiel",
    "Daniel",
    "Hosea",
    "Joel",
    "Amos",
    "Obadiah",
    "Jonah",
    "Micah",
    "Nahum",
    "Habakkuk",
    "Zephaniah",
    "Haggai",
    "Zechariah",
    "Malachi",
    "Matthew",
    "Mark",
    "Luke",
    "John",
    "Acts",
    "Romans",
    "1 Corinthians",
    "2 Corinthians",
    "Galatians",
    "Ephesians",
    "Philippians",
    "Colossians",
    "1 Thessalonians",
    "2 Thessalonians",
    "1 Timothy",
    "2 Timothy",
    "Titus",
    "Philemon",
    "Hebrews",
    "James",
    "1 Peter",
    "2 Peter",
    "1 John",
    "2 John",
    "3 John",
    "Jude",
    "Revelation",
];

/// Returns Bible book names, common abbreviations, spoken forms, and theological terms
/// for use as Deepgram keyword boosting.
pub fn bible_keyterms() -> Vec<String> {
    let mut terms: Vec<String> = BIBLE_BOOKS.iter().map(ToString::to_string).collect();

    // Worship and song terms. Song detection keys on these words, and without
    // boosting Deepgram hears "hymn" as "him" or "hem" in live use. They go
    // before the abbreviations because deepgram.rs caps keyterms at 100 and
    // fills in order, so anything after the abbreviations gets dropped.
    let worship = [
        "hymn",
        "hymnal",
        "hymn number",
        "sing hymn",
        "chorus",
        "stanza",
        // "Twi hymnal" as a phrase, so a lone "tree" is not pulled toward it.
        "Twi hymnal",
        "Nkekaho",
    ];
    terms.extend(worship.iter().map(ToString::to_string));

    // Common abbreviations
    let abbreviations = [
        "Gen", "Exod", "Lev", "Num", "Deut", "Josh", "Judg", "Sam", "Kgs", "Chr", "Neh",
        "Esth", "Ps", "Prov", "Eccl", "Isa", "Jer", "Lam", "Ezek", "Dan", "Hos", "Obad",
        "Mic", "Nah", "Hab", "Zeph", "Hag", "Zech", "Mal", "Matt", "Mk", "Lk", "Jn", "Rom",
        "Cor", "Gal", "Eph", "Phil", "Col", "Thess", "Tim", "Tit", "Phlm", "Heb", "Jas",
        "Pet", "Rev",
    ];
    terms.extend(abbreviations.iter().map(ToString::to_string));

    // Spoken forms
    let spoken = [
        "First Samuel",
        "Second Samuel",
        "First Kings",
        "Second Kings",
        "First Chronicles",
        "Second Chronicles",
        "First Corinthians",
        "Second Corinthians",
        "First Thessalonians",
        "Second Thessalonians",
        "First Timothy",
        "Second Timothy",
        "First Peter",
        "Second Peter",
        "First John",
        "Second John",
        "Third John",
        "Song of Songs",
    ];
    terms.extend(spoken.iter().map(ToString::to_string));

    // Theological terms
    let theological = [
        "justification",
        "sanctification",
        "propitiation",
        "eschatology",
        "atonement",
        "redemption",
        "righteousness",
        "covenant",
        "baptism",
        "resurrection",
        "crucifixion",
        "salvation",
        "repentance",
        "grace",
        "mercy",
        "forgiveness",
        "reconciliation",
        "glorification",
        "predestination",
        "sovereignty",
        "omniscience",
        "omnipotence",
        "trinity",
        "incarnation",
        "ascension",
        "transfiguration",
        "beatitudes",
        "tabernacle",
        "ark of the covenant",
        "Melchizedek",
        "Nebuchadnezzar",
    ];
    terms.extend(theological.iter().map(ToString::to_string));

    terms
}

#[cfg(test)]
mod tests {
    use super::*;

    /// deepgram.rs builds its keyterm list from 5 core terms plus this list,
    /// capped at 100. Verse and song detection depend on the books and the
    /// worship terms, so check that they fall inside the cap.
    #[test]
    fn every_book_and_worship_term_survives_the_100_term_cap() {
        let terms = bible_keyterms();
        let worship = [
            "hymn", "hymnal", "hymn number", "sing hymn", "chorus", "stanza", "Twi hymnal", "Nkekaho",
        ];
        for needed in BIBLE_BOOKS.into_iter().chain(worship) {
            let pos = terms
                .iter()
                .position(|t| t == needed)
                .unwrap_or_else(|| panic!("{needed} missing from keyterms"));
            assert!(
                pos + 5 < 100,
                "{needed} at position {pos} would be dropped by the 100-term cap"
            );
        }
    }
}
