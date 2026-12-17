//! Strip anything active from an SVG picture before Hark keeps it.
//!
//! Hark only ever draws deck pictures through `<img>`, a CSS background or an
//! SVG `<image>`, where browsers run no script and load nothing from outside.
//! Cleaning the file as well means it stays harmless if it's ever opened some
//! other way, such as straight from the deck's media folder.

use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, Writer};

/// Elements dropped with everything inside them.
const DROP: &[&str] = &[
    "script",
    "foreignobject",
    "iframe",
    "object",
    "embed",
    "handler",
    "listener",
];

fn local(name: &[u8]) -> String {
    let n = String::from_utf8_lossy(name).to_ascii_lowercase();
    n.rsplit(':').next().unwrap_or_default().to_string()
}

fn safe_href(v: &str) -> bool {
    let v = v.trim_start().to_ascii_lowercase();
    v.starts_with('#') || v.starts_with("data:image/")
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
    let name = String::from_utf8_lossy(e.name().as_ref()).into_owned();
    let mut out = BytesStart::new(name);
    for a in e.attributes() {
        let a = a.map_err(|err| err.to_string())?;
        let key = local(a.key.as_ref());
        let val = a.unescape_value().map_err(|err| err.to_string())?;
        if key.starts_with("on") || active(&val) {
            continue;
        }
        if key == "href" && !safe_href(&val) {
            continue;
        }
        out.push_attribute((
            String::from_utf8_lossy(a.key.as_ref()).as_ref(),
            val.as_ref(),
        ));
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
    loop {
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("SVG can't be read: {e}"))?;
        let out = match ev {
            Event::Eof => break,
            Event::Start(e) => {
                let name = local(e.name().as_ref());
                root.get_or_insert_with(|| name.clone());
                if skip > 0 || DROP.contains(&name.as_str()) {
                    skip += 1;
                    None
                } else {
                    Some(Event::Start(clean_tag(&e)?))
                }
            }
            Event::End(e) => {
                if skip > 0 {
                    skip -= 1;
                    None
                } else {
                    Some(Event::End(e.into_owned()))
                }
            }
            Event::Empty(e) => {
                let name = local(e.name().as_ref());
                root.get_or_insert_with(|| name.clone());
                if skip > 0 || DROP.contains(&name.as_str()) {
                    None
                } else {
                    Some(Event::Empty(clean_tag(&e)?))
                }
            }
            // A doctype can declare entities, and stylesheet instructions
            // point outside the file. Neither is needed to draw the picture.
            Event::DocType(_) | Event::PI(_) | Event::Comment(_) => None,
            other if skip > 0 => {
                let _ = other;
                None
            }
            other => Some(other.into_owned()),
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
    fn non_svg_is_refused() {
        assert!(clean_svg(b"<html><script>x</script></html>").is_err());
        assert!(clean_svg(b"\x1f\x8b\x08 gzip").is_err());
        assert!(clean_svg(b"").is_err());
    }
}
