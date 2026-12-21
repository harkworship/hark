/// Information about a single Bible book.
pub struct BookInfo {
    pub number: i32,
    pub name: &'static str,
    pub abbreviation: &'static str,
    pub aliases: &'static [&'static str],
}

pub const BOOKS: &[BookInfo] = &[
    // Old Testament
    BookInfo { number: 1, name: "Genesis", abbreviation: "Gen", aliases: &["Gen", "Ge", "Gn"] },
    BookInfo { number: 2, name: "Exodus", abbreviation: "Exod", aliases: &["Exod", "Exo", "Ex"] },
    BookInfo { number: 3, name: "Leviticus", abbreviation: "Lev", aliases: &["Lev", "Le", "Lv"] },
    BookInfo { number: 4, name: "Numbers", abbreviation: "Num", aliases: &["Num", "Nu", "Nm", "Nb"] },
    BookInfo { number: 5, name: "Deuteronomy", abbreviation: "Deut", aliases: &["Deut", "De", "Dt"] },
    BookInfo { number: 6, name: "Joshua", abbreviation: "Josh", aliases: &["Josh", "Jos", "Jsh"] },
    BookInfo { number: 7, name: "Judges", abbreviation: "Judg", aliases: &["Judg", "Jdg", "Jg", "Jdgs"] },
    BookInfo { number: 8, name: "Ruth", abbreviation: "Ruth", aliases: &["Ruth", "Rth", "Ru"] },
    BookInfo {
        number: 9, name: "1 Samuel", abbreviation: "1 Sam",
        aliases: &["1 Sam", "1 Sa", "1Sam", "1Sa", "First Samuel", "1st Samuel", "I Samuel", "One Samuel"],
    },
    BookInfo {
        number: 10, name: "2 Samuel", abbreviation: "2 Sam",
        aliases: &["2 Sam", "2 Sa", "2Sam", "2Sa", "Second Samuel", "2nd Samuel", "II Samuel", "Two Samuel"],
    },
    BookInfo {
        number: 11, name: "1 Kings", abbreviation: "1 Kgs",
        aliases: &["1 Kgs", "1 Ki", "1Kgs", "1Ki", "First Kings", "1st Kings", "I Kings", "One Kings"],
    },
    BookInfo {
        number: 12, name: "2 Kings", abbreviation: "2 Kgs",
        aliases: &["2 Kgs", "2 Ki", "2Kgs", "2Ki", "Second Kings", "2nd Kings", "II Kings", "Two Kings"],
    },
    BookInfo {
        number: 13, name: "1 Chronicles", abbreviation: "1 Chr",
        aliases: &["1 Chr", "1 Ch", "1Chr", "1Ch", "First Chronicles", "1st Chronicles", "I Chronicles", "One Chronicles"],
    },
    BookInfo {
        number: 14, name: "2 Chronicles", abbreviation: "2 Chr",
        aliases: &["2 Chr", "2 Ch", "2Chr", "2Ch", "Second Chronicles", "2nd Chronicles", "II Chronicles", "Two Chronicles"],
    },
    BookInfo { number: 15, name: "Ezra", abbreviation: "Ezra", aliases: &["Ezra", "Ezr"] },
    BookInfo { number: 16, name: "Nehemiah", abbreviation: "Neh", aliases: &["Neh", "Ne"] },
    BookInfo { number: 17, name: "Esther", abbreviation: "Esth", aliases: &["Esth", "Est", "Es"] },
    BookInfo { number: 18, name: "Job", abbreviation: "Job", aliases: &["Job", "Jb"] },
    BookInfo { number: 19, name: "Psalms", abbreviation: "Ps", aliases: &["Psalm", "Psalms", "Ps", "Psa", "Psm", "Pss"] },
    BookInfo { number: 20, name: "Proverbs", abbreviation: "Prov", aliases: &["Prov", "Pro", "Prv", "Pr"] },
    BookInfo { number: 21, name: "Ecclesiastes", abbreviation: "Eccl", aliases: &["Eccl", "Ecc", "Ec", "Qoh", "Ecclesiastics"] },
    // No "So" alias. It would match the English word "so" in transcripts.
    BookInfo { number: 22, name: "Song of Solomon", abbreviation: "Song", aliases: &["Song", "Song of Solomon", "Songs of Solomon", "Song of Songs", "SOS", "Cant", "Canticles"] },
    // No "Is" alias. It would match the English word "is" in transcripts.
    BookInfo { number: 23, name: "Isaiah", abbreviation: "Isa", aliases: &["Isa"] },
    BookInfo { number: 24, name: "Jeremiah", abbreviation: "Jer", aliases: &["Jer", "Je", "Jr"] },
    BookInfo { number: 25, name: "Lamentations", abbreviation: "Lam", aliases: &["Lam", "La"] },
    BookInfo { number: 26, name: "Ezekiel", abbreviation: "Ezek", aliases: &["Ezek", "Eze", "Ezk"] },
    BookInfo { number: 27, name: "Daniel", abbreviation: "Dan", aliases: &["Dan", "Da", "Dn"] },
    BookInfo { number: 28, name: "Hosea", abbreviation: "Hos", aliases: &["Hos", "Ho"] },
    BookInfo { number: 29, name: "Joel", abbreviation: "Joel", aliases: &["Joel", "Jl"] },
    // No "Am" alias. It would match the English word "am" in transcripts.
    BookInfo { number: 30, name: "Amos", abbreviation: "Amos", aliases: &["Amos"] },
    BookInfo { number: 31, name: "Obadiah", abbreviation: "Obad", aliases: &["Obad", "Ob"] },
    // No "Jon" alias. It is almost always the personal name, and as an exact
    // alias it would turn "Jon 3:16" into Jonah on the live screen. "Jonah"
    // and "Jnh" still reach the book.
    BookInfo { number: 32, name: "Jonah", abbreviation: "Jonah", aliases: &["Jonah", "Jnh"] },
    BookInfo { number: 33, name: "Micah", abbreviation: "Mic", aliases: &["Mic", "Mc"] },
    BookInfo { number: 34, name: "Nahum", abbreviation: "Nah", aliases: &["Nah", "Na"] },
    BookInfo { number: 35, name: "Habakkuk", abbreviation: "Hab", aliases: &["Hab", "Hb"] },
    BookInfo { number: 36, name: "Zephaniah", abbreviation: "Zeph", aliases: &["Zeph", "Zep", "Zp"] },
    BookInfo { number: 37, name: "Haggai", abbreviation: "Hag", aliases: &["Hag", "Hg"] },
    BookInfo { number: 38, name: "Zechariah", abbreviation: "Zech", aliases: &["Zech", "Zec", "Zc"] },
    BookInfo { number: 39, name: "Malachi", abbreviation: "Mal", aliases: &["Mal", "Ml"] },

    // New Testament
    BookInfo { number: 40, name: "Matthew", abbreviation: "Matt", aliases: &["Matt", "Mat", "Mt"] },
    BookInfo { number: 41, name: "Mark", abbreviation: "Mark", aliases: &["Mark", "Mrk", "Mk", "Mr"] },
    BookInfo { number: 42, name: "Luke", abbreviation: "Luke", aliases: &["Luke", "Luk", "Lk"] },
    BookInfo { number: 43, name: "John", abbreviation: "John", aliases: &["John", "Joh", "Jhn", "Jn"] },
    BookInfo { number: 44, name: "Acts", abbreviation: "Acts", aliases: &["Acts", "Act", "Ac", "Acts of the Apostles"] },
    BookInfo { number: 45, name: "Romans", abbreviation: "Rom", aliases: &["Rom", "Ro", "Rm"] },
    BookInfo {
        number: 46, name: "1 Corinthians", abbreviation: "1 Cor",
        aliases: &["1 Cor", "1 Co", "1Cor", "1Co", "First Corinthians", "1st Corinthians", "I Corinthians", "One Corinthians", "1st Cor"],
    },
    BookInfo {
        number: 47, name: "2 Corinthians", abbreviation: "2 Cor",
        aliases: &["2 Cor", "2 Co", "2Cor", "2Co", "Second Corinthians", "2nd Corinthians", "II Corinthians", "Two Corinthians", "2nd Cor"],
    },
    BookInfo { number: 48, name: "Galatians", abbreviation: "Gal", aliases: &["Gal", "Ga"] },
    BookInfo { number: 49, name: "Ephesians", abbreviation: "Eph", aliases: &["Eph", "Ephes"] },
    BookInfo { number: 50, name: "Philippians", abbreviation: "Phil", aliases: &["Phil", "Php", "Pp"] },
    BookInfo { number: 51, name: "Colossians", abbreviation: "Col", aliases: &["Col", "Co"] },
    BookInfo {
        number: 52, name: "1 Thessalonians", abbreviation: "1 Thess",
        aliases: &["1 Thess", "1 Th", "1Thess", "1Th", "First Thessalonians", "1st Thessalonians", "I Thessalonians", "One Thessalonians"],
    },
    BookInfo {
        number: 53, name: "2 Thessalonians", abbreviation: "2 Thess",
        aliases: &["2 Thess", "2 Th", "2Thess", "2Th", "Second Thessalonians", "2nd Thessalonians", "II Thessalonians", "Two Thessalonians"],
    },
    BookInfo {
        number: 54, name: "1 Timothy", abbreviation: "1 Tim",
        aliases: &["1 Tim", "1 Ti", "1Tim", "1Ti", "First Timothy", "1st Timothy", "I Timothy", "One Timothy"],
    },
    BookInfo {
        number: 55, name: "2 Timothy", abbreviation: "2 Tim",
        aliases: &["2 Tim", "2 Ti", "2Tim", "2Ti", "Second Timothy", "2nd Timothy", "II Timothy", "Two Timothy"],
    },
    BookInfo { number: 56, name: "Titus", abbreviation: "Titus", aliases: &["Titus", "Tit", "Ti"] },
    BookInfo { number: 57, name: "Philemon", abbreviation: "Phlm", aliases: &["Phlm", "Phm", "Philem"] },
    BookInfo { number: 58, name: "Hebrews", abbreviation: "Heb", aliases: &["Heb"] },
    BookInfo { number: 59, name: "James", abbreviation: "Jas", aliases: &["Jas", "Jm"] },
    BookInfo {
        number: 60, name: "1 Peter", abbreviation: "1 Pet",
        aliases: &["1 Pet", "1 Pe", "1Pet", "1Pe", "First Peter", "1st Peter", "I Peter", "One Peter"],
    },
    BookInfo {
        number: 61, name: "2 Peter", abbreviation: "2 Pet",
        aliases: &["2 Pet", "2 Pe", "2Pet", "2Pe", "Second Peter", "2nd Peter", "II Peter", "Two Peter"],
    },
    BookInfo {
        number: 62, name: "1 John", abbreviation: "1 John",
        aliases: &["1 John", "1 Jn", "1John", "1Jn", "First John", "1st John", "I John", "One John"],
    },
    BookInfo {
        number: 63, name: "2 John", abbreviation: "2 John",
        aliases: &["2 John", "2 Jn", "2John", "2Jn", "Second John", "2nd John", "II John", "Two John"],
    },
    BookInfo {
        number: 64, name: "3 John", abbreviation: "3 John",
        aliases: &["3 John", "3 Jn", "3John", "3Jn", "Third John", "3rd John", "III John", "Three John"],
    },
    BookInfo { number: 65, name: "Jude", abbreviation: "Jude", aliases: &["Jude", "Jud", "Jd"] },
    BookInfo { number: 66, name: "Revelation", abbreviation: "Rev", aliases: &["Rev", "Re", "Rv", "Apocalypse"] },
];

