//! Slide transitions and entrance animations.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::xml::XmlNode;

pub(crate) struct Transition {
    pub spec: Value,
    /// Set when the effect has no match and became a crossfade.
    pub changed: Option<String>,
}

fn dir_of(n: &XmlNode, dflt: &str) -> &'static str {
    match n.attr("dir").unwrap_or(dflt) {
        "u" | "up" => "up",
        "d" | "down" => "down",
        "r" | "right" => "right",
        _ => "left",
    }
}

fn spec(ty: &str, ms: u32, dir: &str) -> Value {
    json!({"type": ty, "durationMs": ms, "easing": "ease-in-out", "direction": dir})
}

/// `p:transition` for a slide, preferring the plain fallback inside `mc:AlternateContent`.
pub(crate) fn transition(root: &XmlNode) -> Option<Transition> {
    let node = root.child("p:transition").or_else(|| {
        let alt = root.child("mc:AlternateContent")?;
        alt.child("mc:Fallback")
            .and_then(|f| f.child("p:transition"))
            .or_else(|| alt.child("mc:Choice").and_then(|c| c.child("p:transition")))
    })?;
    let ms = node
        .attr_f("p14:dur")
        .map(|v| v as u32)
        .or_else(|| {
            node.attr("spd").map(|s| match s {
                "slow" => 1000,
                "fast" => 400,
                _ => 700,
            })
        })
        .unwrap_or(700);
    let Some(eff) = node.children.iter().find(|c| c.name != "p:sndAc") else {
        return Some(Transition {
            spec: spec("none", 0, "up"),
            changed: None,
        });
    };
    let bare = eff.name.rsplit(':').next().unwrap_or("");
    let (ty, dir, changed): (&str, &str, Option<String>) = match bare {
        // PowerPoint blends the two slides unless the fade goes through black.
        "fade" if eff.attr_bool("thruBlk") == Some(true) => ("fade", "up", None),
        "fade" => ("crossfade", "up", None),
        "push" => ("slide", dir_of(eff, "l"), None),
        "wipe" => ("wipe", dir_of(eff, "l"), None),
        "cover" => ("cover", dir_of(eff, "l"), None),
        "pull" => ("uncover", dir_of(eff, "l"), None),
        "dissolve" => ("dissolve", "up", None),
        "zoom" => ("zoom", "up", None),
        "flip" => ("flip", "up", None),
        "circle" | "diamond" | "plus" | "wedge" | "wheel" | "newsflash" => ("iris", "up", None),
        "split" | "blinds" | "checker" | "randomBar" | "strips" | "comb" => {
            ("wipe", dir_of(eff, "l"), None)
        }
        "cut" | "random" => ("none", "up", None),
        other => ("crossfade", "up", Some(other.to_string())),
    };
    Some(Transition {
        spec: spec(ty, if ty == "none" { 0 } else { ms }, dir),
        changed,
    })
}

pub(crate) struct Build {
    pub spid: String,
    pub anim: Value,
}

pub(crate) struct Timing {
    pub builds: Vec<Build>,
    /// What was dropped: "emphasis", "exit" or "motion path".
    pub dropped: Vec<&'static str>,
    /// Shape ids of the sound and video the file starts by itself.
    pub autoplay: Vec<String>,
    /// Shape ids of the sound and video that wait for a click.
    pub on_click: Vec<String>,
    /// Shape ids of the sound and video that play again when they end.
    pub looped: Vec<String>,
}

fn fly_dir(sub: u32) -> &'static str {
    // The subtype names the edge the object comes from. Hark names the way it travels.
    match sub {
        1 => "down",
        2 => "left",
        8 => "right",
        _ => "up",
    }
}

