//! The theme part: colour scheme, font scheme and format scheme.

use std::collections::HashMap;

use crate::xml::XmlNode;

#[derive(Default)]
pub(crate) struct Theme {
    /// Scheme slot (`dk1`, `accent1`, ...) to `RRGGBB`.
    pub colors: HashMap<String, String>,
    pub major: String,
    pub minor: String,
    pub fills: Vec<XmlNode>,
    pub lines: Vec<XmlNode>,
    pub effects: Vec<XmlNode>,
    pub bg_fills: Vec<XmlNode>,
}

impl Theme {
    pub(crate) fn parse(root: &XmlNode) -> Theme {
        let mut t = Theme {
            major: "Calibri Light".into(),
            minor: "Calibri".into(),
            ..Theme::default()
        };
        let Some(els) = root.child("a:themeElements") else {
            return t;
        };
        if let Some(cs) = els.child("a:clrScheme") {
            for slot in &cs.children {
                let Some(name) = slot.name.strip_prefix("a:") else {
                    continue;
                };
                let hex = slot.children.first().and_then(|c| match c.name.as_str() {
                    "a:srgbClr" => c.attr("val").map(str::to_string),
                    "a:sysClr" => c.attr("lastClr").map(str::to_string).or_else(|| {
                        Some(
                            if c.attr("val") == Some("window") {
                                "FFFFFF"
                            } else {
                                "000000"
                            }
                            .to_string(),
                        )
                    }),
                    _ => None,
                });
                if let Some(h) = hex {
                    t.colors.insert(name.to_string(), h.to_uppercase());
                }
            }
        }
        if let Some(fs) = els.child("a:fontScheme") {
            let face = |n: &str| {
                fs.path(&[n, "a:latin"])
                    .and_then(|l| l.attr("typeface"))
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            };
            if let Some(m) = face("a:majorFont") {
                t.major = m;
            }
            if let Some(m) = face("a:minorFont") {
                t.minor = m;
            }
        }
        if let Some(fm) = els.child("a:fmtScheme") {
            let list = |n: &str| fm.child(n).map(|l| l.children.clone()).unwrap_or_default();
            t.fills = list("a:fillStyleLst");
            t.lines = list("a:lnStyleLst");
            t.effects = list("a:effectStyleLst");
            t.bg_fills = list("a:bgFillStyleLst");
        }
        t
    }

    /// `+mj-lt` and `+mn-lt` become the theme fonts. Other names pass through.
    pub(crate) fn font(&self, face: &str) -> Option<String> {
        match face {
            "+mj-lt" | "+mj-ea" | "+mj-cs" => Some(self.major.clone()),
            "+mn-lt" | "+mn-ea" | "+mn-cs" => Some(self.minor.clone()),
            "" => None,
            f => Some(f.to_string()),
        }
    }

    #[cfg(test)]
    pub(crate) fn for_tests(colors: &[(&str, &str)]) -> Theme {
        Theme {
            colors: colors
                .iter()
                .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
                .collect(),
            major: "Calibri Light".into(),
            minor: "Calibri".into(),
            ..Theme::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::parse_xml;

    #[test]
    fn a_theme_that_names_no_fonts_gets_powerpoints_own() {
        for xml in [
            r#"<a:theme xmlns:a="x"/>"#,
            r#"<a:theme xmlns:a="x"><a:themeElements/></a:theme>"#,
            r#"<a:theme xmlns:a="x"><a:themeElements><a:fontScheme>
                <a:majorFont><a:latin typeface=""/></a:majorFont>
            </a:fontScheme></a:themeElements></a:theme>"#,
        ] {
            let t = Theme::parse(&parse_xml(xml.as_bytes()).unwrap());
            assert_eq!((&*t.major, &*t.minor), ("Calibri Light", "Calibri"), "{xml}");
        }
    }
}
