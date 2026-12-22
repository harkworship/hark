//! What a slide has behind its objects.

use serde_json::{json, Value};

use crate::color::{color_child, ColorCx, Rgba};
use crate::ctx::Walker;
use crate::fill::Paint;
use crate::pkg::Rels;
use crate::xml::XmlNode;

fn solid(hex: &str) -> Value {
    json!({"type": "solid", "color": hex})
}

impl Walker<'_> {
    /// The first background set on the slide, its layout or its master. Each comes
    /// with its own relationships, and a theme background style (`p:bgRef` 1001 and
    /// up) finds its picture through the theme's.
    pub(super) fn bg_value(&mut self, roots: &[(&XmlNode, &Rels)], theme_rels: &Rels) -> Value {
        for &(root, rels) in roots {
            let bg = root.path(&["p:cSld", "p:bg"]);
            if let Some(v) = bg.and_then(|bg| self.background(bg, rels, theme_rels)) {
                return v;
            }
        }
        solid("#ffffff")
    }

    /// What one `p:bg` paints. `None` when it says nothing, so the next one is asked.
    fn background(&mut self, bg: &XmlNode, rels: &Rels, theme_rels: &Rels) -> Option<Value> {
        if let Some(pr) = bg.child("p:bgPr") {
            let fill = pr.children.iter().find(|c| {
                matches!(
                    c.name.as_str(),
                    "a:noFill" | "a:solidFill" | "a:gradFill" | "a:blipFill" | "a:pattFill"
                )
            })?;
            return Some(self.painted(fill, None, rels));
        }
        let style = bg.child("p:bgRef")?;
        let idx = style.attr_f("idx").unwrap_or(0.0) as usize;
        let own = color_child(style).and_then(|c| self.color.resolve(c, None));
        let theme = &self.color.theme;
        let fill = match idx {
            1001.. => theme.bg_fills.get(idx - 1001),
            1..=999 => theme.fills.get(idx - 1),
            _ => None,
        };
        match (fill, own) {
            (Some(fill), _) => Some(self.painted(fill, own, theme_rels)),
            // A theme with no background styles: the reference's own colour is the fill.
            (None, Some(c)) if idx > 0 => Some(solid(&c.hex())),
            _ => None,
        }
    }

    /// `fill` as a background. `own` is the colour a theme style takes from its
    /// reference, and `rels` finds the picture of a picture fill.
    fn painted(&mut self, fill: &XmlNode, own: Option<Rgba>, rels: &Rels) -> Value {
        match self.paint_from(fill, own) {
            Paint::Solid(c) => solid(&c.hex()),
            Paint::Grad { grad, first } => {
                json!({"type": "gradient", "color": first.hex(), "gradient": grad})
            }
            Paint::Blip { embed, .. } => {
                let Some(part) = rels.path(&embed) else {
                    return solid("#ffffff");
                };
                let duo = fill
                    .path(&["a:blip", "a:duotone"])
                    .and_then(|d| duotone_colors(self.color, d, own));
                let src = self
                    .deck
                    .media
                    .image_duotone(part, None, duo, 1920.0, 1080.0);
                json!({"type": "image", "color": "#000000", "image": {"src": src, "fit": "stretch"}})
            }
            Paint::None => json!({"type": "none", "color": "#ffffff"}),
        }
    }
}

/// The two colours of an `a:duotone`, dark then light, as RGB.
fn duotone_colors(color: &ColorCx, d: &XmlNode, own: Option<Rgba>) -> Option<[[u8; 3]; 2]> {
    let mut colors = d.children.iter().filter_map(|c| color.resolve(c, own));
    let rgb = |c: Rgba| [c.r, c.g, c.b].map(|v| v.round().clamp(0.0, 255.0) as u8);
    Some([rgb(colors.next()?), rgb(colors.next()?)])
}
