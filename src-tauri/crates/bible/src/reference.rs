//! Reading a reference someone typed, such as "john 3:16" or "1 cor 13:4-7".
//!
//! This is the same reading the app's Bible picker does in `src/lib/bible-reference.ts`,
//! kept small: the phone's Search needs it on the Rust side, where the books are.

use crate::models::Book;

/// A place in a book. A missing `start` means the whole chapter was typed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TypedReference<'a> {
    pub book: &'a Book,
    pub chapter: i32,
    pub start: Option<i32>,
    pub end: Option<i32>,
}

/// Short forms people type, by standard book number. Two letters from the
/// start of a name count only when listed here, so words such as "he" and "so"
/// are not read as books. "jo" is John, the book people mean far more often
/// than Joshua or Jonah.
const SHORT: &[(i32, &[&str])] = &[
    (1, &["gn", "ge"]),
    (2, &["ex"]),
    (3, &["lv"]),
    (4, &["nm", "nb", "nu"]),
    (5, &["dt"]),
    (6, &["jsh"]),
    (7, &["jdg", "jg", "jdgs"]),
    (8, &["rth"]),
    (9, &["1sm"]),
    (10, &["2sm"]),
    (11, &["1kg", "1kgs"]),
    (12, &["2kg", "2kgs"]),
    (18, &["jb"]),
    (19, &["pss"]),
    (20, &["prv", "pr"]),
    (21, &["qoh", "ec"]),
    (22, &["sos", "ss", "sg", "cant", "songofsongs"]),
    (24, &["jr"]),
    (25, &["lm"]),
    (26, &["ezk"]),
    (27, &["dn", "da"]),
    (28, &["hs"]),
    (29, &["jl"]),
    (32, &["jnh"]),
    (33, &["mc"]),
    (35, &["hb"]),
    (36, &["zp"]),
    (37, &["hg"]),
    (38, &["zc"]),
    (39, &["ml"]),
    (40, &["mt"]),
    (41, &["mk", "mrk"]),
    (42, &["lk"]),
    (43, &["jn", "jhn", "jo"]),
    (44, &["ac"]),
    (45, &["rm", "ro"]),
    (48, &["ga"]),
    (49, &["ep"]),
    (50, &["php"]),
    (54, &["1tm"]),
    (55, &["2tm"]),
    (57, &["phm", "phlm"]),
    (59, &["jm"]),
    (60, &["1pt"]),
    (61, &["2pt"]),
    (62, &["1jn", "1jhn", "1jo"]),
    (63, &["2jn", "2jhn", "2jo"]),
    (64, &["3jn", "3jhn", "3jo"]),
    (65, &["jd"]),
    (66, &["rv", "revelations"]),
];

/// Lower case, no accents, no spaces or dots: "1 Cor." and "1cor" compare equal.
fn squash(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_whitespace() && *c != '.')
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ñ' => 'n',
            'ç' => 'c',
            other => other,
        })
        .collect()
}

/// "1 John" for a name stored as "I John", and the other way round.
fn swap_numeral(text: &str) -> String {
    let text = text.trim();
    let mut digits = text.chars();
    if let Some(first @ '1'..='3') = digits.next() {
        let rest = text[1..].trim_start();
        if rest.chars().next().is_some_and(char::is_alphabetic) {
            let roman = match first {
                '1' => "I",
                '2' => "II",
                _ => "III",
            };
            return format!("{roman} {rest}");
        }
    }
    for (roman, arabic) in [("III", '3'), ("II", '2'), ("I", '1')] {
        if text.get(..roman.len()).is_some_and(|head| head.eq_ignore_ascii_case(roman)) {
            let rest = &text[roman.len()..];
            if rest.starts_with(char::is_whitespace) {
                return format!("{arabic} {}", rest.trim_start());
            }
        }
    }
    text.to_string()
}

/// Some sources name books "I Samuel". On screen they read "1 Samuel".
fn label(name: &str) -> String {
    let swapped = swap_numeral(name);
    if swapped.starts_with(|c: char| c.is_ascii_digit()) && !name.starts_with(|c: char| c.is_ascii_digit()) {
        swapped
    } else {
        name.to_string()
    }
}

