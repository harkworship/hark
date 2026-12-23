//! Strip anything active from an SVG picture before Hark keeps it.
//!
//! Hark only ever draws deck pictures through `<img>`, a CSS background or an
//! SVG `<image>`, where browsers run no script and load nothing from outside.
//! Cleaning the file as well means it stays harmless if it's ever opened some
//! other way, such as straight from the deck's media folder.

use quick_xml::escape::{minimal_escape, unescape};
use quick_xml::events::{BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer, XmlVersion};

/// Elements dropped with everything inside them.
const DROP: &[&str] = &[
    "script",
    "foreignobject",
    "iframe",
    "object",
    "embed",
    "handler",
    "listener",
    // Animation can swap an href or a style for an outside link after
    // cleaning. PowerPoint's SVG icons don't animate.
    "set",
    "animate",
    "animatemotion",
    "animatetransform",
    "animatecolor",
];

fn local(name: &str) -> String {
    let n = name.to_ascii_lowercase();
    n.rsplit(':').next().unwrap_or_default().to_string()
}

/// A picture packed into the link itself, as long as it's a plain bitmap. An
/// SVG in a data link would carry its own uncleaned content.
fn raster_data(v: &str) -> bool {
    ["png", "jpeg", "jpg", "gif", "webp", "bmp"]
        .iter()
        .any(|t| v.strip_prefix("data:image/").is_some_and(|r| r.starts_with(t)))
}

fn safe_href(v: &str) -> bool {
    let v = v.trim_start().to_ascii_lowercase();
    v.starts_with('#') || raster_data(&v)
}

/// Whether a style or presentation value reaches outside the file, through
/// `@import` or a `url(...)` that isn't `#id` or a bitmap data link.
fn outside_url(v: &str) -> bool {
    let v: String = v
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '"' && *c != '\'')
        .collect::<String>()
        .to_ascii_lowercase();
    v.contains("@import")
        || v
            .split("url(")
            .skip(1)
            .any(|rest| !(rest.starts_with('#') || raster_data(rest)))
}

fn active(v: &str) -> bool {
    let v: String = v
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();
    v.contains("javascript:") || v.contains("vbscript:")
}

/// A copy of the tag with event handlers, outside links and script URLs left out.
fn clean_tag(e: &BytesStart) -> Result<BytesStart<'static>, String> {
    let mut out = BytesStart::new(e.name().as_ref().to_string());
    for a in e.attributes() {
        let a = a.map_err(|err| err.to_string())?;
        let key = local(a.key.as_ref());
        let val = a
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|err| err.to_string())?;
        if key.starts_with("on") || active(&val) || outside_url(&val) {
            continue;
        }
        if key == "href" && !safe_href(&val) {
            continue;
        }
        out.push_attribute((a.key.as_ref(), val.as_ref()));
    }
    Ok(out)
}

