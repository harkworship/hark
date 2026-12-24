//! A small XML tree that doesn't mind namespaces, over quick-xml.

use std::borrow::Cow;

use quick_xml::encoding::{decode, detect_encoding, DetectedEncoding};
use quick_xml::escape::unescape;
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};

/// A parsed XML element, keyed by its local name (the part after any
/// `prefix:`). Real `OpenLyrics` files bind the song namespace either as the
/// default (`xmlns="…2009/song"`) or under some prefix. Matching on the local
/// name handles both without resolving URIs.
pub(super) struct XmlNode {
    /// Local name with any namespace prefix stripped (`song`, `verse`, `lines`).
    /// Text nodes use the reserved name `#text` and keep their content in
    /// [`XmlNode::raw_text`].
    pub(super) name: String,
    attrs: Vec<(String, String)>,
    /// Child elements and text nodes in document order. Text between tags becomes
    /// a `#text` child so reading order is kept. `<lines>` depends on this, since
    /// `<br/>` sits between bare runs of text.
    pub(super) children: Vec<XmlNode>,
    /// Content of a `#text` node (empty for element nodes).
    pub(super) raw_text: String,
}

impl XmlNode {
    pub(super) fn element(name: String, attrs: Vec<(String, String)>) -> XmlNode {
        XmlNode {
            name,
            attrs,
            children: Vec::new(),
            raw_text: String::new(),
        }
    }

    fn text_node(content: String) -> XmlNode {
        XmlNode {
            name: "#text".into(),
            attrs: Vec::new(),
            children: Vec::new(),
            raw_text: content,
        }
    }

    /// Attribute value by local name, e.g. `entry` or `name`.
    pub(super) fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    /// Direct text of this element, concatenated. Text inside nested elements is
    /// ignored, which is fine for leaf elements like `<title>`.
    pub(super) fn text(&self) -> String {
        self.children
            .iter()
            .filter(|c| c.name == "#text")
            .map(|c| c.raw_text.as_str())
            .collect()
    }

    /// First direct element child with the given local name.
    pub(super) fn child(&self, name: &str) -> Option<&XmlNode> {
        self.children.iter().find(|c| c.name == name)
    }

    /// All direct element children with the given local name, in order.
    pub(super) fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a XmlNode> {
        self.children.iter().filter(move |c| c.name == name)
    }

    /// First descendant (depth-first) with the given local name.
    pub(super) fn descendant(&self, name: &str) -> Option<&XmlNode> {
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

/// Strip a `prefix:` from a qualified XML name, keeping the local part.
fn local_name(qname: &str) -> String {
    qname.rsplit_once(':').map_or(qname, |(_, local)| local).to_string()
}

/// Build an [`XmlNode`] from a start or empty tag. Attribute keys are reduced to
/// their local name too, so namespaced attributes match.
fn node_from(e: &BytesStart) -> Result<XmlNode, String> {
    let name = local_name(e.name().as_ref());
    let mut attrs = Vec::new();
    for a in e.attributes() {
        let a = a.map_err(unreadable)?;
        let key = local_name(a.key.as_ref());
        let val = a
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(unreadable)?
            .into_owned();
        attrs.push((key, val));
    }
    Ok(XmlNode::element(name, attrs))
}

/// The text of a hymnal file. One that isn't UTF-8 or UTF-16 is read in the encoding its
/// first line names, as XML can. A guess would put the wrong letters on screen.
pub(super) fn text_of(bytes: &[u8]) -> Result<Cow<'_, str>, String> {
    let found = detect_encoding(bytes).unwrap_or(DetectedEncoding::AsciiCompatible);
    let bytes = &bytes[found.bom_len()..];
    let as_named = || match Reader::from_reader(bytes).read_event_into(&mut Vec::new()) {
        Ok(Event::Decl(first)) => decode(bytes, first.encoder()?).ok(),
        _ => None,
    };
    decode(bytes, found.encoding()).ok().or_else(as_named).ok_or_else(|| {
        "Hark can't read some of its letters. Save it as UTF-8, then import it again.".to_string()
    })
}

/// What to say of a song file that isn't whole. The log keeps where it went wrong.
pub(super) fn unreadable(e: impl std::fmt::Display) -> String {
    log::warn!("[HYMNAL-IMPORT] a song can't be read: {e}");
    "Hark can't read it, it may be damaged".to_string()
}

/// Tags inside tags a song may have. Real ones use a handful. The tree is read
/// and dropped one call per level, so endless nesting would run out of stack
/// and close Hark.
const MOST_NESTED: usize = 100;

/// Parse an XML document into a single root [`XmlNode`].
///
/// Self-closing tags become childless elements. `<br/>` stays as an empty `br`
/// node so verse parsing can turn it into a newline. Text between tags is
/// stored as `#text` children in document order, so `… sound<br/>That saved …`
/// keeps its line break in the right place. Inline elements we don't model,
/// like `<chord/>` or `<tag/>`, are walked for their text. Malformed XML
/// returns an `Err`.
pub(super) fn parse_xml(bytes: &[u8]) -> Result<XmlNode, String> {
    let mut reader = Reader::from_reader(bytes);
    let mut buf = Vec::new();
    let mut stack: Vec<XmlNode> =
        vec![XmlNode::element("#root".into(), Vec::new())];

    loop {
        match reader.read_event_into(&mut buf).map_err(unreadable)? {
            Event::Start(_) if stack.len() > MOST_NESTED => {
                return Err("not a song Hark can read, its tags are nested too deep".into());
            }
            Event::Start(e) => stack.push(node_from(&e)?),
            Event::Empty(e) => {
                let node = node_from(&e)?;
                if let Some(top) = stack.last_mut() {
                    top.children.push(node);
                }
            }
            Event::Text(e) => {
                let t = e.xml10_content();
                if !t.is_empty() {
                    if let Some(top) = stack.last_mut() {
                        top.children.push(XmlNode::text_node(t.into_owned()));
                    }
                }
            }
            Event::GeneralRef(e) => {
                // `&amp;`, `&#8217;` and the like arrive on their own, between two texts.
                let entity = format!("&{};", &*e);
                let t = unescape(&entity).map_err(unreadable)?;
                if let Some(top) = stack.last_mut() {
                    top.children.push(XmlNode::text_node(t.into_owned()));
                }
            }
            Event::CData(e) => {
                // OpenLyrics rarely uses CDATA, but treat it as plain text.
                let t = e.into_inner().into_owned();
                if !t.is_empty() {
                    if let Some(top) = stack.last_mut() {
                        top.children.push(XmlNode::text_node(t));
                    }
                }
            }
            Event::End(_) => {
                if stack.len() > 1 {
                    let node = stack.pop().unwrap();
                    stack.last_mut().unwrap().children.push(node);
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }

    // The document element is the first non-`#text` child of the synthetic root.
    // The parser may emit whitespace text before the root tag.
    stack
        .pop()
        .and_then(|root| root.children.into_iter().find(|c| c.name != "#text"))
        .ok_or_else(|| unreadable("it is empty"))
}
