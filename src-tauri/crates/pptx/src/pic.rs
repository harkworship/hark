//! Pictures, video, audio and the objects shown as their preview picture.

use serde_json::{json, Value};

use crate::ctx::{num, put, Obj, Walker};
use crate::shape::Cx;
use crate::xform::{place, read_xfrm, Frame};
use crate::xml::XmlNode;

/// What `a:srcRect` keeps of the picture, when it crops anything, and the part
/// of the frame the picture fills. Both are fractions x, y, w, h. A negative edge
/// reaches past the picture, so that side of the frame stays empty.
pub(crate) fn src_rect(blip_fill: &XmlNode) -> Option<(Option<[f64; 4]>, [f64; 4])> {
    let r = blip_fill.child("a:srcRect")?;
    let f = |n: &str| r.attr_f(n).unwrap_or(0.0) / 100_000.0;
    let (l, t, rr, b) = (f("l"), f("t"), f("r"), f("b"));
    let (cl, ct, cr, cb) = (l.max(0.0), t.max(0.0), rr.max(0.0), b.max(0.0));
    let (sw, sh) = (1.0 - l - rr, 1.0 - t - b);
    let (w, h) = (1.0 - cl - cr, 1.0 - ct - cb);
    if sw <= 0.01 || sh <= 0.01 || w <= 0.01 || h <= 0.01 {
        return None;
    }
    let crop = (cl + ct + cr + cb >= 1e-4).then_some([cl, ct, w, h]);
    let fill = [(cl - l) / sw, (ct - t) / sh, w / sw, h / sh];
    if crop.is_none() && l >= 0.0 && t >= 0.0 && rr >= 0.0 && b >= 0.0 {
        return None;
    }
    Some((crop, fill))
}

/// Shrinks the frame to the part `fill` covers, keeping flips and rotation.
fn fill_frame(frame: &mut Frame, [fx, fy, fw, fh]: [f64; 4]) {
    let fx = if frame.flip_x { 1.0 - fx - fw } else { fx };
    let fy = if frame.flip_y { 1.0 - fy - fh } else { fy };
    // How far the centre moves in the frame's own axes, then turned with it.
    let dx = (fx + fw / 2.0 - 0.5) * frame.w;
    let dy = (fy + fh / 2.0 - 0.5) * frame.h;
    let (sin, cos) = frame.rotation.to_radians().sin_cos();
    let (cx, cy) = (frame.x + frame.w / 2.0, frame.y + frame.h / 2.0);
    let (ncx, ncy) = (cx + dx * cos - dy * sin, cy + dx * sin + dy * cos);
    frame.w *= fw;
    frame.h *= fh;
    frame.x = ncx - frame.w / 2.0;
    frame.y = ncy - frame.h / 2.0;
}

fn media_node<'a>(pic: &'a XmlNode, name: &str) -> Option<&'a XmlNode> {
    pic.path(&["p:nvPicPr", "p:nvPr"])?.descendant(name)
}