/// The SVG with scripts, embedded HTML, event handlers and outside links
/// removed. An error when the bytes aren't an SVG at all.
pub(crate) fn clean_svg(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut reader = Reader::from_reader(bytes);
    let mut writer = Writer::new(Vec::with_capacity(bytes.len()));
    let mut buf = Vec::new();
    let mut skip = 0usize;
    let mut root = None;
    // The style sheet being read. An entity splits its words into several events,
    // so it's checked and written as one piece when it ends.
    let mut css: Option<String> = None;
    loop {
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("SVG can't be read: {e}"))?;
        let out = match ev {
            Event::Eof => break,
            Event::Start(e) => {
                let name = local(e.name().as_ref());
                root.get_or_insert_with(|| name.clone());
                if skip > 0 || css.is_some() || DROP.contains(&name.as_str()) {
                    skip += 1;
                    None
                } else {
                    css = (name == "style").then(String::new);
                    Some(Event::Start(clean_tag(&e)?))
                }
            }
            Event::End(e) => {
                if skip > 0 {
                    skip -= 1;
                    None
                } else {
                    // A style sheet that pulls anything from outside is left out whole.
                    if let Some(css) = css.take().filter(|css| !outside_url(css)) {
                        let text = BytesText::from_escaped(minimal_escape(css));
                        writer
                            .write_event(Event::Text(text))
                            .map_err(|e| format!("SVG can't be written: {e}"))?;
                    }
                    Some(Event::End(e.into_owned()))
                }
            }
            Event::Empty(e) => {
                let name = local(e.name().as_ref());
                root.get_or_insert_with(|| name.clone());
                if skip > 0 || css.is_some() || DROP.contains(&name.as_str()) {
                    None
                } else {
                    Some(Event::Empty(clean_tag(&e)?))
                }
            }
            // A doctype can declare entities, and stylesheet instructions
            // point outside the file. Neither is needed to draw the picture.
            Event::DocType(_) | Event::PI(_) | Event::Comment(_) => None,
            _ if skip > 0 => None,
            other => match (&mut css, other) {
                (Some(css), Event::Text(t)) => {
                    css.push_str(&t);
                    None
                }
                (Some(css), Event::CData(t)) => {
                    css.push_str(&t);
                    None
                }
                (Some(css), Event::GeneralRef(e)) => {
                    let entity = format!("&{};", &*e);
                    css.push_str(&unescape(&entity).map_err(|err| err.to_string())?);
                    None
                }
                (_, other) => Some(other),
            },
        };
        if let Some(ev) = out {
            writer
                .write_event(ev)
                .map_err(|e| format!("SVG can't be written: {e}"))?;
        }
        buf.clear();
    }
    if root.as_deref() != Some("svg") {
        return Err("not an SVG picture".into());
    }
    Ok(writer.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clean(s: &str) -> String {
        String::from_utf8(clean_svg(s.as_bytes()).unwrap()).unwrap()
    }

    #[test]
    fn plain_svg_is_unchanged() {
        let s = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0L10 10" fill="red"/></svg>"#;
        assert_eq!(clean(s), s);
        assert_eq!(clean("<svg/>"), "<svg/>");
    }

    #[test]
    fn scripts_handlers_and_outside_links_are_removed() {
        let s = clean(
            r##"<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><?xml-stylesheet href="http://x/a.css"?>
            <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)">
            <script>alert(2)</script><svg:script>alert(3)</svg:script>
            <foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><b>hi</b></div></foreignObject>
            <a href="javascript:alert(4)"><rect width="1" height="1" onclick="x()"/></a>
            <image xlink:href="https://example.com/track.png"/>
            <image href="data:image/png;base64,AAAA"/>
            <use xlink:href="#shape"/>
            <set attributeName="href" to="java&#x09;script:alert(5)"/>
            </svg>"##,
        );
        for bad in [
            "alert", "onload", "onclick", "script", "foreignObject", "<b>", "example.com",
            "DOCTYPE", "ENTITY", "stylesheet",
        ] {
            assert!(!s.contains(bad), "{bad} left in {s}");
        }
        assert!(s.contains(r#"href="data:image/png;base64,AAAA""#));
        assert!(s.contains(r##"xlink:href="#shape""##));
        assert!(s.contains("<rect"));
        assert!(s.starts_with("<?xml"));
    }

    #[test]
    fn nested_svg_animation_and_outside_styles_are_removed() {
        let s = clean(
            r##"<svg xmlns="http://www.w3.org/2000/svg">
            <style>@import url("https://evil.example/a.css");</style>
            <style>.a{fill:url(#g)}</style>
            <style>@im&#112;ort "https://evil.example/b.css";</style>
            <style>.b{fill:ur<![CDATA[l(https://evil.example/c.png)]]>}</style>
            <style>g > .c &amp; .d{fill:<![CDATA[blue]]>}</style>
            <image href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="/>
            <image href="data:image/jpeg;base64,AAAA"/>
            <a href="#x"><set attributeName="href" to="https://evil.example/t.png"/></a>
            <rect style="fill:url( 'https://evil.example/p.png' )" filter="url(#f)"/>
            </svg>"##,
        );
        for bad in ["evil.example", "@import", "svg+xml", "<set"] {
            assert!(!s.contains(bad), "{bad} left in {s}");
        }
        assert!(s.contains(".a{fill:url(#g)}"));
        assert!(s.contains("<style>g > .c &amp; .d{fill:blue}</style>"), "{s}");
        assert!(s.contains("data:image/jpeg"));
        assert!(s.contains(r#"filter="url(#f)""#));
    }

    #[test]
    fn nothing_that_can_act_or_change_later_stays_in_a_drawing() {
        for tag in [
            "script", "foreignObject", "iframe", "object", "embed", "handler", "listener", "set", "animate",
            "animateMotion", "animateTransform", "animateColor",
        ] {
            let tidy = r#"<svg><g><rect width="1"/></g></svg>"#;
            for active in [format!("<{tag}/>"), format!("<x:{tag}><path/></x:{tag}>")] {
                assert_eq!(clean(&tidy.replace("<rect", &format!("{active}<rect"))), tidy, "{active}");
            }
        }
        assert_eq!(clean(r##"<svg><a href="#x" title="vb&#10;script:x"/></svg>"##), r##"<svg><a href="#x"/></svg>"##);
    }

    #[test]
    fn a_drawing_keeps_the_pictures_packed_inside_it() {
        for kind in ["png", "jpeg", "jpg", "gif", "webp", "bmp"] {
            let s = format!(r#"<svg><image href="data:image/{kind};base64,AA"/></svg>"#);
            assert_eq!(clean(&s), s);
        }
        for link in ["data:text/html,x", "data:image/svg+xml,x", "file:///a.png", "//x.org/a.png"] {
            assert_eq!(clean(&format!(r#"<svg><image href="{link}"/></svg>"#)), "<svg><image/></svg>", "{link}");
        }
    }

    #[test]
    fn non_svg_is_refused() {
        assert!(clean_svg(b"<html><script>x</script></html>").is_err());
        assert!(clean_svg(b"\x1f\x8b\x08 gzip").is_err());
        assert!(clean_svg(b"").is_err());
    }
}
