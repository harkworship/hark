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

#[derive(Default)]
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

/// Reads one animation, or looks inside a node that isn't one.
fn walk(n: &XmlNode, order: &mut u32, out: &mut Timing) {
    if matches!(n.name.as_str(), "p:audio" | "p:video") {
        let repeats = n
            .path(&["p:cMediaNode", "p:cTn"])
            .and_then(|c| c.attr("repeatCount"));
        if repeats == Some("indefinite") {
            add_targets(n, &mut out.looped);
        }
        return;
    }
    let trigger = match n.attr("nodeType") {
        Some("clickEffect") => Some("click"),
        Some("withEffect" | "afterEffect") => Some("auto"),
        _ => None,
    };
    if let Some(trigger) = trigger.filter(|_| n.name == "p:cTn") {
        match n.attr("presetClass") {
            Some("entr") => return entrance(n, trigger, order, out),
            Some("exit") => return out.dropped.push("exit"),
            Some("emph") => return out.dropped.push("emphasis"),
            Some("path") => return out.dropped.push("motion path"),
            Some("mediacall") if trigger == "click" => return add_targets(n, &mut out.on_click),
            Some("mediacall") => return add_targets(n, &mut out.autoplay),
            _ => {}
        }
    }
    for c in &n.children {
        walk(c, order, out);
    }
}

/// An entrance, for every shape it brings in.
fn entrance(n: &XmlNode, trigger: &str, order: &mut u32, out: &mut Timing) {
    let id = n.attr_f("presetID").unwrap_or(10.0) as u32;
    let sub = n.attr_f("presetSubtype").unwrap_or(0.0) as u32;
    let (ty, dir) = match id {
        2 => ("fly", Some(fly_dir(sub))),
        22 => ("wipe", Some(fly_dir(sub))),
        16 | 17 | 53 => ("zoom", None),
        1 | 26 | 35 | 42 => ("pop", None),
        _ => ("fade", None),
    };
    // "Appear" takes no time at all.
    let duration = if id == 1 {
        10
    } else {
        effect_duration(n).unwrap_or(500)
    };
    *order += 1;
    let mut anim = json!({
        "type": ty,
        "durationMs": duration,
        "delayMs": own_delay(n),
        "order": *order,
        "trigger": trigger,
    });
    if let Some(d) = dir {
        anim["direction"] = json!(d);
    }
    if targets(n).iter().any(|t| t.child("p:txEl").is_some()) {
        anim["byParagraph"] = json!(true);
    }
    let mut spids = Vec::new();
    add_targets(n, &mut spids);
    out.builds.extend(spids.into_iter().map(|spid| Build {
        spid,
        anim: anim.clone(),
    }));
}

fn targets(n: &XmlNode) -> Vec<&XmlNode> {
    let mut found = Vec::new();
    n.find_all("p:spTgt", &mut found);
    found
}

