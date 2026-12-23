//! A minimal XML DOM on top of quick-xml.

use quick_xml::escape::unescape;
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};

/// A parsed XML element. Names keep their namespace prefix as written, such as
/// `"p:sp"` or `"a:off"`. PowerPoint always uses the standard `p:`, `a:` and
/// `r:` prefixes, so matching the prefixed name is simpler than resolving URIs.
#[derive(Clone, Default)]
pub(crate) struct XmlNode {
    pub(crate) name: String,
    pub(crate) attrs: Vec<(String, String)>,
    pub(crate) children: Vec<XmlNode>,
    pub(crate) text: String,
}

impl XmlNode {
    /// An element made by the converter, such as a position a shape takes from its layout.
    pub(crate) fn new(name: &str, attrs: &[(&str, &str)], children: Vec<XmlNode>) -> XmlNode {
        XmlNode {
            name: name.into(),
            attrs: attrs
                .iter()
                .map(|(k, v)| ((*k).into(), (*v).into()))
                .collect(),
            children,
            text: String::new(),
        }
    }

    pub(crate) fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    pub(crate) fn child(&self, name: &str) -> Option<&XmlNode> {
        self.children.iter().find(|c| c.name == name)
    }

    pub(crate) fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a XmlNode> {
        self.children.iter().filter(move |c| c.name == name)
    }

    pub(crate) fn attr_f(&self, name: &str) -> Option<f64> {
        self.attr(name).and_then(|v| v.trim().parse().ok())
    }

    /// An OOXML boolean: "1", "true" or "on".
    pub(crate) fn attr_bool(&self, name: &str) -> Option<bool> {
        self.attr(name)
            .map(|v| v == "1" || v == "true" || v == "on")
    }

    /// Follow a chain of child names.
    pub(crate) fn path(&self, names: &[&str]) -> Option<&XmlNode> {
        let mut cur = self;
        for n in names {
            cur = cur.child(n)?;
        }
        Some(cur)
    }

    pub(crate) fn find_all<'a>(&'a self, name: &str, out: &mut Vec<&'a XmlNode>) {
        for c in &self.children {
            if c.name == name {
                out.push(c);
            }
            c.find_all(name, out);
        }
    }

    pub(crate) fn descendant(&self, name: &str) -> Option<&XmlNode> {
        for c in &self.children {
            if c.name == name {
                return Some(c);
            }
            if let Some(d) = c.descendant(name) {
                return Some(d);
            }
        }
        None
    }
}

fn node_from(e: &BytesStart) -> Result<XmlNode, String> {
    let name = e.name().as_ref().to_string();
    let mut attrs = Vec::new();
    for a in e.attributes() {
        if attrs.len() == MAX_ATTRS {
            return Err("too many attributes".into());
        }
        let a = a.map_err(|err| err.to_string())?;
        let key = a.key.as_ref().to_string();
        let val = a
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|err| err.to_string())?
            .into_owned();
        attrs.push((key, val));
    }
    Ok(XmlNode {
        name,
        attrs,
        children: Vec::new(),
        text: String::new(),
    })
}

/// The usual prefix for a namespace. Strict OOXML uses `purl.oclc.org` URIs for the same parts.
fn canonical_prefix(uri: &str) -> Option<&'static str> {
    Some(match uri {
        "http://schemas.openxmlformats.org/presentationml/2006/main"
        | "http://purl.oclc.org/ooxml/presentationml/main" => "p",
        "http://schemas.openxmlformats.org/drawingml/2006/main"
        | "http://purl.oclc.org/ooxml/drawingml/main" => "a",
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
        | "http://purl.oclc.org/ooxml/officeDocument/relationships" => "r",
        "http://schemas.openxmlformats.org/drawingml/2006/chart"
        | "http://purl.oclc.org/ooxml/drawingml/chart" => "c",
        "http://schemas.openxmlformats.org/drawingml/2006/diagram"
        | "http://purl.oclc.org/ooxml/drawingml/diagram" => "dgm",
        "http://schemas.microsoft.com/office/drawing/2008/diagram" => "dsp",
        "http://schemas.openxmlformats.org/markup-compatibility/2006" => "mc",
        "http://schemas.microsoft.com/office/powerpoint/2010/main" => "p14",
        "http://schemas.microsoft.com/office/powerpoint/2015/09/main" => "p159",
        "http://schemas.microsoft.com/office/drawing/2010/main" => "a14",
        "http://schemas.microsoft.com/office/drawing/2014/chartex" => "cx",
        "http://purl.org/dc/elements/1.1/" => "dc",
        "http://schemas.openxmlformats.org/package/2006/relationships" => "",
        _ => return None,
    })
}