fn blip_effects(blip: &XmlNode) -> (Option<f64>, Option<Value>, Option<Value>) {
    let mut alpha = None;
    let mut filter = None;
    let mut adjust = None;
    let (mut bright, mut contrast) = (0.0, 0.0);
    for c in &blip.children {
        match c.name.as_str() {
            "a:alphaModFix" => alpha = c.attr_f("amt").map(|v| v / 100_000.0),
            "a:grayscl" | "a:biLevel" => {
                filter = Some(json!({"type": "mono", "strength": 100}));
            }
            "a:lum" => {
                bright = c.attr_f("bright").unwrap_or(0.0) / 1000.0;
                contrast = c.attr_f("contrast").unwrap_or(0.0) / 1000.0;
            }
            "a:duotone" => filter = Some(json!({"type": "dusk", "strength": 70})),
            "a:extLst" => {
                for ext in &c.children {
                    if let Some(c2) = ext
                        .descendant("a14:imgProps")
                        .and_then(|p| p.descendant("a14:imgEffect"))
                    {
                        if let Some(b) = c2.child("a14:brightnessContrast") {
                            bright = b.attr_f("bright").unwrap_or(0.0) / 1000.0;
                            contrast = b.attr_f("contrast").unwrap_or(0.0) / 1000.0;
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if bright.abs() > 0.5 || contrast.abs() > 0.5 {
        adjust = Some(json!({
            "brightness": num(bright.clamp(-100.0, 100.0), 0),
            "contrast": num(contrast.clamp(-100.0, 100.0), 0),
            "blur": 0, "vignette": 0,
        }));
    }
    (alpha, filter, adjust)
}

impl Walker<'_> {
    pub(crate) fn pic_element(&mut self, pic: &XmlNode, cx: &Cx) -> Option<Obj> {
        let props = pic.child("p:spPr");
        let place_of = |p: &XmlNode| p.child("a:xfrm").and_then(read_xfrm);
        let Some((sppr, xf)) = props.and_then(|p| Some((p, place_of(p)?))) else {
            return self.leave_out("A picture with no place on the slide was left out.");
        };
        let frame = place(&cx.m, &xf, self.deck.k);

        if let Some(n) = media_node(pic, "a:videoFile") {
            return self.media_element("video", pic, n, frame, cx);
        }
        if let Some(n) = media_node(pic, "a:audioFile") {
            return self.media_element("audio", pic, n, frame, cx);
        }
        if cx.what.is_none() && cut_to_outline(sppr) && self.picture_path(pic).is_some() {
            return self.outlined_pic(pic, pic.child("p:blipFill")?, cx);
        }
        self.image_from(pic, frame, cx, cx.what)
    }

    /// The part that holds a picture's image. `None` when the deck doesn't have it.
    fn picture_path(&self, pic: &XmlNode) -> Option<String> {
        let blip = pic.path(&["p:blipFill", "a:blip"])?;
        let picture = self.rels().picture(crate::fill::blip_embed(blip)?);
        self.held(&picture).map(str::to_string)
    }

    /// A video or a sound. One that isn't inside the file keeps only its picture, if it has one.
    fn media_element(
        &mut self,
        kind: &'static str,
        pic: &XmlNode,
        file: &XmlNode,
        frame: Frame,
        cx: &Cx,
    ) -> Option<Obj> {
        let link = file.attr("r:link");
        let rels = self.rels();
        let target = media_node(pic, "p14:media")
            .and_then(|n| n.attr("r:embed"))
            .and_then(|id| rels.path(id))
            .or_else(|| link.and_then(|id| rels.path(id)));
        let Some(target) = target else {
            let linked = link.and_then(|id| rels.external_target(id)).unwrap_or("");
            let still = self.picture_path(pic).is_some();
            let left = if still {
                "only its picture is kept"
            } else {
                "it was left out"
            };
            let words =
                format!("The {kind} is linked to {linked} and isn't inside the file, so {left}.");
            self.issue("linked-media", None, &words);
            if !still {
                return None;
            }
            return self.image_from(pic, frame, cx, None);
        };
        let file = self.deck.media.raw(target);
        let mut o = self.base_obj(kind, &frame, pic, cx, None);
        // Hark plays a video from `path`. A deck-media ref there works on
        // any computer, and `src` is only ever a URL made for this session.
        put(&mut o, "path", file);
        if kind == "video" {
            put(&mut o, "fit", "contain");
            put(&mut o, "loop", false);
            put(&mut o, "mute", false);
        } else {
            put(&mut o, "visible", false);
        }
        Some(o)
    }

    /// A picture cut to an outline of its own draws as a shape filled with
    /// the picture, so the outline clips it the way PowerPoint does.
    fn outlined_pic(&mut self, pic: &XmlNode, bf: &XmlNode, cx: &Cx) -> Option<Obj> {
        let mut sp = pic.clone();
        let sppr = sp.children.iter_mut().find(|n| n.name == "p:spPr")?;
        let mut fill = bf.clone();
        fill.name = "a:blipFill".into();
        sppr.children.retain(|n| !crate::fill::is_fill(n));
        let at = sppr
            .children
            .iter()
            .position(|n| matches!(n.name.as_str(), "a:custGeom" | "a:prstGeom"))
            .map_or(0, |i| i + 1);
        sppr.children.insert(at, fill);
        self.sp_element(&sp, cx, crate::shape::PhInfo::default())
    }

    /// A picture as an image, or as a preview of `what` when it stands in for something else.
    fn image_from(
        &mut self,
        pic: &XmlNode,
        mut frame: Frame,
        cx: &Cx,
        what: Option<&'static str>,
    ) -> Option<Obj> {
        let Some(path) = self.picture_path(pic) else {
            self.issue(
                "image-missing",
                None,
                "A picture's file is missing from the deck, so it was left out.",
            );
            return None;
        };
        let bf = pic.child("p:blipFill");
        let (crop, fill) = bf
            .and_then(src_rect)
            .unwrap_or((None, [0.0, 0.0, 1.0, 1.0]));
        if what.is_none() {
            fill_frame(&mut frame, fill);
        }
        let (baked, kept) = split_crop(crop, &path);
        let src = self.deck.media.image(&path, baked, frame.w, frame.h);
        let (alpha, filter, adjust) = bf
            .and_then(|b| b.child("a:blip"))
            .map_or((None, None, None), blip_effects);
        let kind = if what.is_some() { "preview" } else { "image" };
        let mut o = self.base_obj(kind, &frame, pic, cx, None);
        put(&mut o, "src", src);
        if let Some(w) = what {
            put(&mut o, "what", w);
        } else {
            put(&mut o, "fit", "stretch");
            if let Some(c) = kept {
                put(
                    &mut o,
                    "crop",
                    json!({"x": num(c[0], 4), "y": num(c[1], 4), "w": num(c[2], 4), "h": num(c[3], 4)}),
                );
            }
            if let Some(f) = filter {
                put(&mut o, "filter", f);
            }
            if let Some(a) = adjust {
                put(&mut o, "adjust", a);
            }
            if frame.flip_x {
                put(&mut o, "flipX", true);
            }
            if frame.flip_y {
                put(&mut o, "flipY", true);
            }
            if let Some(cut) = cut_of(pic) {
                put(&mut o, "frame", cut);
            }
        }
        if let Some(a) = alpha {
            put(&mut o, "opacity", num(a, 3));
        }
        Some(o)
    }
}

/// The crop to cut into the file, and the crop for Hark to draw. Only one is ever set.
///
/// A big crop is cut into the file, so its hidden part isn't kept. A vector picture can't be
/// cut down to pixels, so it keeps its crop.
fn split_crop(crop: Option<[f64; 4]>, path: &str) -> (Option<[f64; 4]>, Option<[f64; 4]>) {
    let removed = crop.map_or(0.0, |c| 1.0 - c[2] * c[3]);
    let vector = matches!(
        path.rsplit('.')
            .next()
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("svg" | "svgz" | "emf" | "wmf")
    );
    if removed > 0.10 && !vector {
        (crop, None)
    } else {
        (None, crop)
    }
}

/// Hark's name for the picture's outline, when its image frame can draw it.
fn cut_of(pic: &XmlNode) -> Option<&'static str> {
    match pic.path(&["p:spPr", "a:prstGeom"])?.attr("prst")? {
        "ellipse" => Some("circle"),
        "roundRect" | "round2SameRect" | "round1Rect" => Some("rounded"),
        _ => None,
    }
}

/// Whether the picture has an outline that the image frame can't draw,
/// such as a freeform or a star.
fn cut_to_outline(sppr: &XmlNode) -> bool {
    if sppr.child("a:custGeom").is_some() {
        return true;
    }
    let prst = sppr.child("a:prstGeom").and_then(|g| g.attr("prst"));
    !matches!(
        prst,
        None | Some("rect" | "ellipse" | "roundRect" | "round2SameRect" | "round1Rect")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fill::Paint;
    use crate::text::tests::with_walker;
    use crate::xform::Affine;
    use crate::xml::parse_xml;

    fn cx() -> Cx {
        Cx {
            m: Affine::IDENTITY,
            group: None,
            fill: Paint::None,
            decor: false,
            what: None,
        }
    }

    fn pic(src_rect: &str, extra: &str) -> XmlNode {
        parse_xml(
            format!(
                r#"<p:pic><p:nvPicPr><p:cNvPr id="5" name="P" descr="alt"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
                <p:blipFill><a:blip r:embed="rId9">{extra}</a:blip>{src_rect}<a:stretch/></p:blipFill>
                <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="3175000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr></p:pic>"#
            )
            .as_bytes(),
        )
        .unwrap()
    }

    #[test]
    fn small_crop_stays_a_crop_and_big_crop_is_baked() {
        let small = Box::leak(Box::new(pic(r#"<a:srcRect l="5000" r="2000"/>"#, "")));
        let big = Box::leak(Box::new(pic(r#"<a:srcRect l="30000"/>"#, "")));
        with_walker(|w| {
            // Without a relationship the picture can't resolve, so give it one.
            assert!(w.pic_element(small, &cx()).is_none());
            assert_eq!(w.issues[0].code, "image-missing");
        });
        let crop = |p: &XmlNode| src_rect(p.child("p:blipFill").unwrap()).unwrap().0.unwrap();
        assert_eq!(crop(small)[0], 0.05);
        let c = crop(big);
        assert!(1.0 - c[2] * c[3] > 0.10);
    }

    #[test]
    fn negative_edge_keeps_the_crop_and_leaves_its_side_empty() {
        // A screenshot cropped from 44% down, reaching a little past its right edge.
        let p = pic(r#"<a:srcRect l="656" t="43734" r="-656" b="12942"/>"#, "");
        let (crop, fill) = src_rect(p.child("p:blipFill").unwrap()).unwrap();
        let c = crop.unwrap();
        assert!((c[0] - 0.00656).abs() < 1e-9 && (c[1] - 0.43734).abs() < 1e-9);
        assert!((c[2] - 0.99344).abs() < 1e-9);
        assert!(
            (fill[2] - 0.99344).abs() < 1e-9,
            "right edge of the frame stays empty"
        );
        assert_eq!((fill[0], fill[1], fill[3]), (0.0, 0.0, 1.0));

        let mut f = Frame {
            x: 100.0,
            y: 50.0,
            w: 200.0,
            h: 100.0,
            rotation: 0.0,
            flip_x: false,
            flip_y: false,
        };
        fill_frame(&mut f, [0.0, 0.0, 0.5, 1.0]);
        assert_eq!((f.x, f.y, f.w, f.h), (100.0, 50.0, 100.0, 100.0));
        let mut f = Frame {
            x: 100.0,
            y: 50.0,
            w: 200.0,
            h: 100.0,
            rotation: 0.0,
            flip_x: true,
            flip_y: false,
        };
        fill_frame(&mut f, [0.0, 0.0, 0.5, 1.0]);
        assert_eq!(f.x, 200.0, "a flipped picture shows its left on the right");

        // Only negative edges: nothing to crop, the frame still shrinks.
        let p = pic(r#"<a:srcRect l="-25000" r="-25000"/>"#, "");
        let (crop, fill) = src_rect(p.child("p:blipFill").unwrap()).unwrap();
        assert!(crop.is_none());
        assert!((fill[0] - 1.0 / 6.0).abs() < 1e-9 && (fill[2] - 2.0 / 3.0).abs() < 1e-9);
        // No crop at all.
        assert!(src_rect(pic(r"<a:srcRect/>", "").child("p:blipFill").unwrap()).is_none());
    }

    #[test]
    fn blip_effects_read_alpha_grayscale_and_brightness() {
        let b = parse_xml(
            br#"<a:blip><a:alphaModFix amt="40000"/><a:grayscl/><a:lum bright="20000" contrast="-10000"/></a:blip>"#,
        )
        .unwrap();
        let (a, f, adj) = blip_effects(&b);
        assert_eq!(a, Some(0.4));
        assert_eq!(f.unwrap()["type"], "mono");
        let adj = adj.unwrap();
        assert_eq!(adj["brightness"], 20);
        assert_eq!(adj["contrast"], -10);
    }

    #[test]
    fn every_picture_effect_becomes_the_nearest_one_hark_has() {
        let filter = |inside: &str| {
            let b = parse_xml(format!("<a:blip>{inside}</a:blip>").as_bytes()).unwrap();
            blip_effects(&b).1
        };
        assert_eq!(filter(r#"<a:biLevel thresh="50000"/>"#), Some(json!({"type": "mono", "strength": 100})));
        assert_eq!(filter("<a:duotone/>"), Some(json!({"type": "dusk", "strength": 70})));
        assert_eq!(filter("<a:clrChange/>"), None);
        // PowerPoint 2010 and later keep brightness somewhere else.
        let newer = parse_xml(
            br#"<a:blip><a:extLst><a:ext><a14:imgProps><a14:imgLayer><a14:imgEffect>
            <a14:brightnessContrast bright="-30000" contrast="25000"/>
            </a14:imgEffect></a14:imgLayer></a14:imgProps></a:ext></a:extLst></a:blip>"#,
        )
        .unwrap();
        let adjust = blip_effects(&newer).2.unwrap();
        assert_eq!((&adjust["brightness"], &adjust["contrast"]), (&json!(-30), &json!(25)));
    }

    #[test]
    fn a_picture_is_framed_when_hark_can_and_cut_out_when_it_cannot() {
        for (outline, framed, cut) in [
            (r#"<a:prstGeom prst="rect"/>"#, None, false),
            (r#"<a:prstGeom prst="ellipse"/>"#, Some("circle"), false),
            (r#"<a:prstGeom prst="roundRect"/>"#, Some("rounded"), false),
            (r#"<a:prstGeom prst="round2SameRect"/>"#, Some("rounded"), false),
            (r#"<a:prstGeom prst="round1Rect"/>"#, Some("rounded"), false),
            (r#"<a:prstGeom prst="star5"/>"#, None, true),
            ("<a:custGeom/>", None, true),
            ("", None, false),
        ] {
            let p = parse_xml(format!("<p:pic><p:spPr>{outline}</p:spPr></p:pic>").as_bytes()).unwrap();
            assert_eq!(cut_of(&p), framed, "{outline}");
            assert_eq!(cut_to_outline(p.child("p:spPr").unwrap()), cut, "{outline}");
        }
    }

    #[test]
    fn a_turned_or_upturned_picture_keeps_its_visible_part_in_place() {
        let shrunk = |rotation: f64, flip_y: bool| {
            let mut f = Frame { x: 100.0, y: 50.0, w: 200.0, h: 100.0, rotation, flip_x: false, flip_y };
            // Only the top left quarter shows.
            fill_frame(&mut f, [0.0, 0.0, 0.5, 0.5]);
            [f.x, f.y, f.w, f.h].map(f64::round)
        };
        assert_eq!(shrunk(0.0, false), [100.0, 50.0, 100.0, 50.0]);
        assert_eq!(shrunk(0.0, true), [100.0, 100.0, 100.0, 50.0]);
        // A quarter turn to the right takes the top left corner to the top right.
        assert_eq!(shrunk(90.0, false), [175.0, 25.0, 100.0, 50.0]);
    }
}
