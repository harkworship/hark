//! Hymnals as people name them aloud, so "MHB 432" is read in the Methodist Hymn Book and
//! never in whatever hymnal numbers go to by default.

use std::borrow::Cow;

use hark_bible::HymnalInfo;

/// A hymnal people call by name before a number.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HymnalName {
    /// The slug the hymnal has when Hark ships it as a pack, or a stand-in for one it doesn't.
    pub key: Cow<'static, str>,
    /// The name to show the operator.
    pub name: Cow<'static, str>,
    /// Lowercase ways it is said. Those without a hymn word in them only name the hymnal
    /// when a number or a hymn word comes next, so "the PCG youth" names nothing. A hymnal
    /// read from the words said ("the Ga hymn book") has none.
    aliases: &'static [&'static str],
}

const fn known(
    key: &'static str,
    name: &'static str,
    aliases: &'static [&'static str],
) -> HymnalName {
    HymnalName { key: Cow::Borrowed(key), name: Cow::Borrowed(name), aliases }
}

/// The key of a Twi hymnal named without its church.
const TWI: &str = "twi";

/// The hymnals people name in a service. The first six are the ones Hark can install, the
/// rest are well-known books it doesn't have, so a number said with them is never read in
/// another book. Any other book is read from the words said, by [`other_hymnal`].
pub static HYMNAL_NAMES: &[HymnalName] = &[
    known("sda", "SDA Hymnal", &["sda hymnal", "sda hymn book", "sda hymn", "sda", "adventist hymnal"]),
    known("popular", "Popular Hymns", &["popular hymns", "popular hymnal"]),
    known("pcg-twi", "Presbyterian Hymnal (Twi)", &["pcg twi", "presbyterian twi"]),
    known("sda-twi", "SDA Hymnal (Twi)", &["sda twi", "adventist twi"]),
    // Twi without the church: which Twi hymnal it is depends on what is installed, see
    // [`book_for`].
    known(TWI, "Twi Hymnal", &["twi hymnal", "twi hymn book", "twi hymn", "in twi"]),
    known(
        "pcg",
        "Presbyterian Hymnal",
        &[
            "pcg", "presbyterian hymnal", "presbyterian hymn book", "presbyterian hymn",
            "presby hymn", "presby hymnal",
        ],
    ),
    known("nch", "New Catholic Hymnal", &["new catholic hymnal", "nch"]),
    known("catholic-hymnal", "Catholic Hymnal", &["catholic hymnal"]),
    known(
        "mhb",
        "Methodist Hymn Book",
        &["mhb", "methodist hymn book", "methodist hymnbook", "methodist hymnal", "methodist hymn"],
    ),
    known("sankey", "Sacred Songs and Solos", &["sankey", "sacred songs and solos", "sankey's"]),
    known(
        "ancient-and-modern",
        "Hymns Ancient and Modern",
        &["hymns ancient and modern", "ancient and modern"],
    ),
    known("redemption", "Redemption Hymnal", &["redemption hymnal"]),
    known("golden-bells", "Golden Bells", &["golden bells"]),
    known("mission-praise", "Mission Praise", &["mission praise"]),
    known("baptist-hymnal", "Baptist Hymnal", &["baptist hymnal"]),
    known("church-hymnary", "Church Hymnary", &["church hymnary"]),
];

/// Words that show a bare name is a hymnal: "PCG hymn 46", "Sankey number 12".
const AFTER_BARE: &[&str] = &["hymn", "hymns", "hymnal", "number", "no", "book", "books"];

impl HymnalName {
    /// Whether an installed hymnal is this one, by its slug or by its name.
    pub fn is(&self, slug: &str, name: &str) -> bool {
        let name = plain(name);
        if slug == self.key || name == plain(&self.name) || self.aliases.contains(&name.as_str()) {
            return true;
        }
        // A book read from the words said is the installed one whose name has those words:
        // "Ga" is the operator's "Ga Hymnal".
        self.aliases.is_empty() && {
            let said: Vec<&str> = self.key.split('-').collect();
            let words: Vec<&str> = name.split(' ').map(spelling).collect();
            words.windows(said.len()).any(|run| run == said.as_slice())
        }
    }
}