/// Files from other tools sometimes use `ns0:` and the like. Names are rewritten to the usual
/// prefixes by namespace so the rest of the converter can match on `p:sp` and `a:t`.
fn remap_names(
    node: &mut XmlNode,
    decl: &mut Vec<(String, String)>,
) -> Result<usize, &'static str> {
    let mark = decl.len();
    for (k, v) in &node.attrs {
        if let Some(p) = k.strip_prefix("xmlns:") {
            if let Some(c) = canonical_prefix(v) {
                decl.push((p.to_string(), c.to_string()));
            } else {
                decl.push((p.to_string(), p.to_string()));
            }
        } else if k == "xmlns" {
            // The default namespace, kept under an empty prefix.
            decl.push((String::new(), canonical_prefix(v).unwrap_or("").to_string()));
        }
    }
    if decl.len() > MAX_ATTRS {
        return Err("too many namespaces");
    }
    let lookup = |decl: &[(String, String)], name: &str| -> Option<String> {
        let Some((pre, rest)) = name.split_once(':') else {
            let c = decl.iter().rev().find(|(p, _)| p.is_empty())?;
            return (!c.1.is_empty()).then(|| format!("{}:{name}", c.1));
        };
        let c = decl.iter().rev().find(|(p, _)| p == pre)?;
        if c.1.is_empty() {
            return Some(rest.to_string());
        }
        (c.1 != pre).then(|| format!("{}:{rest}", c.1))
    };
    if let Some(n) = lookup(decl, &node.name) {
        node.name = n;
    }
    // Attributes without a prefix are in no namespace, so only prefixed ones move.
    for (k, _) in &mut node.attrs {
        if !k.starts_with("xmlns") && k.contains(':') {
            if let Some(n) = lookup(decl, k) {
                *k = n;
            }
        }
    }
    Ok(mark)
}

/// Elements and attributes one part may hold. A busy slide has a few thousand. A part made
/// to do harm fits millions in a small file, and each takes far more memory than its text.
const MAX_NODES: usize = 1_000_000;
/// Attributes one element may hold, and namespaces that may be open at once. Real files
/// have a few dozen. Each one is compared with all the others, so a long list takes hours.
const MAX_ATTRS: usize = 1_000;

