//! Finishing touches once every slide and file is read: file names in place of their
//! placeholders, the lines of the report, and only the values the readers need.

use std::collections::{BTreeSet, HashMap};

use serde_json::{json, Value};

use crate::ctx::{IdGen, Issue, Obj};
use crate::fonts;
use crate::media::{Stored, PLACEHOLDER};
use crate::slide::SlideOut;

pub(crate) struct Finisher<'a> {
    pub id_prefix: &'a str,
    pub stored: &'a Stored,
    /// The generic family of each font in the embedded font list, by name.
    pub generics: HashMap<String, &'static str>,
    /// Section names by the slide's id in the file.
    pub sections: HashMap<u32, String>,
    /// Fonts the file doesn't carry and no slide has reported yet.
    pub missing_fonts: Vec<String>,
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
                });
            }
            !used
        });
        if let Some(name) = self.sections.get(&id) {
            slide.insert("section".into(), Value::from(name.clone()));
        }
        let mut slide = Value::Object(slide);
        let mut lost = Vec::new();
        resolve(&mut slide, self.stored, &mut lost);
        fonts::add_generics(&mut slide, &self.generics);
        issues.extend(lost.into_iter().map(|id| Issue {
            code: "image-missing".into(),
            element: Some(id),
            detail: "A picture couldn't be read from the deck, so it was left out.".into(),
        }));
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
            }],
            fonts: BTreeSet::new(),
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

/// Puts the name of each stored file where `v` has its placeholder. An item of a list
/// that is nothing without its file goes when that file couldn't be read, and its id
/// joins `lost`. Anything else loses just the picture.
fn resolve(v: &mut Value, stored: &Stored, lost: &mut Vec<String>) {
    match v {
        Value::Array(items) => {
            items.retain(|item| {
                let gone = needs_a_lost_file(item, stored);
                if gone {
                    lost.extend(item["id"].as_str().map(str::to_string));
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
                match c {
                    Value::String(s) if s.starts_with(PLACEHOLDER) => {
                        *c = match stored.get(s.as_str()) {
                            Some(Ok(file)) => Value::from(file.rel.clone()),
                            _ => Value::Null,
                        };
                    }
                    _ => resolve(c, stored, lost),
                }
            }
            drop_lost_fills(o);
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
fn drop_lost_fills(o: &mut Obj) {
    let lost = |o: &Obj, key: &str| {
        o.get(key)
            .is_some_and(|v| v.get("src").is_some_and(Value::is_null))
    };
    if lost(o, "imageFill") {
        o.remove("imageFill");
    }
    if o.get("type").and_then(Value::as_str) == Some("image") && lost(o, "image") {
        o.insert("type".into(), Value::from("none"));
        o.remove("image");
    }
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