/// Books whose names are common English words or personal names. A bare
/// mention of one doesn't prime an incomplete reference. It needs a cue such
/// as an intro phrase, a chapter or verse keyword, or an adjacent number.
///
/// Multi-word titles like Song of Solomon and rare names like Titus and Jude
/// are left out. Gating them would cost recall and prevent almost no false
/// positives.
pub const AMBIGUOUS_BOOK_NUMBERS: &[i32] = &[
    4,  // Numbers
    7,  // Judges
    8,  // Ruth
    15, // Ezra
    17, // Esther
    18, // Job
    22, // Song (short alias)
    27, // Daniel
    29, // Joel
    30, // Amos
    40, // Matthew
    41, // Mark
    42, // Luke
    43, // John
    44, // Acts
    59, // James
    66, // Revelation
];

/// Whether a mention is a short form like "Dan" or "1 Cor" and not the name
/// a person says in full. Transcribers write full names, so a short form with
/// no cue is as likely a word, a nickname or a label ("mic 1 2"). The detector
/// makes it a card at most, and gives nothing at all when it is lowercase.
pub fn is_abbreviation(book_number: i32, mention: &str) -> bool {
    const FULL: &[&str] = &[
        "psalm",
        "song",
        "apocalypse",
        "songs of solomon",
        "song of songs",
        "canticles",
        "acts of the apostles",
        // How transcribers often spell Ecclesiastes.
        "ecclesiastics",
    ];
    let Some(book) = usize::try_from(book_number - 1).ok().and_then(|at| BOOKS.get(at)) else {
        return false;
    };
    let core = book.name.trim_start_matches(|ch: char| ch.is_ascii_digit() || ch == ' ');
    let ends_with_name = mention.len() >= core.len()
        && mention.as_bytes()[mention.len() - core.len()..].eq_ignore_ascii_case(core.as_bytes());
    // A fuzzy near miss ("Filipians") is not a short form, only an alias is.
    let alias = book.aliases.iter().any(|alias| alias.eq_ignore_ascii_case(mention));
    alias && !ends_with_name && !FULL.iter().any(|full| mention.eq_ignore_ascii_case(full))
}

pub fn is_ambiguous_book(book_number: i32) -> bool {
    AMBIGUOUS_BOOK_NUMBERS.contains(&book_number)
}

/// Bare family names that map to several numbered books. The detector never
/// guesses. It resolves them from a pending spoken ordinal or recent context,
/// or drops the mention. "john" is missing on purpose. Bare "John" means the
/// gospel, and the epistles are reached through ordinal aliases.
pub const FAMILY_NAMES: &[(&str, &[i32])] = &[
    ("samuel", &[9, 10]),
    ("kings", &[11, 12]),
    ("chronicles", &[13, 14]),
    ("corinthians", &[46, 47]),
    ("thessalonians", &[52, 53]),
    ("timothy", &[54, 55]),
    ("peter", &[60, 61]),
];
