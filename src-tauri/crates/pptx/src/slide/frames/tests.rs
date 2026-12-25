use serde_json::Value;

use crate::tests::{deck_with, group_of, png, run, slide};

/// A place at `(x, y)`, this wide and tall, in the pixels of Hark's slide.
fn place(tag: &str, [x, y, w, h]: [u32; 4]) -> String {
    let [x, y, w, h] = [x, y, w, h].map(|px| px * 6_350);
    format!(r#"<{tag}><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></{tag}>"#)
}

fn frame(kind: &str, at: [u32; 4], inside: &str) -> String {
    format!(
        r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="O"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        {}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/{kind}">{inside}</a:graphicData></a:graphic></p:graphicFrame>"#,
        place("p:xfrm", at)
    )
}

/// An object from another app in this frame, with the picture PowerPoint saved of it.
fn object(at: [u32; 4], picture: &str) -> String {
    let inside = format!(
        r#"<p:oleObj progId="Excel.Sheet.12"><p:embed/><p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill>
        <p:spPr>{picture}<a:prstGeom prst="ellipse"/></p:spPr></p:pic></p:oleObj>"#
    );
    frame("presentationml/2006/ole", at, &inside)
}

fn elements(body: &str) -> Vec<Value> {
    let bytes = deck_with(
        &[(slide(body, ""), vec![("rId2", "image", "../media/a.png")])],
        &[("ppt/media/a.png", png())],
        "",
    );
    let deck = run(&bytes).unwrap();
    deck["slides"][0]["elements"].as_array().unwrap().clone()
}

fn box_of(el: &Value) -> [f64; 4] {
    ["x", "y", "w", "h"].map(|side| el[side].as_f64().unwrap())
}

/// A group drawn at 100,100 and 200 square, put at 400,300 and twice as wide.
fn moved_and_widened(children: &str) -> String {
    let [off, ext] = [(400, 300), (400, 200)].map(|(a, b)| (a * 6_350, b * 6_350));
    let properties = format!(
        r#"<a:xfrm><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/><a:chOff x="635000" y="635000"/><a:chExt cx="1270000" cy="1270000"/></a:xfrm>"#,
        off.0, off.1, ext.0, ext.1
    );
    group_of(&properties, children)
}

#[test]
fn an_object_from_another_app_goes_where_its_group_puts_it() {
    let at = [150, 100, 100, 50];
    let own_place = place("a:xfrm", at);
    let in_group = object(at, &own_place) + &object(at, &place("a:xfrm", [0, 0, 9, 9]));
    let shown = elements(&(object(at, &own_place) + &moved_and_widened(&in_group)));
    assert_eq!(box_of(&shown[0]), [150.0, 100.0, 100.0, 50.0]);
    assert_eq!(box_of(&shown[1]), [500.0, 300.0, 200.0, 50.0]);
    assert_eq!(box_of(&shown[2]), [500.0, 300.0, 200.0, 50.0]);
    // It is shown whole: the outline is the picture's, not something to cut it to.
    for object in &shown {
        assert_eq!((&object["type"], &object["what"]), (&"preview".into(), &"ole".into()));
    }
}