fn letters(text: &str) -> usize {
    text.chars().filter(|c| c.is_alphabetic()).count()
}

fn short_form<'a>(typed: &str, books: &'a [Book]) -> Option<&'a Book> {
    let wanted = [squash(typed), squash(&swap_numeral(typed))];
    let number = SHORT
        .iter()
        .find(|(_, forms)| forms.iter().any(|f| wanted.iter().any(|w| w == f)))?
        .0;
    books.iter().find(|b| b.book_number == number)
}

/// A book named whole, by its abbreviation, by a short form such as "jn", or
/// by the start of its name with at least three letters. The first book in
/// Bible order wins a tie.
fn find_book<'a>(typed: &str, books: &'a [Book]) -> Option<&'a Book> {
    if letters(typed) < 2 {
        return None;
    }
    let wanted = [squash(typed), squash(&swap_numeral(typed))];
    let names = |b: &Book| [squash(&b.name), squash(&label(&b.name)), squash(&b.abbreviation)];
    books
        .iter()
        .find(|b| names(b).iter().any(|n| wanted.contains(n)))
        .or_else(|| short_form(typed, books))
        .or_else(|| {
            if wanted[0].chars().count() < 3 {
                return None;
            }
            books.iter().find(|b| names(b).iter().any(|n| wanted.iter().any(|w| n.starts_with(w.as_str()))))
        })
}

#[derive(Clone, Copy, PartialEq)]
enum Join {
    Colon,
    Space,
    Dash,
}

/// What the numbers at the end of a query say.
struct Numbers<'a> {
    book: &'a str,
    chapter: i32,
    verses: Option<(i32, i32)>,
    /// Written "Jude 3-5": a range with no chapter.
    bare_range: bool,
}

/// "3 verse 16" and "3v16" as "3:16", "16 to 18" as "16-18", and "john chapter 3" as "john 3".
/// The start of "verse" counts too, since the operator may still be typing it. The second part
/// says whether a verse was named with no chapter, as in "jude verse 5".
fn without_words(query: &str) -> (String, bool) {
    let mut out = String::with_capacity(query.len());
    let mut verse_alone = false;
    let mut rest = query;
    while let Some(at) = rest.find(char::is_alphabetic) {
        out.push_str(&rest[..at]);
        let end = rest[at..].find(|c: char| !c.is_alphabetic()).map_or(rest.len(), |n| at + n);
        let word = rest[at..end].to_lowercase();
        let typed = &rest[at..end];
        rest = &rest[end..];
        let after_number = out.trim_end().ends_with(|c: char| c.is_ascii_digit());
        let next = rest.trim_start_matches(['.', ' ']);
        let before_number = next.starts_with(|c: char| c.is_ascii_digit());
        let after_book = before_number && letters(&out) > 0;
        let is_verse = "verses".starts_with(&word) || word == "vs";
        if after_number && is_verse {
            out.push(':');
        } else if after_number && matches!(word.as_str(), "to" | "through") && (before_number || next.is_empty()) {
            out.push('-');
        } else if after_book && is_verse {
            verse_alone = true;
        } else if !(after_book && (word == "chapter" || word == "ch" && !is_roman(&out))) {
            out.push_str(typed);
        }
    }
    (out + rest, verse_alone)
}

/// "II", as before the "Ch" of Chronicles.
fn is_roman(typed: &str) -> bool {
    let typed = typed.trim();
    (1..=3).contains(&typed.len()) && typed.chars().all(|c| matches!(c, 'i' | 'I'))
}