/// Adds the id of each shape `n` acts on, once each.
fn add_targets(n: &XmlNode, spids: &mut Vec<String>) {
    for id in targets(n).iter().filter_map(|t| t.attr("spid")) {
        if !spids.iter().any(|s| s == id) {
            spids.push(id.to_string());
        }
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
    let mut out = Timing::default();
    if let Some(t) = slide.child("p:timing") {
        walk(t, &mut 0, &mut out);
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

    /// The kind, way and length a slide change comes in with, and the name of one Hark
    /// doesn't have.
    fn change(attrs: &str, effect: &str) -> (String, String, Value, Option<String>) {
        let xml = format!("<p:sld><p:transition {attrs}>{effect}</p:transition></p:sld>");
        let t = transition(&parse_xml(xml.as_bytes()).unwrap()).unwrap();
        let word = |key: &str| t.spec[key].as_str().unwrap().to_string();
        (word("type"), word("direction"), t.spec["durationMs"].clone(), t.changed)
    }

    #[test]
    fn every_slide_change_becomes_the_closest_one_hark_has() {
        for (names, ty) in [
            ("push", "slide"),
            ("cover", "cover"),
            ("pull", "uncover"),
            ("dissolve", "dissolve"),
            ("zoom", "zoom"),
            ("flip", "flip"),
            ("circle diamond plus wedge wheel newsflash", "iris"),
            ("wipe split blinds checker randomBar strips comb", "wipe"),
        ] {
            for name in names.split(' ') {
                let (got, _, ms, changed) = change("", &format!("<p:{name}/>"));
                assert_eq!((got.as_str(), ms, changed), (ty, json!(700), None), "{name}");
            }
        }
        // These come in at once.
        for effect in ["<p:cut/>", "<p:random/>", "<p:sndAc/>", ""] {
            let (ty, _, ms, changed) = change(r#"spd="slow""#, effect);
            assert_eq!((ty.as_str(), ms, changed), ("none", json!(0), None), "{effect}");
        }
        let (ty, _, _, changed) = change("", "<p14:vortex/>");
        assert_eq!((ty.as_str(), changed.as_deref()), ("crossfade", Some("vortex")));
    }

    #[test]
    fn a_slide_change_keeps_its_way_and_its_speed() {
        for (dir, way) in [("u", "up"), ("d", "down"), ("l", "left"), ("r", "right")] {
            for name in ["push", "wipe", "cover", "pull"] {
                let effect = format!(r#"<p:{name} dir="{dir}"/>"#);
                assert_eq!(change("", &effect).1, way, "{effect}");
            }
        }
        for (attrs, ms) in [
            (r#"spd="slow""#, 1000),
            (r#"spd="med""#, 700),
            (r#"spd="fast""#, 400),
            (r#"spd="slow" p14:dur="250""#, 250),
        ] {
            assert_eq!(change(attrs, "<p:push/>").2, json!(ms), "{attrs}");
        }
    }

    #[test]
    fn a_newer_slide_change_uses_the_one_saved_for_older_apps() {
        let sld = parse_xml(
            br#"<p:sld><mc:AlternateContent><mc:Choice Requires="p14"><p:transition><p14:vortex/></p:transition></mc:Choice>
            <mc:Fallback><p:transition><p:push dir="r"/></p:transition></mc:Fallback></mc:AlternateContent></p:sld>"#,
        )
        .unwrap();
        let t = transition(&sld).unwrap();
        assert_eq!((&t.spec["type"], &t.spec["direction"]), (&json!("slide"), &json!("right")));
        assert!(t.changed.is_none());
        assert!(transition(&parse_xml(b"<p:sld/>").unwrap()).is_none());
    }

    /// An animation of `spids`, in order, as the file writes it.
    fn animated(attrs: &str, delay: &str, spids: &[&str]) -> String {
        let shape = |s: &&str| format!(r#"<p:animEffect><p:cBhvr><p:cTn dur="500"/><p:tgtEl><p:spTgt spid="{s}"/></p:tgtEl></p:cBhvr></p:animEffect>"#);
        let shapes = spids.iter().map(shape).collect::<Vec<_>>().concat();
        format!(r#"<p:par><p:cTn {attrs}><p:stCondLst><p:cond delay="{delay}"/></p:stCondLst><p:childTnLst>{shapes}</p:childTnLst></p:cTn></p:par>"#)
    }

    fn timed(animations: &[String]) -> Timing {
        let xml = format!("<p:sld><p:timing>{}</p:timing></p:sld>", animations.concat());
        timing(&parse_xml(xml.as_bytes()).unwrap())
    }

    #[test]
    fn entrances_keep_their_turn_their_wait_and_what_starts_them() {
        let enter = |node: &str| format!(r#"presetID="10" presetClass="entr" nodeType="{node}""#);
        let t = timed(&[
            animated(&enter("clickEffect"), "0", &["4", "5"]),
            animated(&enter("withEffect"), "250", &["6"]),
            animated(&enter("afterEffect"), "indefinite", &["7"]),
        ]);
        let got: Vec<_> = t
            .builds
            .iter()
            .map(|b| (b.spid.as_str(), &b.anim["trigger"], &b.anim["order"], &b.anim["delayMs"]))
            .collect();
        let (click, auto) = (json!("click"), json!("auto"));
        assert_eq!(
            got,
            [
                ("4", &click, &json!(1), &json!(0)),
                ("5", &click, &json!(1), &json!(0)),
                ("6", &auto, &json!(2), &json!(250)),
                ("7", &auto, &json!(3), &json!(0)),
            ]
        );
        assert!(t.builds.iter().all(|b| b.anim.get("byParagraph").is_none()));
    }

    #[test]
    fn an_entrance_of_one_point_at_a_time_says_so_and_what_hark_cannot_play_is_named() {
        let point = animated(r#"presetID="10" presetClass="entr" nodeType="clickEffect""#, "0", &["4"])
            .replace(r#"<p:spTgt spid="4"/>"#, r#"<p:spTgt spid="4"><p:txEl><p:pRg st="0" end="0"/></p:txEl></p:spTgt>"#);
        let other = |class: &str| {
            animated(&format!(r#"presetID="1" presetClass="{class}" nodeType="withEffect""#), "0", &["5"])
        };
        let t = timed(&[point, other("exit"), other("emph"), other("path")]);
        assert_eq!(t.builds.len(), 1);
        assert_eq!(t.builds[0].anim["byParagraph"], true);
        assert_eq!(t.dropped, ["exit", "emphasis", "motion path"]);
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

    #[test]
    fn every_entrance_becomes_the_closest_one_hark_has() {
        let entrance = |id: u32, side: u32| {
            let sld = parse_xml(
                format!(
                    r#"<p:sld><p:timing><p:cTn presetID="{id}" presetClass="entr" presetSubtype="{side}" nodeType="clickEffect"><p:childTnLst>
                    <p:animEffect><p:cBhvr><p:cTn dur="750"/><p:tgtEl><p:spTgt spid="7"/></p:tgtEl></p:cBhvr></p:animEffect>
                    </p:childTnLst></p:cTn></p:timing></p:sld>"#
                )
                .as_bytes(),
            )
            .unwrap();
            let anim = timing(&sld).builds.remove(0).anim;
            let word = |key: &str| anim[key].as_str().unwrap_or("").to_string();
            (word("type"), word("direction"), anim["durationMs"].clone())
        };
        let expect = |ids: &[(u32, u32)], ty: &str, way: &str, ms: u32| {
            for &(id, side) in ids {
                let want = (ty.to_string(), way.to_string(), json!(ms));
                assert_eq!(entrance(id, side), want, "preset {id} from {side}");
            }
        };
        // PowerPoint names the edge a shape comes from, Hark the way it goes.
        expect(&[(2, 1)], "fly", "down", 750);
        expect(&[(2, 2)], "fly", "left", 750);
        expect(&[(2, 4)], "fly", "up", 750);
        expect(&[(2, 8)], "fly", "right", 750);
        expect(&[(22, 8)], "wipe", "right", 750);
        expect(&[(16, 0), (17, 0), (53, 0)], "zoom", "", 750);
        expect(&[(26, 0), (35, 0), (42, 0)], "pop", "", 750);
        expect(&[(10, 0), (31, 0), (999, 0)], "fade", "", 750);
        // Appear takes no time, whatever the file says.
        expect(&[(1, 0)], "pop", "", 10);
    }
}