/// The hymnal `line` names last, if any: one of [`HYMNAL_NAMES`], else a book named by the
/// words before its hymn word ("the Ga hymn book"). Read only when a hymn number was heard,
/// so the cost is a handful of substring searches on one sentence.
pub fn hymnal_named(line: &str) -> Option<HymnalName> {
    known_named(line).cloned().or_else(|| other_hymnal(line))
}

fn known_named(line: &str) -> Option<&'static HymnalName> {
    let line = plain(line);
    let mut best: Option<(usize, usize, &'static HymnalName)> = None;
    let mut church_twi: Option<(usize, &'static HymnalName)> = None;
    for hymnal in HYMNAL_NAMES {
        for alias in hymnal.aliases {
            for (at, _) in line.match_indices(alias) {
                let end = at + alias.len();
                let whole = (at == 0 || line.as_bytes()[at - 1] == b' ')
                    && line.as_bytes().get(end).is_none_or(|&ch| ch == b' ');
                if !whole || !names_a_book(alias, &line[..at], &line[end..]) {
                    continue;
                }
                // The last name said wins, and the longest one at that place ("pcg twi" over "pcg").
                if best.is_none_or(|(e, len, _)| (end, alias.len()) > (e, len)) {
                    best = Some((end, alias.len(), hymnal));
                }
                if hymnal.key != TWI && hymnal.key.ends_with("-twi") {
                    church_twi = Some((end, hymnal));
                }
            }
        }
    }
    let (end, len, hymnal) = best?;
    // "SDA Twi hymnal" is the SDA one, though "twi hymnal" ends later.
    match church_twi {
        Some((church_end, church)) if hymnal.key == TWI && church_end > end - len => Some(church),
        _ => Some(hymnal),
    }
}

/// Whether `before` ends on a number, as "hymn 120" does before "in Twi".
fn after_a_number(before: &str) -> bool {
    before.split_whitespace().next_back().is_some_and(|word| {
        word.starts_with(|ch: char| ch.is_ascii_digit())
            || crate::direct::parser::parse_spoken_number(word).is_some()
    })
}

/// Whether `alias` names a book where it was said, with `before` and `rest` the words
/// around it. "In Twi" names one only after a number ("hymn 120 in Twi"), and a church's
/// Twi book may end the line ("hymn 33 from the SDA Twi").
fn names_a_book(alias: &str, before: &str, rest: &str) -> bool {
    if alias == "in twi" {
        return after_a_number(before);
    }
    let hymn_word = ["hymn", "book", "songs", "praise", "bells", "modern"]
        .iter()
        .any(|word| alias.contains(word));
    let next = rest.split_whitespace().next().unwrap_or("");
    hymn_word
        || AFTER_BARE.contains(&next)
        || next.starts_with(|ch: char| ch.is_ascii_digit())
        || next.is_empty() && alias.ends_with(" twi")
}

/// Language and church words that name a hymn book before any hymn word, even a bare
/// "hymn": "Dagbani hymn 7", "the Fante hymn book". Ghana has many, so a capital word before
/// "hymn book" or "hymnal" names one too ([`other_hymnal`]).
const BOOK_NAMES: &[&str] = &[
    "ga", "gaa", "fante", "fanti", "twi", "akan", "asante", "ashanti", "akuapem", "akwapim",
    "ewe", "dangme", "adangme", "krobo", "nzema", "nzima", "dagbani", "dagbane", "dagaare",
    "dagare", "gonja", "hausa", "kasem", "frafra", "sisaala", "kusaal", "guan", "larteh",
    "sefwi", "wassa", "ahanta", "bono", "yoruba", "igbo", "swahili", "french", "methodist",
    "presbyterian", "presby", "anglican", "lutheran", "baptist", "pentecost", "pentecostal",
    "catholic", "apostolic", "evangelical", "assemblies", "wesleyan", "moravian", "mennonite",
    "nazarene", "zion", "mhb", "pcg", "cop",
];

/// Capital words before a hymn word that say which copy or which part of the service, not
/// which book: "Our Christmas hymnal", "Red hymnal 45" at the start of a sentence.
const NOT_BOOK_NAMES: &[&str] = &[
    "the", "our", "your", "my", "his", "her", "their", "this", "that", "these", "those", "a",
    "an", "from", "in", "to", "open", "take", "turn", "church", "new", "old", "red", "blue",
    "green", "black", "white", "brown", "yellow", "small", "big", "little", "large", "english",
    "opening", "closing", "next", "last", "first", "final", "favourite", "favorite", "same",
    "daily", "morning", "evening", "special", "sda", "adventist", "christmas", "easter",
    "sabbath", "sunday", "advent", "communion", "number", "page", "let's", "let", "us", "we",
    "please", "sing", "and", "or", "i", "you", "everyone", "everybody", "congregation", "choir",
    "brothers", "sisters", "amen", "okay", "now", "today", "hymn", "hymns", "hymnal", "with",
    "of", "one", "another", "other", "same", "common", "whole", "praise", "worship", "god",
    "lord", "jesus", "christ", "holy", "great", "beautiful", "popular",
];

/// One spelling for a book word said two ways, so "Fanti" and "Fante" are one book.
fn spelling(word: &str) -> &str {
    match word {
        "fanti" => "fante",
        "nzima" => "nzema",
        "dagbane" => "dagbani",
        "dagare" => "dagaare",
        "ashanti" => "asante",
        "akwapim" => "akuapem",
        "adangme" => "dangme",
        "gaa" => "ga",
        other => other,
    }
}

/// A hymn book Hark has no entry for, named by the words right before its hymn word: "the Ga
/// hymn book", "Church of Pentecost hymnal", "Dagbani hymn 7". A bare "hymn" needs a language
/// or church word ("the Christmas hymn" is no book), where "hymn book" and "hymnal" take any
/// capital word that isn't a copy or a time ("your red hymnal"). A person's book ("Kofi's
/// hymnal") is not one. The last book named wins.
fn other_hymnal(line: &str) -> Option<HymnalName> {
    let mut found = None;
    for part in line.split(['.', ',', ';', ':', '!', '?']) {
        let words: Vec<&str> = part
            .split_whitespace()
            .map(|word| word.trim_matches(|ch: char| !(ch.is_alphanumeric() || ch == '\'')))
            .filter(|word| !word.is_empty())
            .collect();
        let lower: Vec<String> = words.iter().map(|word| word.to_lowercase()).collect();
        for at in 0..words.len() {
            let book = match lower[at].as_str() {
                "hymnal" | "hymnals" | "hymnbook" | "hymnbooks" | "songbook" => "hymnal",
                "hymn" if lower.get(at + 1).is_some_and(|w| w == "book" || w == "books") => {
                    "hymn book"
                }
                "hymn" | "hymns" => "",
                _ => continue,
            };
            let named = |i: usize| {
                let word = lower[i].as_str();
                let listed = BOOK_NAMES.contains(&word);
                let capital = words[i].starts_with(char::is_uppercase)
                    && !NOT_BOOK_NAMES.contains(&word)
                    && !word.ends_with("'s")
                    && !word.starts_with(|ch: char| ch.is_ascii_digit());
                (listed, listed || !book.is_empty() && capital)
            };
            let mut start = at;
            let mut listed = false;
            while start > 0 {
                let (on_list, name) = named(start - 1);
                if name {
                    listed |= on_list;
                    start -= 1;
                } else if start >= 2 && lower[start - 1] == "of" && start < at {
                    // "Church of Pentecost": "of" between two words of one name.
                    let (on_list, name) = named(start - 2);
                    if !(name || lower[start - 2] == "church") {
                        break;
                    }
                    listed |= on_list;
                    start -= 2;
                } else {
                    break;
                }
            }
            if start == at || !listed && book.is_empty() {
                continue;
            }
            let said = &lower[start..at];
            let key: Vec<&str> = said.iter().map(|word| spelling(word)).collect();
            let shown: Vec<String> = words[start..at]
                .iter()
                .map(|word| match word.chars().next() {
                    Some(first) if *word != "of" => first.to_uppercase().chain(word.chars().skip(1)).collect(),
                    _ => (*word).to_owned(),
                })
                .collect();
            let kind = if book.is_empty() { "hymn book" } else { book };
            found = Some(HymnalName {
                key: Cow::Owned(key.join("-")),
                name: Cow::Owned(format!("{} {kind}", shown.join(" "))),
                aliases: &[],
            });
        }
    }
    found
}

/// Where a number said with a named hymnal is read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NamedBook {
    /// An installed hymnal, by slug.
    Installed(String),
    /// A hymnal Hark doesn't have.
    Missing(HymnalName),
}