/// The numbers at the end of the query and the book name before them. A
/// trailing ":" or "-" is ignored while the operator is still typing, and an
/// en dash is a hyphen.
fn read_numbers(query: &str) -> Option<Numbers<'_>> {
    let q = query.trim().trim_end_matches([':', '.', '-', '–']).trim_end();
    let tail_at = q
        .char_indices()
        .rev()
        .take_while(|(_, c)| c.is_ascii_digit() || c.is_whitespace() || matches!(c, ':' | '.' | '-' | '–'))
        .last()
        .map_or(q.len(), |(i, _)| i);
    let (book, tail) = q.split_at(tail_at);
    let mut numbers: Vec<(i32, Join)> = Vec::new();
    let mut chars = tail.trim_start_matches(|c: char| !c.is_ascii_digit()).chars().peekable();
    while chars.peek().is_some() {
        let mut digits = String::new();
        while let Some(d) = chars.next_if(char::is_ascii_digit) {
            digits.push(d);
        }
        let mut join = Join::Space;
        while let Some(c) = chars.next_if(|c| !c.is_ascii_digit()) {
            match c {
                '-' | '–' => join = Join::Dash,
                ':' | '.' if join != Join::Dash => join = Join::Colon,
                _ => {}
            }
        }
        if digits.is_empty() || digits.len() > 4 {
            return None;
        }
        numbers.push((digits.parse().ok()?, join));
    }
    let book = book.trim();
    match numbers.as_slice() {
        [(chapter, _)] => Some(Numbers { book, chapter: *chapter, verses: None, bare_range: false }),
        [(a, Join::Dash), (b, _)] => {
            Some(Numbers { book, chapter: 1, verses: Some((*a.min(b), *a.max(b))), bare_range: true })
        }
        [(chapter, _), (verse, _)] => {
            Some(Numbers { book, chapter: *chapter, verses: Some((*verse, *verse)), bare_range: false })
        }
        [(chapter, _), (a, Join::Dash), (b, _)] => {
            Some(Numbers { book, chapter: *chapter, verses: Some((*a.min(b), *a.max(b))), bare_range: false })
        }
        _ => None,
    }
}