fn walk(n: &XmlNode, order: &mut u32, out: &mut Timing, click_group: &mut bool) {
    if matches!(n.name.as_str(), "p:audio" | "p:video") {
        let node = n.child("p:cMediaNode");
        if node.and_then(|m| m.child("p:cTn")).and_then(|c| c.attr("repeatCount")) == Some("indefinite") {
            let mut by_para = false;
            collect_targets(n, &mut out.looped, &mut by_para);
        }
        return;
    }
    if n.name == "p:cTn" {
        let class = n.attr("presetClass");
        let node_type = n.attr("nodeType");
        if let (Some(class), Some(nt)) = (class, node_type) {
            if matches!(nt, "clickEffect" | "withEffect" | "afterEffect") {
                match class {
                    "entr" => {
                        let mut spids = Vec::new();
                        let mut by_para = false;
                        collect_targets(n, &mut spids, &mut by_para);
                        let id = n.attr_f("presetID").unwrap_or(10.0) as u32;
                        let sub = n.attr_f("presetSubtype").unwrap_or(0.0) as u32;
                        let (ty, dir) = match id {
                            1 => ("pop", None),
                            2 => ("fly", Some(fly_dir(sub))),
                            22 => ("wipe", Some(fly_dir(sub))),
                            53 | 16 | 17 => ("zoom", None),
                            26 | 35 | 42 => ("pop", None),
                            _ => ("fade", None),
                        };
                        let dur = effect_duration(n).unwrap_or(500);
                        let delay = own_delay(n);
                        *order += 1;
                        for sp in spids {
                            let mut a = json!({
                                "type": ty,
                                "durationMs": if id == 1 { 10 } else { dur },
                                "delayMs": delay,
                                "order": *order,
                                "trigger": if nt == "clickEffect" { "click" } else { "auto" },
                            });
                            if let Some(d) = dir {
                                a["direction"] = json!(d);
                            }
                            if by_para {
                                a["byParagraph"] = json!(true);
                            }
                            out.builds.push(Build { spid: sp, anim: a });
                        }
                        let _ = click_group;
                        return;
                    }
                    "exit" => {
                        out.dropped.push("exit");
                        return;
                    }
                    "emph" => {
                        out.dropped.push("emphasis");
                        return;
                    }
                    "path" => {
                        out.dropped.push("motion path");
                        return;
                    }
                    "mediacall" => {
                        let mut by_para = false;
                        let list = if nt == "clickEffect" { &mut out.on_click } else { &mut out.autoplay };
                        collect_targets(n, list, &mut by_para);
                        return;
                    }
                    _ => {}
                }
            }
        }
    }
    for c in &n.children {
        walk(c, order, out, click_group);
    }
}

fn collect_targets(n: &XmlNode, spids: &mut Vec<String>, by_para: &mut bool) {
    if n.name == "p:spTgt" {
        if let Some(id) = n.attr("spid") {
            if !spids.iter().any(|s| s == id) {
                spids.push(id.to_string());
            }
        }
        if n.child("p:txEl").is_some() {
            *by_para = true;
        }
    }
    for c in &n.children {
        collect_targets(c, spids, by_para);
    }
}

fn effect_duration(n: &XmlNode) -> Option<u32> {
    for tag in ["p:animEffect", "p:anim", "p:set"] {
        let mut found = Vec::new();
        n.find_all(tag, &mut found);
        if let Some(d) = found
            .iter()
            .filter_map(|e| e.path(&["p:cBhvr", "p:cTn"]))
            .filter_map(|c| c.attr_f("dur"))
            .find(|d| *d > 1.0)
        {
            return Some(d as u32);
        }
    }
    None
}

fn own_delay(n: &XmlNode) -> u32 {
    n.path(&["p:stCondLst"])
        .and_then(|l| l.children.iter().find_map(|c| c.attr_f("delay")))
        .filter(|d| *d > 0.0)
        .map_or(0, |d| d as u32)
}

pub(crate) fn timing(slide: &XmlNode) -> Timing {
    let mut out = Timing {
        builds: Vec::new(),
        dropped: Vec::new(),
        autoplay: Vec::new(),
        on_click: Vec::new(),
        looped: Vec::new(),
    };
    if let Some(t) = slide.child("p:timing") {
        let mut order = 0;
        let mut g = false;
        walk(t, &mut order, &mut out, &mut g);
    }
    out
}

