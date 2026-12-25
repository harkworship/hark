//! What moves or plays on a slide: entrance animations, and sound and video that start
//! by themselves or repeat.

use std::collections::HashSet;

use serde_json::Value;

use crate::anim::{by_shape, timing, Timing};
use crate::ctx::{Obj, Walker};
use crate::xml::XmlNode;

fn text_of<'o>(el: &'o Obj, key: &str) -> Option<&'o str> {
    el.get(key).and_then(Value::as_str)
}

impl Walker<'_> {
    /// Marks the elements the slide's timing is about, and reports what Hark won't play.
    pub(super) fn apply_timing(&mut self, slide: &XmlNode, elements: &mut [Obj]) {
        let timing = timing(slide);
        self.animate(&timing, elements);
        self.play_media(&timing, elements);
        if self.sound_waits(&timing, elements) {
            self.issue(
                "sound-on-click",
                None,
                "A sound on this slide starts on a click in PowerPoint. Hark doesn't play it.",
            );
        }
        let mut dropped = timing.dropped;
        dropped.sort_unstable();
        dropped.dedup();
        for kind in dropped {
            self.issue(
                "animation-dropped",
                None,
                &format!("The {kind} animations on this slide aren't played."),
            );
        }
    }

    /// The ids of the elements that shapes in the file became.
    fn elements_of<'w>(&'w self, spids: impl IntoIterator<Item = &'w str>) -> HashSet<&'w str> {
        spids
            .into_iter()
            .filter_map(|s| self.spids.get(s))
            .flatten()
            .map(String::as_str)
            .collect()
    }

    fn animate(&self, timing: &Timing, elements: &mut [Obj]) {
        for (spid, build) in by_shape(timing) {
            let ids = self.elements_of([spid]);
            for el in &mut *elements {
                if text_of(el, "id").is_some_and(|id| ids.contains(id)) {
                    el.insert("animation".into(), build.anim.clone());
                }
            }
        }
    }

    /// Sound only starts by itself when the file says so. Video keeps its own controls.
    fn play_media(&self, timing: &Timing, elements: &mut [Obj]) {
        let starts = self.elements_of(timing.autoplay.iter().map(String::as_str));
        let repeats = self.elements_of(timing.looped.iter().map(String::as_str));
        for el in elements {
            let (Some(id), Some(kind)) = (text_of(el, "id"), text_of(el, "type")) else {
                continue;
            };
            let autoplay = kind == "audio" && starts.contains(id);
            let repeat = matches!(kind, "audio" | "video") && repeats.contains(id);
            if autoplay {
                el.insert("autoplay".into(), Value::from(true));
            }
            if repeat {
                el.insert("loop".into(), Value::from(true));
            }
        }
    }

    /// Whether a sound on the slide only starts on a click.
    fn sound_waits(&self, timing: &Timing, elements: &[Obj]) -> bool {
        let clicked = timing
            .on_click
            .iter()
            .filter(|s| !timing.autoplay.contains(s));
        let ids = self.elements_of(clicked.map(String::as_str));
        elements.iter().any(|el| {
            text_of(el, "type") == Some("audio")
                && text_of(el, "id").is_some_and(|id| ids.contains(id))
        })
    }
}