/// Read a typed reference against a translation's books.
///
/// `John 3:16`, `jn 3.16`, `john 3 verse 16`, `1 cor 13:4-7`, `I John 4` and `Jude 3-5` all
/// work.
/// A chapter alone has no verse. Chapter and verse 0, and a chapter the book
/// doesn't have, are no place. In a book of one chapter a single number is a
/// verse, as in `Jude 3`.
#[must_use]
pub fn parse_typed_reference<'a>(query: &str, books: &'a [Book]) -> Option<TypedReference<'a>> {
    let (query, verse_alone) = without_words(query);
    let numbers = read_numbers(&query)?;
    let book = find_book(numbers.book, books)?;
    let (mut chapter, mut verses) = (numbers.chapter, numbers.verses);
    if book.chapters == 1 && verses.is_none() && chapter > 1 {
        verses = Some((chapter, chapter));
        chapter = 1;
    }
    if (numbers.bare_range || verse_alone) && book.chapters != 1 {
        return None;
    }
    if chapter < 1 || chapter > book.chapters.max(1) || verses.is_some_and(|(a, _)| a < 1) {
        return None;
    }
    Some(TypedReference { book, chapter, start: verses.map(|v| v.0), end: verses.map(|v| v.1) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book(number: i32, name: &str, abbreviation: &str, chapters: i32) -> Book {
        Book {
            id: i64::from(number),
            translation_id: 1,
            book_number: number,
            name: name.into(),
            abbreviation: abbreviation.into(),
            testament: if number < 40 { "OT" } else { "NT" }.into(),
            chapters,
        }
    }

    fn books() -> Vec<Book> {
        vec![
            book(1, "Genesis", "Gen", 50),
            book(19, "Psalms", "Psa", 150),
            book(22, "Song of Solomon", "Son", 8),
            book(43, "John", "Joh", 21),
            book(45, "Romans", "Rom", 16),
            book(46, "1 Corinthians", "1Co", 16),
            book(62, "I John", "1Jo", 5),
            book(65, "Jude", "Jud", 1),
            book(66, "Revelation", "Rev", 22),
        ]
    }

    fn read(query: &str) -> Option<(i32, i32, Option<i32>, Option<i32>)> {
        let books = books();
        parse_typed_reference(query, &books).map(|r| (r.book.book_number, r.chapter, r.start, r.end))
    }

    #[test]
    fn a_book_chapter_and_verse_in_the_ways_people_type_them() {
        let john316 = Some((43, 3, Some(16), Some(16)));
        for q in ["john 3:16", "John 3:16", "  JOHN 3 : 16 ", "jn 3:16", "john 3.16", "john 3 16", "joh 3:16", "john 3:16:", "john 3:16-", "john 3:16–"] {
            assert_eq!(read(q), john316, "{q}");
        }
    }

    #[test]
    fn the_words_people_put_between_the_numbers_are_read() {
        let john316 = Some((43, 3, Some(16), Some(16)));
        for q in ["john 3 verse 16", "john 3 v 16", "john 3v16", "John 3 V. 16", "john 3 vs16", "john chapter 3 verse 16", "john ch. 3 v16", "john ch3v16"] {
            assert_eq!(read(q), john316, "{q}");
        }
        assert_eq!(read("1 cor 13 verses 4-7"), Some((46, 13, Some(4), Some(7))));
        // Still typing.
        for q in ["john 3 v", "john 3 ver", "john 3 verse", "john 3 verse ", "john chapter 3"] {
            assert_eq!(read(q), Some((43, 3, None, None)), "{q}");
        }
        for q in ["verse 16", "chapter 3", "3 verse 16", "john 3 vex 16", "john verse 16", "hymn 100 verse 2"] {
            assert_eq!(read(q), None, "{q}");
        }
    }

    #[test]
    fn a_range_said_with_to_is_read_and_so_is_a_verse_of_a_book_of_one_chapter() {
        let john = Some((43, 3, Some(16), Some(18)));
        for q in ["john 3 verses 16 to 18", "john 3:16 to 18", "john 3 16 through 18", "john 3:16to18"] {
            assert_eq!(read(q), john, "{q}");
        }
        // Still typing.
        assert_eq!(read("john 3:16 to"), Some((43, 3, Some(16), Some(16))));
        for q in ["jude verse 5", "jude v 5", "Jude v. 5"] {
            assert_eq!(read(q), Some((65, 1, Some(5), Some(5))), "{q}");
        }
        assert_eq!(read("jude verses 3 to 5"), Some((65, 1, Some(3), Some(5))));
        for q in ["john verse 16", "john verses 3 to 5", "john 3 to 5", "to 5"] {
            assert_eq!(read(q), None, "{q}");
        }
    }

    #[test]
    fn the_ch_of_chronicles_stays_after_a_roman_numeral() {
        let books = [
            book(13, "I Chronicles", "1Chr", 29),
            book(14, "II Chronicles", "2Chr", 36),
            book(62, "I John", "1Jo", 5),
        ];
        let read = |q: &str| parse_typed_reference(q, &books).map(|r| (r.book.book_number, r.chapter, r.start));
        assert_eq!(read("II Ch 7:14"), Some((14, 7, Some(14))));
        assert_eq!(read("i ch 16"), Some((13, 16, None)));
        assert_eq!(read("2 ch 7:14"), Some((14, 7, Some(14))));
        assert_eq!(read("I John ch 4"), Some((62, 4, None)));
    }

    #[test]
    fn ranges_run_low_to_high_and_take_an_en_dash() {
        assert_eq!(read("1 cor 13:4-7"), Some((46, 13, Some(4), Some(7))));
        assert_eq!(read("romans 8:28–30"), Some((45, 8, Some(28), Some(30))));
        assert_eq!(read("romans 8:30-28"), Some((45, 8, Some(28), Some(30))));
        assert_eq!(read("john 3 16-18"), Some((43, 3, Some(16), Some(18))));
    }

    #[test]
    fn a_chapter_alone_has_no_verse() {
        assert_eq!(read("psalm 23"), Some((19, 23, None, None)));
        assert_eq!(read("rev 21"), Some((66, 21, None, None)));
        assert_eq!(read("gen 1"), Some((1, 1, None, None)));
    }

    #[test]
    fn numbered_books_take_either_numeral_style() {
        assert_eq!(read("1 john 4:8"), Some((62, 4, Some(8), Some(8))));
        assert_eq!(read("I John 4:8"), Some((62, 4, Some(8), Some(8))));
        assert_eq!(read("1jn 4"), Some((62, 4, None, None)));
        assert_eq!(read("i cor 13"), Some((46, 13, None, None)));
        assert_eq!(read("song of solomon 2:1"), Some((22, 2, Some(1), Some(1))));
    }

    #[test]
    fn in_a_book_of_one_chapter_a_number_is_a_verse() {
        assert_eq!(read("jude 3"), Some((65, 1, Some(3), Some(3))));
        assert_eq!(read("jude 3-5"), Some((65, 1, Some(3), Some(5))));
        assert_eq!(read("jude 1:3"), Some((65, 1, Some(3), Some(3))));
        // A range with no colon means nothing in a book of many chapters.
        assert_eq!(read("john 3-5"), None);
    }

    #[test]
    fn what_is_not_a_place_is_not_read() {
        for q in ["", "  ", "john", "john 0", "john 0:1", "john 3:0", "john 22", "jude 0", "he 3", "a 1", "xyz 3:16", "100", "3:16", "hymn 100", "amazing grace", "john 12345", "john 3:16 17", "john 1:2:3:4"] {
            assert_eq!(read(q), None, "{q}");
        }
    }

    #[test]
    fn a_loose_start_of_a_name_needs_three_letters() {
        assert_eq!(read("rom 8"), Some((45, 8, None, None)));
        assert_eq!(read("ro 8"), Some((45, 8, None, None)));
        assert_eq!(read("ps 23"), None);
        assert_eq!(read("psa 23"), Some((19, 23, None, None)));
    }

    /// The books as Hark ships them: the name, the abbreviation, and the short forms people type.
    const SHIPPED: [(&str, &str, &str); 66] = [
        ("Genesis", "Gen", "gn ge"),
        ("Exodus", "Exod", "ex"),
        ("Leviticus", "Lev", "lv"),
        ("Numbers", "Num", "nm nb nu"),
        ("Deuteronomy", "Deut", "dt"),
        ("Joshua", "Josh", "jsh jos"),
        ("Judges", "Judg", "jdg jg jdgs jud"),
        ("Ruth", "Ruth", "rth"),
        ("I Samuel", "1Sam", "1sm isam 1samuel"),
        ("II Samuel", "2Sam", "2sm 2samuel"),
        ("I Kings", "1Kgs", "1kg 1ki"),
        ("II Kings", "2Kgs", "2kg 2ki"),
        ("I Chronicles", "1Chr", "1ch"),
        ("II Chronicles", "2Chr", "2ch"),
        ("Ezra", "Ezra", "ezr"),
        ("Nehemiah", "Neh", ""),
        ("Esther", "Esth", "est"),
        ("Job", "Job", "jb"),
        ("Psalms", "Ps", "pss psalm"),
        ("Proverbs", "Prov", "prv pr"),
        ("Ecclesiastes", "Eccl", "qoh ec ecc"),
        ("Song of Solomon", "Song", "sos ss sg cant songofsongs"),
        ("Isaiah", "Isa", ""),
        ("Jeremiah", "Jer", "jr"),
        ("Lamentations", "Lam", "lm"),
        ("Ezekiel", "Ezek", "ezk eze"),
        ("Daniel", "Dan", "dn da"),
        ("Hosea", "Hos", "hs"),
        ("Joel", "Joel", "jl"),
        ("Amos", "Amos", "amo"),
        ("Obadiah", "Obad", "oba"),
        ("Jonah", "Jonah", "jnh jon"),
        ("Micah", "Mic", "mc"),
        ("Nahum", "Nah", ""),
        ("Habakkuk", "Hab", "hb"),
        ("Zephaniah", "Zeph", "zp zep"),
        ("Haggai", "Hag", "hg"),
        ("Zechariah", "Zech", "zc zec"),
        ("Malachi", "Mal", "ml"),
        ("Matthew", "Matt", "mt mat"),
        ("Mark", "Mark", "mk mrk mar"),
        ("Luke", "Luke", "lk luk"),
        ("John", "John", "jn jhn jo joh"),
        ("Acts", "Acts", "ac act"),
        ("Romans", "Rom", "rm ro"),
        ("I Corinthians", "1Cor", "1co"),
        ("II Corinthians", "2Cor", "2co"),
        ("Galatians", "Gal", "ga"),
        ("Ephesians", "Eph", "ep"),
        ("Philippians", "Phil", "php phi"),
        ("Colossians", "Col", ""),
        ("I Thessalonians", "1Thess", "1th"),
        ("II Thessalonians", "2Thess", "2th"),
        ("I Timothy", "1Tim", "1tm 1ti"),
        ("II Timothy", "2Tim", "2tm 2ti"),
        ("Titus", "Titus", "tit"),
        ("Philemon", "Phlm", "phm philem"),
        ("Hebrews", "Heb", ""),
        ("James", "Jas", "jm jam"),
        ("I Peter", "1Pet", "1pt 1pe"),
        ("II Peter", "2Pet", "2pt 2pe"),
        ("I John", "1John", "1jn 1jhn 1jo"),
        ("II John", "2John", "2jn 2jhn 2jo"),
        ("III John", "3John", "3jn 3jhn 3jo"),
        ("Jude", "Jude", "jd"),
        ("Revelation", "Rev", "rv revelations"),
    ];

    /// The number of the book `typed` names among the 66 Hark ships.
    fn shipped(typed: &str) -> Option<i32> {
        let books: Vec<Book> =
            SHIPPED.iter().zip(1..).map(|((name, abbreviation, _), n)| book(n, name, abbreviation, 5)).collect();
        parse_typed_reference(&format!("{typed} 1"), &books).map(|r| r.book.book_number)
    }

    #[test]
    fn every_book_is_found_by_its_name_its_abbreviation_and_its_short_forms() {
        for ((name, abbreviation, short), number) in SHIPPED.iter().zip(1..) {
            for typed in [*name, *abbreviation].into_iter().chain(short.split_whitespace()) {
                assert_eq!(shipped(typed), Some(number), "{typed}");
            }
        }
    }

    #[test]
    fn each_numbered_book_is_found_by_either_numeral() {
        for (typed, number) in [
            ("1 samuel", 9), ("I sam", 9), ("2 samuel", 10), ("ii samuel", 10), ("II Sam.", 10), ("2kings", 12),
            ("i pet", 60), ("2 peter", 61), ("i jn", 62), ("ii jn", 63), ("3 john", 64), ("iii jn", 64),
        ] {
            assert_eq!(shipped(typed), Some(number), "{typed}");
        }
        // A Bible that writes its books "2 Samuel" is found by "II Samuel" too.
        let books = [book(10, "2 Samuel", "2Sa", 24), book(64, "3 John", "3Jo", 1)];
        for (typed, number) in [("II Samuel 7", 10), ("ii sam 7", 10), ("III John 1", 64)] {
            assert_eq!(parse_typed_reference(typed, &books).map(|r| r.book.book_number), Some(number), "{typed}");
        }
    }

    #[test]
    fn a_book_name_with_accents_is_found_without_them() {
        for (name, typed) in [
            ("Génesis", "genesis"), ("Éxodo", "exodo"), ("Genèse", "GENESE"), ("Ésaïe", "esaie"), ("João", "joao"),
            ("Lamentações", "lamentacoes"), ("Cânticos", "canticos"), ("Römer", "romer"), ("Könige", "konige"),
            ("Malaquías", "malaquias"), ("Jó Livro", "jo livro"), ("Dañiel", "daniel"), ("Lúcas", "lucas"),
        ] {
            let books = [book(1, name, "Xyz", 50)];
            for typed in [typed, name] {
                assert!(parse_typed_reference(&format!("{typed} 1"), &books).is_some(), "{typed} for {name}");
            }
        }
    }
}