/// One animation per shape id, the first the file asks for.
pub(crate) fn by_shape(t: &Timing) -> HashMap<&str, &Build> {
    let mut m = HashMap::new();
    for b in &t.builds {
        m.entry(b.spid.as_str()).or_insert(b);
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::parse_xml;

    #[test]
    fn push_and_morph_map_to_slide_and_flagged_fade() {
        let push = parse_xml(
            br#"<p:sld><p:transition spd="med"><p:push dir="u"/></p:transition></p:sld>"#,
        )
        .unwrap();
        let t = transition(&push).unwrap();
        assert_eq!(t.spec["type"], "slide");
        assert_eq!(t.spec["direction"], "up");
        assert!(t.changed.is_none());
        let morph = parse_xml(
            br#"<p:sld><mc:AlternateContent><mc:Choice Requires="p159"><p:transition><p159:morph/></p:transition></mc:Choice></mc:AlternateContent></p:sld>"#,
        )
        .unwrap();
        let t = transition(&morph).unwrap();
        assert_eq!(t.spec["type"], "crossfade");
        assert_eq!(t.changed.as_deref(), Some("morph"));
    }

    #[test]
    fn a_plain_fade_blends_and_only_through_black_waits() {
        // Hark's fade takes the old slide off before the new one comes in.
        let ty = |xml: &[u8]| transition(&parse_xml(xml).unwrap()).unwrap().spec["type"].clone();
        assert_eq!(
            ty(br#"<p:sld><p:transition spd="slow"><p:fade/></p:transition></p:sld>"#),
            "crossfade"
        );
        assert_eq!(
            ty(br#"<p:sld><p:transition><p:fade thruBlk="1"/></p:transition></p:sld>"#),
            "fade"
        );
    }

    #[test]
    fn entrance_builds_map_and_other_classes_are_dropped() {
        let sld = parse_xml(
            br#"<p:sld><p:timing><p:tnLst><p:par><p:cTn><p:childTnLst>
            <p:par><p:cTn presetID="2" presetClass="entr" presetSubtype="4" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst>
              <p:childTnLst><p:set><p:cBhvr><p:cTn dur="1"/><p:tgtEl><p:spTgt spid="7"/></p:tgtEl></p:cBhvr></p:set>
              <p:anim><p:cBhvr><p:cTn dur="500"/><p:tgtEl><p:spTgt spid="7"/></p:tgtEl></p:cBhvr></p:anim></p:childTnLst></p:cTn></p:par>
            <p:par><p:cTn presetID="10" presetClass="exit" nodeType="withEffect"><p:childTnLst><p:animEffect><p:cBhvr><p:tgtEl><p:spTgt spid="8"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par>
            </p:childTnLst></p:cTn></p:par></p:tnLst></p:timing></p:sld>"#,
        )
        .unwrap();
        let t = timing(&sld);
        assert_eq!(t.builds.len(), 1);
        assert_eq!(t.builds[0].spid, "7");
        assert_eq!(t.builds[0].anim["type"], "fly");
        assert_eq!(t.builds[0].anim["direction"], "up");
        assert_eq!(t.builds[0].anim["durationMs"], 500);
        assert_eq!(t.builds[0].anim["trigger"], "click");
        assert_eq!(t.dropped, vec!["exit"]);
    }

    #[test]
    fn sound_starts_by_itself_or_on_a_click_as_the_file_says() {
        let sld = parse_xml(
            br#"<p:sld><p:timing><p:tnLst><p:par><p:cTn nodeType="tmRoot"><p:childTnLst>
            <p:seq><p:cTn nodeType="mainSeq"><p:childTnLst>
            <p:par><p:cTn presetID="1" presetClass="mediacall" nodeType="afterEffect"><p:childTnLst>
              <p:cmd type="call" cmd="playFrom(0.0)"><p:cBhvr><p:cTn dur="1000"/><p:tgtEl><p:spTgt spid="4"/></p:tgtEl></p:cBhvr></p:cmd></p:childTnLst></p:cTn></p:par>
            <p:par><p:cTn presetID="1" presetClass="mediacall" nodeType="clickEffect"><p:childTnLst>
              <p:cmd type="call" cmd="playFrom(0.0)"><p:cBhvr><p:cTn dur="1000"/><p:tgtEl><p:spTgt spid="5"/></p:tgtEl></p:cBhvr></p:cmd></p:childTnLst></p:cTn></p:par>
            </p:childTnLst></p:cTn></p:seq>
            <p:audio><p:cMediaNode vol="80000"><p:cTn repeatCount="indefinite" fill="hold" display="0"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="4"/></p:tgtEl></p:cMediaNode></p:audio>
            <p:audio><p:cMediaNode><p:cTn fill="hold" display="0"/><p:tgtEl><p:spTgt spid="5"/></p:tgtEl></p:cMediaNode></p:audio>
            </p:childTnLst></p:cTn></p:par></p:tnLst></p:timing></p:sld>"#,
        )
        .unwrap();
        let t = timing(&sld);
        assert_eq!(t.autoplay, ["4"]);
        assert_eq!(t.on_click, ["5"]);
        assert_eq!(t.looped, ["4"]);
        assert!(t.builds.is_empty());
    }
}
