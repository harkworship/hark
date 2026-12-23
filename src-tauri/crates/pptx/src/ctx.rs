//! Shared state while converting: the deck-wide parts, and one slide's walker.

use std::collections::{BTreeSet, HashMap};

use serde_json::{Map, Number, Value};

use crate::color::ColorCx;
use crate::media::MediaTable;
use crate::pkg::{Package, Picture, Rels};
use crate::slide::Part;
use crate::table::TableStyles;
use crate::xml::XmlNode;

pub(crate) type Obj = Map<String, Value>;

/// A font face some words on a slide are set in.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct UsedFont {
    pub family: String,
    pub bold: bool,
    pub italic: bool,
}

pub(crate) struct Issue {
    pub code: String,
    pub element: Option<String>,
    pub detail: String,
    /// Where it comes from, when that is a layout or master other slides show too.
    pub shared: Option<String>,
}

/// Ids made of the deck's own prefix and eight base36 characters. Each unit (a
/// slide, the master) owns a block of numbers, and an affine map mod 36^8
/// scrambles them while staying unique. The prefix differs on every
/// conversion, so two decks never share a slide or element id.
pub(crate) struct IdGen {
    prefix: String,
    base: u64,
    n: u64,
}

const MOD: u128 = 36u128.pow(8);
const MUL: u128 = 2_654_435_761;
const ADD: u128 = 1_013_904_223;

pub(crate) fn base36_id(n: u64) -> String {
    let mut v = (u128::from(n) * MUL + ADD) % MOD;
    let mut out = [b'0'; 8];
    for slot in out.iter_mut().rev() {
        *slot = b"0123456789abcdefghijklmnopqrstuvwxyz"[(v % 36) as usize];
        v /= 36;
    }
    String::from_utf8_lossy(&out).into_owned()
}

impl IdGen {
    pub(crate) fn new(prefix: &str, unit: u64) -> IdGen {
        IdGen {
            prefix: prefix.to_string(),
            base: unit * 100_000,
            n: 0,
        }
    }

    pub(crate) fn next(&mut self) -> String {
        self.n += 1;
        format!("{}{}", self.prefix, base36_id(self.base + self.n))
    }
}

/// What the whole deck shares while slides convert in parallel.
pub(crate) struct DeckCx<'a> {
    pub pkg: &'a Package<'a>,
    pub media: MediaTable,
    /// Design px per EMU.
    pub k: f64,
    /// The slide's size in design px. 1920 by 1080 for 16:9, 1440 by 1080 for 4:3.
    pub w: f64,
    pub h: f64,
    /// The presentation's own text style, and what the presentation links to.
    pub default_text: Option<(&'a XmlNode, &'a Rels)>,
    pub tables: TableStyles,
    pub slide_paths: Vec<String>,
    /// Put in front of every id this conversion makes.
    pub id_prefix: String,
}

/// Where placeholders look for what they leave out. Each part comes with its own
/// relationships, for the pictures it names.
#[derive(Default)]
pub(crate) struct Inherit<'a> {
    pub layout: Option<&'a Part>,
    pub master: Option<&'a Part>,
    pub theme: Option<&'a Part>,
}

pub(crate) struct Walker<'a> {
    pub deck: &'a DeckCx<'a>,
    pub color: &'a ColorCx,
    pub rels: &'a Rels,
    pub inherit: Inherit<'a>,
    pub ids: IdGen,
    pub issues: Vec<Issue>,
    pub fonts: BTreeSet<UsedFont>,
    pub slide_no: usize,
    /// Shape id in the file to the element ids it became, for animations.
    pub spids: HashMap<String, Vec<String>>,
    pub elements: usize,
    /// The ids of the layout's and master's objects, and which one each is.
    pub shared: HashMap<String, String>,
    /// What the `SmartArt` drawing being walked links to. A diagram inside one is refused.
    pub diagram: Option<Rels>,
}

impl<'a> Walker<'a> {
    pub(crate) fn new(
        deck: &'a DeckCx<'a>,
        color: &'a ColorCx,
        rels: &'a Rels,
        unit: u64,
        slide_no: usize,
    ) -> Walker<'a> {
        Walker {
            deck,
            color,
            rels,
            inherit: Inherit::default(),
            ids: IdGen::new(&deck.id_prefix, unit),
            issues: Vec::new(),
            fonts: BTreeSet::new(),
            slide_no,
            spids: HashMap::new(),
            elements: 0,
            shared: HashMap::new(),
            diagram: None,
        }
    }

    /// The relationships of the part being walked: a diagram's drawing has its own.
    pub(crate) fn rels(&self) -> &Rels {
        self.diagram.as_ref().unwrap_or(self.rels)
    }

    /// Where `picture` is in the package. `None` when it isn't there.
    pub(crate) fn held<'p>(&self, picture: &'p Picture) -> Option<&'p str> {
        let path = picture.path.as_deref()?;
        self.deck.pkg.stamp(path).is_some().then_some(path)
    }

    /// Says that `picture` isn't in the deck. One named by the layout, the master or the
    /// theme is the same loss on every slide, so the report keeps it once.
    pub(crate) fn lost_picture(&mut self, picture: &Picture, why: &str) {
        let own = self.rels().part() == picture.part;
        self.issue("image-missing", None, why);
        if let (false, Some(i)) = (own, self.issues.last_mut()) {
            i.shared = Some(format!("{} picture {}", picture.part, picture.id));
        }
    }

    pub(crate) fn issue(&mut self, code: &str, element: Option<&str>, detail: &str) {
        self.issues.push(Issue {
            code: code.to_string(),
            element: element.map(str::to_string),
            detail: detail.to_string(),
            shared: None,
        });
    }

    /// Nothing for this object, and a line in the report so the operator hears of it.
    pub(crate) fn leave_out(&mut self, why: &str) -> Option<Obj> {
        self.issue("object-dropped", None, why);
        None
    }

    pub(crate) fn px(&self, emu: f64) -> f64 {
        emu * self.deck.k
    }

    /// Design px in one typographic point.
    pub(crate) fn pt(&self) -> f64 {
        12700.0 * self.deck.k
    }
}

/// A number rounded to `dp` decimals, as an integer when it is one.
pub(crate) fn num(v: f64, dp: i32) -> Value {
    let f = 10f64.powi(dp);
    let r = (v * f).round() / f;
    if !r.is_finite() {
        return Value::from(0);
    }
    if r.fract() == 0.0 && r.abs() < 1e12 {
        Value::from(r as i64)
    } else {
        Number::from_f64(r).map_or(Value::from(0), Value::Number)
    }
}

pub(crate) fn n1(v: f64) -> Value {
    num(v, 1)
}

pub(crate) fn put(o: &mut Obj, k: &str, v: impl Into<Value>) {
    o.insert(k.to_string(), v.into());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_eight_base36_and_unique() {
        let mut seen = std::collections::HashSet::new();
        for unit in 0..40 {
            let mut g = IdGen::new("", unit);
            for _ in 0..500 {
                let id = g.next();
                assert_eq!(id.len(), 8);
                assert!(id
                    .bytes()
                    .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase()));
                assert!(seen.insert(id));
            }
        }
    }

    #[test]
    fn numbers_round_and_collapse() {
        assert_eq!(n1(12.04), Value::from(12));
        assert_eq!(n1(12.06).to_string(), "12.1");
        assert_eq!(num(0.12345, 3).to_string(), "0.123");
    }
}