/// The Twi hymnal of each family that has one: family, then the Twi hymnal's key.
const FAMILY_TWI: &[(&str, &str)] = &[("sda", "sda-twi"), ("pcg", "pcg-twi")];

/// The hymnal the supplement codes ("N31") belong to: the SDA Hymnal (Twi).
pub fn code_hymnal() -> &'static HymnalName {
    HYMNAL_NAMES.iter().find(|hymnal| hymnal.key == "sda-twi").expect("the SDA Twi hymnal is named")
}

/// The hymnal a number said with `named` is read in. A Twi hymnal named without its church
/// is the Twi one of the number hymnal's family, else the only Twi one installed, else the
/// family's Twi hymnal reported missing. Any other name is the installed hymnal it names.
pub fn book_for(named: &HymnalName, number_hymnal: &str, installed: &[HymnalInfo]) -> NamedBook {
    let named = if named.key == TWI {
        if let Some(own) = family_twi(number_hymnal, installed) {
            return NamedBook::Installed(own.slug.clone());
        }
        let books: Vec<_> = installed
            .iter()
            .filter(|h| {
                is_twi(h)
                    && !installed
                        .iter()
                        .any(|o| o.slug != h.slug && is_twi(o) && same_pack(&h.slug, &o.slug))
            })
            .collect();
        if let [only] = books.as_slice() {
            return NamedBook::Installed(only.slug.clone());
        }
        let family = family_of(number_hymnal, installed);
        let twi = FAMILY_TWI.iter().find(|(key, _)| *key == family).map_or("pcg-twi", |(_, twi)| twi);
        HYMNAL_NAMES.iter().find(|hymnal| hymnal.key == twi).unwrap_or(named)
    } else {
        named
    };
    installed
        .iter()
        .find(|h| h.slug == named.key)
        .or_else(|| installed.iter().find(|h| named.is(&h.slug, &h.name)))
        .map_or_else(|| NamedBook::Missing(named.clone()), |h| NamedBook::Installed(h.slug.clone()))
}

