//! Hymnals as people name them aloud, so "MHB 432" is read in the Methodist Hymn Book and
//! never in whatever hymnal numbers go to by default.

/// A hymnal people call by name before a number.
#[derive(Debug, PartialEq, Eq)]
pub struct HymnalName {
    /// The slug the hymnal has when Hark ships it as a pack, or a stand-in for one it doesn't.
    pub key: &'static str,
    /// The name to show the operator.
    pub name: &'static str,
    /// Lowercase ways it is said. Those without a hymn word in them only name the hymnal
    /// when a number or a hymn word comes next, so "the PCG youth" names nothing.
    aliases: &'static [&'static str],
}

/// The hymnals people name in a service. The first six are the ones Hark can install, the
/// rest are well-known books it doesn't have, so a number said with them is never read in
/// another book.
pub static HYMNAL_NAMES: &[HymnalName] = &[
    HymnalName {
        key: "sda",
        name: "SDA Hymnal",
        aliases: &["sda hymnal", "sda hymn book", "sda hymn", "sda", "adventist hymnal"],
    },
    HymnalName { key: "popular", name: "Popular Hymns", aliases: &["popular hymns", "popular hymnal"] },
    HymnalName {
        key: "pcg-twi",
        name: "Presbyterian Hymnal (Twi)",
        aliases: &["pcg twi", "presbyterian twi", "twi hymnal", "twi hymn book", "twi hymn"],
    },
    HymnalName {
        key: "pcg",
        name: "Presbyterian Hymnal",
        aliases: &[
            "pcg", "presbyterian hymnal", "presbyterian hymn book", "presbyterian hymn",
            "presby hymn", "presby hymnal",
        ],
    },
    HymnalName { key: "nch", name: "New Catholic Hymnal", aliases: &["new catholic hymnal", "nch"] },
    HymnalName { key: "catholic-hymnal", name: "Catholic Hymnal", aliases: &["catholic hymnal"] },
    HymnalName {
        key: "mhb",
        name: "Methodist Hymn Book",
        aliases: &[
            "mhb", "methodist hymn book", "methodist hymnbook", "methodist hymnal", "methodist hymn",
        ],
    },
    HymnalName {
        key: "sankey",
        name: "Sacred Songs and Solos",
        aliases: &["sankey", "sacred songs and solos", "sankey's"],
    },
    HymnalName {
        key: "ancient-and-modern",
        name: "Hymns Ancient and Modern",
        aliases: &["hymns ancient and modern", "ancient and modern"],
    },
    HymnalName { key: "redemption", name: "Redemption Hymnal", aliases: &["redemption hymnal"] },
    HymnalName { key: "golden-bells", name: "Golden Bells", aliases: &["golden bells"] },
    HymnalName { key: "mission-praise", name: "Mission Praise", aliases: &["mission praise"] },
    HymnalName { key: "baptist-hymnal", name: "Baptist Hymnal", aliases: &["baptist hymnal"] },
    HymnalName { key: "church-hymnary", name: "Church Hymnary", aliases: &["church hymnary"] },
];

/// Words that show a bare name is a hymnal: "PCG hymn 46", "Sankey number 12".
const AFTER_BARE: &[&str] = &["hymn", "hymns", "hymnal", "number", "no", "book", "books"];

impl HymnalName {
    /// Whether an installed hymnal is this one, by its slug or by its name.
    pub fn is(&self, slug: &str, name: &str) -> bool {
        let name = plain(name);
        slug == self.key || name == plain(self.name) || self.aliases.contains(&name.as_str())
    }
}

/// The hymnal `line` names last, if any. Read only when a hymn number was heard, so the
/// cost is a handful of substring searches on one sentence.
pub fn hymnal_named(line: &str) -> Option<&'static HymnalName> {
    let line = plain(line);
    let mut best: Option<(usize, usize, &'static HymnalName)> = None;
    for hymnal in HYMNAL_NAMES {
        for alias in hymnal.aliases {
            for (at, _) in line.match_indices(alias) {
                let end = at + alias.len();
                let whole = (at == 0 || line.as_bytes()[at - 1] == b' ')
                    && line.as_bytes().get(end).is_none_or(|&ch| ch == b' ');
                if !whole || !names_a_book(alias, &line[end..]) {
                    continue;
                }
                // The last name said wins, and the longest one at that place ("pcg twi" over "pcg").
                if best.is_none_or(|(e, len, _)| (end, alias.len()) > (e, len)) {
                    best = Some((end, alias.len(), hymnal));
                }
            }
        }
    }
    best.map(|(.., hymnal)| hymnal)
}

/// Whether `alias` names a book where it was said, with `rest` the words after it.
fn names_a_book(alias: &str, rest: &str) -> bool {
    let hymn_word = ["hymn", "book", "songs", "praise", "bells", "modern"]
        .iter()
        .any(|word| alias.contains(word));
    let next = rest.split_whitespace().next().unwrap_or("");
    hymn_word || AFTER_BARE.contains(&next) || next.starts_with(|ch: char| ch.is_ascii_digit())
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

    fn key(line: &str) -> Option<&'static str> {
        hymnal_named(line).map(|hymnal| hymnal.key)
    }

    #[test]
    fn reads_the_hymnal_a_number_is_said_with() {
        assert_eq!(key("Let's sing MHB 432"), Some("mhb"));
        assert_eq!(key("PCG hymn 46"), Some("pcg"));
        assert_eq!(key("PCG Twi hymn 46"), Some("pcg-twi"));
        assert_eq!(key("Methodist hymn book, number 1."), Some("mhb"));
        assert_eq!(key("Ancient & Modern 165"), Some("ancient-and-modern"));
        assert_eq!(key("Let us sing Sankey 300."), Some("sankey"));
        assert_eq!(key("Turn to the SDA Hymnal, 100"), Some("sda"));
        assert_eq!(key("Golden Bells number 12"), Some("golden-bells"));
    }

    #[test]
    fn names_nothing_without_a_book_in_view() {
        assert_eq!(key("Hymn 46"), None);
        assert_eq!(key("The PCG youth will sing hymn 46"), None);
        assert_eq!(key("Our Methodist friends are here, hymn 20"), None);
        assert_eq!(key("a popular hymn, number 5"), None);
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
}
