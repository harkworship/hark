//! Finishing touches once every slide and file is read: file names in place of their
//! placeholders, the lines of the report, and only the values the readers need.

use std::collections::{BTreeSet, HashMap, HashSet};

use serde_json::{json, Value};

use crate::ctx::{IdGen, Issue, Obj};
use crate::fonts;
use crate::media::Stored;
use crate::slide::{SlideOut, LOST_BACKGROUND};

pub(crate) struct Finisher<'a> {
    pub id_prefix: &'a str,
    pub stored: &'a Stored,
    /// The generic family of each font in the embedded font list, by name.
    pub generics: HashMap<String, &'static str>,
    /// Section names by the slide's id in the file.
    pub sections: HashMap<u32, String>,
    /// Fonts the file doesn't carry and no slide has reported yet.
    pub missing_fonts: Vec<String>,
    /// What layouts and masters have had reported. Every slide shows the same one, so
    /// it's reported once, on the first.
    pub told: HashSet<String>,
}

impl Finisher<'_> {
    /// One slide as it goes in the deck, and its issues for the report.
    pub(crate) fn slide(
        &mut self,
        index: usize,
        id: u32,
        result: Result<SlideOut, String>,
    ) -> (Value, Vec<Value>) {
        let out = result.unwrap_or_else(|e| self.blank(index, &e));
        let (mut slide, mut issues) = (out.slide, out.issues);
        // Each missing font is reported once, on the first slide that uses it.
        self.missing_fonts.retain(|family| {
            let used = out.fonts.iter().any(|f| f.family == *family);
            if used {
                issues.push(Issue {
                    code: "font-missing".into(),
                    element: None,
                    detail: format!("{family} isn't embedded in the file."),
                    shared: None,
                });
            }
            !used
        });
        if let Some(name) = self.sections.get(&id) {
            slide.insert("section".into(), Value::from(name.clone()));
        }
        // The background has no element to name, so it is looked at apart.
        let mut partial = Vec::new();
        for part in ["background", "elements"] {
            if let Some(v) = slide.get(part) {
                partly_drawn(v, None, self.stored, &mut partial);
            }
        }
        // One element can use the same drawing several times.
        partial.dedup();
        issues.extend(partial.into_iter().map(|element| Issue {
            code: "picture-partial".into(),
            detail: "Hark couldn't draw every part of a picture, so it may look different."
                .into(),
            shared: match &element {
                Some(id) => out.shared.get(id).cloned(),
                None => out.background_from.clone(),
            },
            element,
        }));
        let mut slide = Value::Object(slide);
        let mut lost = Vec::new();
        resolve(&mut slide, self.stored, &mut lost);
        fonts::add_generics(&mut slide, &self.generics);
        issues.extend(lost.into_iter().map(|Lost { element, what }| {
            let (detail, shared) = match &element {
                Some(id) => (
                    format!("A {what} couldn't be read from the deck, so it was left out."),
                    out.shared.get(id),
                ),
                None => (LOST_BACKGROUND.to_string(), out.background_from.as_ref()),
            };
            Issue {
                code: "image-missing".into(),
                detail,
                shared: shared.cloned(),
                element,
            }
        }));
        issues.retain(|i| {
            i.shared
                .as_ref()
                .is_none_or(|from| self.told.insert(from.clone()))
        });
        (slide, issues.iter().map(issue_json).collect())
    }

    /// What stands in for a slide that couldn't be read.
    fn blank(&self, index: usize, why: &str) -> SlideOut {
        let mut slide = Obj::new();
        let id = IdGen::new(self.id_prefix, index as u64 + 1).next();
        slide.insert("id".into(), Value::from(id));
        slide.insert(
            "background".into(),
            json!({"type": "solid", "color": "#ffffff"}),
        );
        slide.insert("elements".into(), json!([]));
        SlideOut {
            slide,
            issues: vec![Issue {
                code: "slide-failed".into(),
                element: None,
                detail: format!("{why} It was kept as a blank slide."),
                shared: None,
            }],
            fonts: BTreeSet::new(),
            shared: HashMap::new(),
            background_from: None,
        }
    }
}

fn issue_json(i: &Issue) -> Value {
    let mut v = json!({"code": i.code, "detail": i.detail});
    if let Some(e) = &i.element {
        v["elementId"] = Value::from(e.clone());
    }
    v
}

/// A file that couldn't be read.
struct Lost {
    /// The id of the element it was for. `None` for the background.
    element: Option<String>,
    /// What to call it in the report.
    what: &'static str,
}