/// The installed Twi hymnal in the same family as `number_hymnal`: `sda-twi` for `sda`.
pub fn family_twi<'a>(number_hymnal: &str, installed: &'a [HymnalInfo]) -> Option<&'a HymnalInfo> {
    let own = installed.iter().find(|h| h.slug == number_hymnal)?;
    if is_twi(own) {
        return Some(own);
    }
    let family = own.family.as_deref()?;
    installed.iter().find(|h| is_twi(h) && h.family.as_deref() == Some(family))
}

/// Whether `slug` is `book` or came in the same pack after it, as `sda-twi-nkekaho` comes with
/// `sda-twi`. A pack's hymnals are named by the pack's id, alone or followed by a dash.
pub fn same_pack(slug: &str, book: &str) -> bool {
    slug.strip_prefix(book)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
}

fn family_of<'a>(slug: &'a str, installed: &'a [HymnalInfo]) -> &'a str {
    installed
        .iter()
        .find(|h| h.slug == slug)
        .and_then(|h| h.family.as_deref())
        .unwrap_or(slug)
}

fn is_twi(hymnal: &HymnalInfo) -> bool {
    matches!(hymnal.language.as_str(), "tw" | "twi" | "ak") || hymnal.slug.ends_with("-twi")
}

/// Lowercase words split by single spaces, with marks dropped: "Hymns, Ancient & Modern!"
/// reads "hymns ancient and modern".
fn plain(text: &str) -> String {
    let text = text.replace('&', " and ").replace(['\u{2019}', '\''], "'");
    text.split(|ch: char| !(ch.is_alphanumeric() || ch == '\''))
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The key of the hymnal `line` names, or "" for none.
    fn key(line: &str) -> String {
        hymnal_named(line).map_or_default(|hymnal| hymnal.key.into_owned())
    }

    fn shown(line: &str) -> String {
        hymnal_named(line).map_or_default(|hymnal| hymnal.name.into_owned())
    }

    #[test]
    fn reads_the_hymnal_a_number_is_said_with() {
        assert_eq!(key("Let's sing MHB 432"), "mhb");
        assert_eq!(key("PCG hymn 46"), "pcg");
        assert_eq!(key("PCG Twi hymn 46"), "pcg-twi");
        assert_eq!(key("Methodist hymn book, number 1."), "mhb");
        assert_eq!(key("Ancient & Modern 165"), "ancient-and-modern");
        assert_eq!(key("Let us sing Sankey 300."), "sankey");
        assert_eq!(key("Turn to the SDA Hymnal, 100"), "sda");
        assert_eq!(key("Golden Bells number 12"), "golden-bells");
        assert_eq!(key("Presbyterian Twi hymn 41"), "pcg-twi");
        assert_eq!(key("SDA Twi hymn 15"), "sda-twi");
        assert_eq!(key("Let's sing hymn 33 from the SDA Twi."), "sda-twi");
        assert_eq!(key("Twi hymn 41"), "twi");
        assert_eq!(key("Number 41 from the Twi hymnal."), "twi");
        assert_eq!(key("Let us sing hymn 120 in Twi."), "twi");
        assert_eq!(key("Hymn nine in Twi, please"), "twi");
        assert_eq!(key("Popular Hymns, number 12"), "popular");
        assert_eq!(key("Catholic Hymnal, number 30"), "catholic-hymnal");
        assert_eq!(key("New Catholic Hymnal, number 14"), "nch");
        assert_eq!(key("NCH 14"), "nch");
        assert_eq!(key("Redemption Hymnal 200"), "redemption");
        assert_eq!(key("Mission Praise number 50"), "mission-praise");
        assert_eq!(key("the Baptist hymnal, 212"), "baptist-hymnal");
        assert_eq!(key("Church Hymnary number 77"), "church-hymnary");
        assert_eq!(key("Adventist hymnal number 4"), "sda");
    }

    fn hymnal(slug: &str, language: &str, family: Option<&str>) -> HymnalInfo {
        HymnalInfo {
            slug: slug.into(),
            name: slug.into(),
            language: language.into(),
            family: family.map(Into::into),
            builtin: slug == "sda",
            sort_order: 0,
            song_count: 1,
        }
    }

    #[test]
    fn twi_said_alone_is_read_in_the_twi_hymnal_the_church_has() {
        // The slug a number is read in, or the name of the hymnal reported missing.
        let shown = |book: NamedBook| match book {
            NamedBook::Installed(slug) => slug,
            NamedBook::Missing(hymnal) => format!("missing {}", hymnal.name),
        };
        let twi = hymnal_named("Twi hymn 41").unwrap();
        let book = |number_hymnal: &str, installed: &[HymnalInfo]| shown(book_for(&twi, number_hymnal, installed));
        let sda = hymnal("sda", "en", Some("sda"));
        let sda_twi = hymnal("sda-twi", "tw", Some("sda"));
        let pcg = hymnal("pcg", "en", Some("pcg"));
        let pcg_twi = hymnal("pcg-twi", "tw", Some("pcg"));
        let both = [sda.clone(), sda_twi.clone(), pcg.clone(), pcg_twi.clone()];
        // The Twi book of the number hymnal's family first, whichever the number hymnal is.
        assert_eq!(book("sda", &both), "sda-twi");
        assert_eq!(book("sda-twi", &both), "sda-twi");
        assert_eq!(book("pcg", &both), "pcg-twi");
        // Else the only Twi book there is.
        assert_eq!(book("sda", &[sda.clone(), pcg_twi.clone()]), "pcg-twi");
        for language in ["tw", "twi", "ak"] {
            assert_eq!(book("sda", &[sda.clone(), hymnal("user-5", language, None)]), "user-5", "{language}");
        }
        // Else the family's Twi book is missing.
        assert_eq!(book("sda", std::slice::from_ref(&sda)), "missing SDA Hymnal (Twi)");
        // A family with no Twi book reads it as before.
        let popular = hymnal("popular", "en", None);
        assert_eq!(book("popular", &[sda.clone(), popular.clone()]), "missing Presbyterian Hymnal (Twi)");
        assert_eq!(book("popular", &[popular.clone(), sda_twi.clone(), pcg_twi.clone()]), "pcg-twi");
        // The Nkekaho comes in the SDA Twi pack, so it is part of that book, not a second one.
        let nkekaho = hymnal("sda-twi-nkekaho", "tw", None);
        assert_eq!(book("popular", &[popular, sda_twi.clone(), nkekaho]), "sda-twi");
        // Naming the church keeps to its book.
        let pcg_named = hymnal_named("PCG Twi hymn 41").unwrap();
        assert_eq!(shown(book_for(&pcg_named, "sda", &both)), "pcg-twi");
        assert_eq!(shown(book_for(&pcg_named, "sda", &[sda.clone(), sda_twi])), "missing Presbyterian Hymnal (Twi)");
        let sda_named = hymnal_named("SDA Twi hymn 41").unwrap();
        assert_eq!(shown(book_for(&sda_named, "pcg", &both)), "sda-twi");
        assert_eq!(shown(book_for(&sda_named, "sda", &[sda])), "missing SDA Hymnal (Twi)");
    }

    #[test]
    fn names_nothing_without_a_book_in_view() {
        assert_eq!(key("Hymn 46"), "");
        assert_eq!(key("The PCG youth will sing hymn 46"), "");
        assert_eq!(key("Our Methodist friends are here, hymn 20"), "");
        assert_eq!(key("a popular hymn, number 5"), "");
    }

    #[test]
    fn matches_an_installed_hymnal_by_slug_or_name() {
        let pcg = HYMNAL_NAMES.iter().find(|hymnal| hymnal.key == "pcg").unwrap();
        assert!(pcg.is("pcg", "anything"));
        assert!(pcg.is("user-1234", "Presbyterian Hymnal"));
        assert!(!pcg.is("pcg-twi", "Presbyterian Hymnal (Twi)"));
        let mhb = HYMNAL_NAMES.iter().find(|hymnal| hymnal.key == "mhb").unwrap();
        assert!(mhb.is("user-77", "Methodist Hymn Book"));
        assert!(!mhb.is("sda", "SDA Hymnal"));
    }

    #[test]
    fn reads_a_book_it_has_no_entry_for_from_the_words_said() {
        assert_eq!(key("Turn to the Ga hymn book, number 40."), "ga");
        assert_eq!(key("In the Fanti hymnal, hymn 12."), "fante");
        assert_eq!(key("From the Ewe hymn book, number 40."), "ewe");
        assert_eq!(key("Church of Pentecost hymn book, number 23."), "church-of-pentecost");
        assert_eq!(key("Dagbani hymn 7."), "dagbani");
        assert_eq!(key("Let's take the Nzema hymns, 15."), "nzema");
        assert_eq!(key("Anglican hymnal number 210."), "anglican");
        assert_eq!(key("Open the Kasena Hymnal to 33."), "kasena");
        assert_eq!(shown("the dangme hymn book, number 4"), "Dangme hymn book");
        assert_eq!(shown("Church of Pentecost hymnal 9"), "Church of Pentecost hymnal");
    }

    #[test]
    fn a_book_word_spelled_two_ways_names_one_book() {
        for (one, other) in [
            ("Fante", "Fanti"),
            ("Nzema", "Nzima"),
            ("Dagbani", "Dagbane"),
            ("Dagaare", "Dagare"),
            ("Asante", "Ashanti"),
            ("Akuapem", "Akwapim"),
            ("Dangme", "Adangme"),
            ("Ga", "Gaa"),
        ] {
            assert_eq!(key(&format!("{one} hymn 7.")), one.to_lowercase());
            assert_eq!(key(&format!("{other} hymn 7.")), one.to_lowercase(), "{other}");
        }
    }

    #[test]
    fn a_copy_a_time_or_a_person_is_no_book() {
        assert_eq!(key("Christmas hymn 122."), "");
        assert_eq!(key("Turn to number 530 in your hymnals."), "");
        assert_eq!(key("Our Red hymnal, 45."), "");
        assert_eq!(key("Kofi's hymnal, page 30."), "");
        assert_eq!(key("The closing Hymn is 12."), "");
        assert_eq!(key("Open Hymnal 45."), "");
        assert_eq!(key("We need 40 Twi people here."), "");
        assert_eq!(key("He preaches in Twi for 20 minutes, hymn 5."), "");
        assert_eq!(key("The SDA Twi church sings hymn 5."), "");
        assert_eq!(key("The Fante service starts at 10."), "");
    }

    #[test]
    fn a_book_said_aloud_matches_the_installed_one_with_its_words() {
        let ga = hymnal_named("the Ga hymn book, 40").unwrap();
        assert!(ga.is("user-9", "Ga Hymnal"));
        assert!(ga.is("ga", "Anything"));
        assert!(!ga.is("sda", "SDA Hymnal"));
        assert!(!ga.is("user-3", "Gather Songs"));
        let fante = hymnal_named("Fanti hymn 12").unwrap();
        assert!(fante.is("user-4", "Methodist Fante Hymnal"));
    }
}