pub(crate) fn parse_xml(bytes: &[u8]) -> Result<XmlNode, String> {
    let mut reader = Reader::from_reader(bytes);
    let mut buf = Vec::new();
    let mut stack: Vec<XmlNode> = vec![XmlNode {
        name: "#root".into(),
        attrs: Vec::new(),
        children: Vec::new(),
        text: String::new(),
    }];

    let mut decl: Vec<(String, String)> = Vec::new();
    let mut marks: Vec<usize> = Vec::new();
    let mut left = MAX_NODES;
    let mut take = |node: &XmlNode| match left.checked_sub(1 + node.attrs.len()) {
        Some(rest) => {
            left = rest;
            Ok(())
        }
        None => Err("too many elements"),
    };
    loop {
        match reader
            .read_event_into(&mut buf)
            .map_err(|e| e.to_string())?
        {
            Event::Start(e) => {
                if stack.len() > 200 {
                    return Err("XML nested too deeply".into());
                }
                let mut n = node_from(&e)?;
                take(&n)?;
                marks.push(remap_names(&mut n, &mut decl)?);
                stack.push(n);
            }
            Event::Empty(e) => {
                let mut node = node_from(&e)?;
                take(&node)?;
                let mark = remap_names(&mut node, &mut decl)?;
                decl.truncate(mark);
                if let Some(top) = stack.last_mut() {
                    top.children.push(node);
                }
            }
            Event::Text(e) => {
                if let Some(top) = stack.last_mut() {
                    top.text.push_str(&e.xml10_content());
                }
            }
            // `&amp;`, `&#8217;` and the like arrive on their own, between two texts.
            Event::GeneralRef(e) => {
                let entity = format!("&{};", &*e);
                let t = unescape(&entity).map_err(|err| err.to_string())?;
                if let Some(top) = stack.last_mut() {
                    top.text.push_str(&t);
                }
            }
            Event::CData(e) => {
                if let Some(top) = stack.last_mut() {
                    top.text.push_str(&e);
                }
            }
            Event::End(_) => {
                if stack.len() > 1 {
                    let node = stack.pop().unwrap();
                    if let Some(m) = marks.pop() {
                        decl.truncate(m);
                    }
                    stack.last_mut().unwrap().children.push(node);
                }
            }
            Event::Eof if stack.len() > 1 => return Err("the XML is cut short".into()),
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }

    stack
        .pop()
        .and_then(|root| root.children.into_iter().next())
        .ok_or_else(|| "empty XML document".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn other_prefixes_are_rewritten_by_namespace() {
        let x = parse_xml(
            br#"<ns0:sld xmlns:ns0="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:ns1="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:ns2="http://schemas.openxmlformats.org/drawingml/2006/main"><ns2:blip ns1:embed="rId2"/><x:other xmlns:x="urn:x"/></ns0:sld>"#,
        )
        .unwrap();
        assert_eq!(x.name, "p:sld");
        assert_eq!(x.child("a:blip").unwrap().attr("r:embed"), Some("rId2"));
        assert!(x.child("x:other").is_some());
    }

    #[test]
    fn every_part_of_a_deck_is_known_by_its_namespace() {
        for (uris, prefix) in [
            ("http://schemas.openxmlformats.org/presentationml/2006/main http://purl.oclc.org/ooxml/presentationml/main", "p:"),
            ("http://schemas.openxmlformats.org/drawingml/2006/main http://purl.oclc.org/ooxml/drawingml/main", "a:"),
            ("http://schemas.openxmlformats.org/officeDocument/2006/relationships http://purl.oclc.org/ooxml/officeDocument/relationships", "r:"),
            ("http://schemas.openxmlformats.org/drawingml/2006/chart http://purl.oclc.org/ooxml/drawingml/chart", "c:"),
            ("http://schemas.openxmlformats.org/drawingml/2006/diagram http://purl.oclc.org/ooxml/drawingml/diagram", "dgm:"),
            ("http://schemas.microsoft.com/office/drawing/2008/diagram", "dsp:"),
            ("http://schemas.openxmlformats.org/markup-compatibility/2006", "mc:"),
            ("http://schemas.microsoft.com/office/powerpoint/2010/main", "p14:"),
            ("http://schemas.microsoft.com/office/powerpoint/2015/09/main", "p159:"),
            ("http://schemas.microsoft.com/office/drawing/2010/main", "a14:"),
            ("http://schemas.microsoft.com/office/drawing/2014/chartex", "cx:"),
            ("http://purl.org/dc/elements/1.1/", "dc:"),
            ("http://schemas.openxmlformats.org/package/2006/relationships", ""),
            ("urn:something-else", "odd:"),
        ] {
            for uri in uris.split(' ') {
                let x = parse_xml(format!(r#"<odd:part xmlns:odd="{uri}"/>"#).as_bytes()).unwrap();
                assert_eq!(x.name, format!("{prefix}part"), "{uri}");
            }
        }
    }

    #[test]
    fn entities_stay_in_place_inside_the_words() {
        let x = parse_xml(
            "<a:t note=\"Bread &amp; wine&#10;&#x2014; Luke 22\">Jesus&#8217; words &lt;b&gt; &amp; <![CDATA[deeds & more]]>, Ɔkristoni</a:t>"
                .as_bytes(),
        )
        .unwrap();
        assert_eq!(x.text, "Jesus\u{2019} words <b> & deeds & more, Ɔkristoni");
        assert_eq!(x.attr("note"), Some("Bread & wine\n\u{2014} Luke 22"));
    }

    #[test]
    fn a_part_that_would_fill_the_memory_is_refused() {
        let with = |inside: &str, times: usize| format!("<a>{}</a>", inside.repeat(times));
        assert_eq!(parse_xml(with("<b/>", 100_000).as_bytes()).unwrap().children[..].len(), 100_000);
        assert!(parse_xml(with("<b/>", MAX_NODES).as_bytes()).is_err());
        assert!(parse_xml(with(r#"<b c="" d="" e=""/>"#, MAX_NODES / 4).as_bytes()).is_err());
    }

    #[test]
    fn a_part_that_would_take_hours_to_read_is_refused() {
        let many = |make: fn(usize) -> String, times: usize| (0..times).map(make).collect::<String>();
        let attrs = |times| format!("<a{}/>", many(|n| format!(" a{n}=\"\""), times));
        assert_eq!(parse_xml(attrs(MAX_ATTRS).as_bytes()).unwrap().attrs.len(), MAX_ATTRS);
        assert!(parse_xml(attrs(MAX_ATTRS + 1).as_bytes()).is_err());

        let spaces = |deep| {
            let open = |n| format!("<a{}>", many(|n| format!(" xmlns:n{n}=\"urn:n\""), n));
            format!("{}{}", open(400).repeat(deep), "</a>".repeat(deep))
        };
        assert!(parse_xml(spaces(2).as_bytes()).is_ok());
        assert!(parse_xml(spaces(3).as_bytes()).is_err());
    }

    #[test]
    fn damaged_text_is_an_error_not_missing_words() {
        for bad in [
            &b"<a>one &made-up; two</a>"[..],
            b"<a>one & two</a>",
            b"<a>one \xff two</a>",
            b"<a>one</b>",
            // Cut short: the inner node must not stand in for the whole document.
            b"<a><b/>",
            b"<a><b><c/></b>",
            b"<a>one",
        ] {
            assert!(parse_xml(bad).is_err(), "{}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn default_and_strict_namespaces_get_the_usual_prefixes() {
        let x = parse_xml(
            br#"<sld xmlns="http://purl.oclc.org/ooxml/presentationml/main" xmlns:dml="http://purl.oclc.org/ooxml/drawingml/main"><cSld name="x"><dml:off x="1"/><other xmlns="urn:x"/></cSld></sld>"#,
        )
        .unwrap();
        assert_eq!(x.name, "p:sld");
        let c = x.child("p:cSld").unwrap();
        assert_eq!(c.attr("name"), Some("x"));
        assert_eq!(c.child("a:off").unwrap().attr("x"), Some("1"));
        assert!(c.child("other").is_some());
    }
}