impl Lost {
    fn of(id: Option<&Value>, kind: Option<&Value>) -> Lost {
        Lost {
            element: id.and_then(Value::as_str).map(str::to_string),
            what: match kind.and_then(Value::as_str) {
                Some("video") => "video",
                Some("audio") => "sound",
                _ => "picture",
            },
        }
    }
}

/// The id of every element in `v` with a drawing Hark couldn't finish, or `of` for one
/// outside any element.
fn partly_drawn(v: &Value, of: Option<&str>, stored: &Stored, out: &mut Vec<Option<String>>) {
    match v {
        Value::Array(items) => items.iter().for_each(|v| partly_drawn(v, of, stored, out)),
        Value::Object(o) => {
            let of = o.get("id").and_then(Value::as_str).or(of);
            o.values().for_each(|v| partly_drawn(v, of, stored, out));
        }
        Value::String(key) if matches!(stored.get(key), Some(Ok(file)) if file.partial) => {
            out.push(of.map(str::to_string));
        }
        _ => {}
    }
}

/// Puts the name of each stored file where `v` has its placeholder. An item of a list
/// that is nothing without its file goes when that file couldn't be read. Anything else
/// loses just the picture. Either way it joins `lost`.
fn resolve(v: &mut Value, stored: &Stored, lost: &mut Vec<Lost>) {
    match v {
        Value::Array(items) => {
            items.retain(|item| {
                let gone = needs_a_lost_file(item, stored);
                if gone {
                    lost.push(Lost::of(item.get("id"), item.get("type")));
                }
                !gone
            });
            for item in items {
                resolve(item, stored, lost);
            }
        }
        Value::Object(o) => {
            note_natural_size(o, stored);
            for (_, c) in o.iter_mut() {
                // Every file asked for is in `stored`, so any other text is the slide's own words.
                match c.as_str().and_then(|key| stored.get(key)) {
                    Some(Ok(file)) => *c = Value::from(file.rel.clone()),
                    Some(Err(_)) => *c = Value::Null,
                    None => resolve(c, stored, lost),
                }
            }
            if drop_lost_fill(o) {
                lost.push(Lost::of(o.get("id"), None));
            }
        }
        _ => {}
    }
}

fn needs_a_lost_file(item: &Value, stored: &Stored) -> bool {
    item.get("src")
        .or_else(|| item.get("path"))
        .and_then(Value::as_str)
        .is_some_and(|key| matches!(stored.get(key), Some(Err(_))))
}

/// Tells a picture element how big its picture really is.
fn note_natural_size(o: &mut Obj, stored: &Stored) {
    if o.get("type").and_then(Value::as_str) != Some("image") {
        return;
    }
    let file = o
        .get("src")
        .and_then(Value::as_str)
        .and_then(|key| stored.get(key)?.as_ref().ok());
    if let Some((w, h)) = file.and_then(|f| f.natural) {
        o.insert("natural".into(), json!({"w": w, "h": h}));
    }
}

/// A shape or background whose picture was lost keeps everything but the picture.
/// Says whether this one had to.
fn drop_lost_fill(o: &mut Obj) -> bool {
    let lost = |key: &str| {
        o.get(key)
            .is_some_and(|v| v.get("src").is_some_and(Value::is_null))
    };
    let (shape, background) = (
        lost("imageFill"),
        o.get("type").and_then(Value::as_str) == Some("image") && lost("image"),
    );
    if shape {
        o.remove("imageFill");
    }
    if background {
        o.insert("type".into(), Value::from("none"));
        o.remove("image");
    }
    shape || background
}

/// Keeps deck.json sparse: drops null object values (nulls inside arrays mark
/// covered table cells and stay), and defaults the readers assume. Run-level
/// `false` stays, since a run's `underline: false` overrides its box. A box's
/// `letterSpacing: 0` stays too: the frontend scales it as a number.
pub(crate) fn prune(v: &mut Value) {
    match v {
        Value::Object(o) => {
            let body = o.contains_key("paragraphs");
            o.retain(|k, v| match v {
                Value::Null => false,
                Value::Bool(false) => {
                    !(matches!(k.as_str(), "flipX" | "flipY" | "locked" | "hidden")
                        || (body && matches!(k.as_str(), "italic" | "underline" | "strike")))
                }
                _ => true,
            });
            o.values_mut().for_each(prune);
        }
        Value::Array(a) => a.iter_mut().for_each(prune),
        _ => {}
    }
}
