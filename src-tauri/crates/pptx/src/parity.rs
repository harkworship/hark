//! Tests carried over from the old parser in `commands/presentations.rs`.
//! The fixtures are the same; assertions read the crate's JSON.

use std::io::{Cursor, Write};

use serde_json::Value;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

use crate::{convert, ConvertError, ConvertOptions};

fn conv(bytes: &[u8]) -> Result<Value, ConvertError> {
    let dir = std::env::temp_dir().join(format!("hark-pptx-parity-{}", crate::media::hash16(bytes)));
    convert(
        bytes,
        &ConvertOptions {
            source_name: "talk.pptx",
            media_dir: &dir.join("media"),
            fonts_dir: Some(&dir.join("fonts")),
            media_prefix: "media",
        },
    )
}

fn sample_pptx() -> Vec<u8> {
    let mut buf = Vec::new();
    {
        let mut zip = ZipWriter::new(Cursor::new(&mut buf));
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        let add = |zip: &mut ZipWriter<Cursor<&mut Vec<u8>>>, name: &str, data: &[u8]| {
            zip.start_file(name, opts).unwrap();
            zip.write_all(data).unwrap();
        };

        add(
            &mut zip,
            "ppt/presentation.xml",
            br#"<p:presentation xmlns:p="p" xmlns:r="r">
              <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
              <p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#,
        );
        add(
            &mut zip,
            "ppt/_rels/presentation.xml.rels",
            br#"<Relationships xmlns="rel"><Relationship Id="rId1"
              Type="http://x/slide" Target="slides/slide1.xml"/></Relationships>"#,
        );

        // Theme with scheme colors, dk1 set through sysClr, and a font scheme.
        add(
            &mut zip,
            "ppt/theme/theme1.xml",
            br#"<a:theme xmlns:a="a"><a:themeElements>
              <a:clrScheme name="x">
                <a:dk1><a:sysClr val="windowText" lastClr="1F1F1F"/></a:dk1>
                <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
                <a:dk2><a:srgbClr val="333333"/></a:dk2>
                <a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>
                <a:accent1><a:srgbClr val="4472C4"/></a:accent1>
                <a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
                <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
                <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
                <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
                <a:accent6><a:srgbClr val="70AD47"/></a:accent6>
                <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
                <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
              </a:clrScheme>
              <a:fontScheme name="x">
                <a:majorFont><a:latin typeface="Georgia"/></a:majorFont>
                <a:minorFont><a:latin typeface="Verdana"/></a:minorFont>
              </a:fontScheme>
            </a:themeElements></a:theme>"#,
        );

        // Master with clrMap, txStyles and one placeholder geometry. Title is
        // 40pt tx1 and body is 18pt.
        add(
            &mut zip,
            "ppt/slideMasters/slideMaster1.xml",
            br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
              <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1"
                accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5"
                accent6="accent6" hlink="hlink" folHlink="folHlink"/>
              <p:cSld><p:spTree>
                <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
                  <p:spPr><a:xfrm><a:off x="838200" y="365125"/>
                    <a:ext cx="10515600" cy="1325563"/></a:xfrm></p:spPr></p:sp>
              </p:spTree></p:cSld>
              <p:txStyles>
                <p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4000">
                  <a:solidFill><a:schemeClr val="tx1"/></a:solidFill>
                  <a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>
                <p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle>
                <p:otherStyle/>
              </p:txStyles></p:sldMaster>"#,
        );
        add(
            &mut zip,
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
            br#"<Relationships xmlns="rel"><Relationship Id="rId1"
              Type="http://x/theme" Target="../theme/theme1.xml"/></Relationships>"#,
        );

        // Layout that points to the master.
        add(
            &mut zip,
            "ppt/slideLayouts/slideLayout1.xml",
            br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sldLayout>"#,
        );
        add(
            &mut zip,
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            br#"<Relationships xmlns="rel"><Relationship Id="rId1"
              Type="http://x/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#,
        );

        // Slide with a title placeholder that has no geometry or size and so
        // inherits them, a body with mixed runs, an ellipse filled with the
        // accent1 scheme color and a grouped rectangle.
        add(
            &mut zip,
            "ppt/slides/slide1.xml",
            br#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld>
              <p:bg><p:bgPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:bgPr></p:bg>
              <p:spTree>
                <p:sp>
                  <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
                  <p:spPr/>
                  <p:txBody><a:bodyPr anchor="ctr"/><a:p><a:r><a:t>Welcome</a:t></a:r></a:p></p:txBody>
                </p:sp>
                <p:sp>
                  <p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
                  <p:spPr><a:xfrm><a:off x="838200" y="2000000"/>
                    <a:ext cx="10515600" cy="2000000"/></a:xfrm></p:spPr>
                  <p:txBody><a:p>
                    <a:r><a:t>Give thanks to </a:t></a:r>
                    <a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="D4AF37"/></a:solidFill></a:rPr><a:t>the LORD</a:t></a:r>
                  </a:p></p:txBody>
                </p:sp>
                <p:sp>
                  <p:spPr><a:xfrm><a:off x="914400" y="4572000"/>
                    <a:ext cx="1828800" cy="1828800"/></a:xfrm>
                    <a:prstGeom prst="ellipse"/>
                    <a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr>
                  <p:txBody><a:p/></p:txBody>
                </p:sp>
                <p:grpSp>
                  <p:grpSpPr><a:xfrm><a:off x="6000000" y="4000000"/><a:ext cx="2000000" cy="1000000"/>
                    <a:chOff x="0" y="0"/><a:chExt cx="2000000" cy="1000000"/></a:xfrm></p:grpSpPr>
                  <p:sp>
                    <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="1000000"/></a:xfrm>
                      <a:prstGeom prst="rect"/>
                      <a:solidFill><a:srgbClr val="00B050"/></a:solidFill></p:spPr>
                    <p:txBody><a:p/></p:txBody>
                  </p:sp>
                </p:grpSp>
              </p:spTree></p:cSld></p:sld>"#,
        );
        add(
            &mut zip,
            "ppt/slides/_rels/slide1.xml.rels",
            br#"<Relationships xmlns="rel"><Relationship Id="rId1"
              Type="http://x/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#,
        );

        zip.finish().unwrap();
    }
    buf
}

/// Build a minimal valid single-slide `.pptx` ZIP from raw XML strings.
/// A one-slide deck. `parts` replaces the default part of the same name or adds a new one.
fn pptx_with(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut all: Vec<(&str, &[u8])> = vec![
        ("ppt/presentation.xml", br#"<p:presentation xmlns:p="p" xmlns:r="r">
              <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
              <p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#),
        ("ppt/_rels/presentation.xml.rels", br#"<Relationships xmlns="rel"><Relationship Id="rId1"
              Type="http://x/slide" Target="slides/slide1.xml"/></Relationships>"#),
        ("ppt/theme/theme1.xml", br#"<a:theme xmlns:a="a"><a:themeElements><a:clrScheme name="x">
              <a:dk1><a:srgbClr val="111111"/></a:dk1>
              <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
              <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
            </a:clrScheme></a:themeElements></a:theme>"#),
        ("ppt/slideMasters/slideMaster1.xml", br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
              <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
              <p:cSld><p:spTree>
                <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
                  <p:spPr><a:xfrm><a:off x="635000" y="1270000"/><a:ext cx="6350000" cy="1270000"/></a:xfrm></p:spPr></p:sp>
              </p:spTree></p:cSld></p:sldMaster>"#),
        ("ppt/slideMasters/_rels/slideMaster1.xml.rels", br#"<Relationships xmlns="rel"><Relationship Id="rId1"
              Type="http://x/theme" Target="../theme/theme1.xml"/></Relationships>"#),
        ("ppt/slideLayouts/slideLayout1.xml", br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sldLayout>"#),
        ("ppt/slideLayouts/_rels/slideLayout1.xml.rels", br#"<Relationships xmlns="rel"><Relationship Id="rId1"
              Type="http://x/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#),
        ("ppt/slides/slide1.xml", br#"<p:sld xmlns:p="p"><p:cSld><p:spTree/></p:cSld></p:sld>"#),
        (
            "ppt/slides/_rels/slide1.xml.rels",
            br#"<Relationships xmlns="rel"><Relationship Id="rIdL"
              Type="http://x/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#,
        ),
    ];
    for &(name, data) in parts {
        match all.iter_mut().find(|(n, _)| *n == name) {
            Some(slot) => slot.1 = data,
            None => all.push((name, data)),
        }
    }
    let mut buf = Vec::new();
    {
        let mut zip = ZipWriter::new(Cursor::new(&mut buf));
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, data) in all {
            zip.start_file(name, opts).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }
    buf
}

fn single_slide_pptx(
    slide_xml: &[u8],
    slide_rels: Option<&[u8]>,
    media: &[(&str, &[u8])],
) -> Vec<u8> {
    let mut parts: Vec<(&str, &[u8])> = vec![("ppt/slides/slide1.xml", slide_xml)];
    if let Some(rels) = slide_rels {
        parts.push(("ppt/slides/_rels/slide1.xml.rels", rels));
    }
    parts.extend_from_slice(media);
    pptx_with(&parts)
}

const LAYOUT_RELS: &[u8] = br#"<Relationships xmlns="rel">
  <Relationship Id="rId1" Type="http://x/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
  <Relationship Id="rIdBadge" Type="http://x/image" Target="../media/badge.png"/></Relationships>"#;

/// A layout like Gamma's: a full-slide colour block and a badge picture
/// drawn on the layout, a title placeholder and a hidden shape.
const DECOR_LAYOUT: &[u8] = br#"<p:sldLayout xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>
  <p:sp><p:nvSpPr><p:cNvPr id="2" name="Block"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/></a:xfrm><a:prstGeom prst="rect"/>
    <a:solidFill><a:srgbClr val="23403B"/></a:solidFill></p:spPr></p:sp>
  <p:pic><p:nvPicPr><p:cNvPr id="3" name="Badge"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
    <p:blipFill><a:blip r:embed="rIdBadge"/></p:blipFill>
    <p:spPr><a:xfrm><a:off x="100" y="100"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr></p:pic>
  <p:sp><p:nvSpPr><p:cNvPr id="4" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm>
    <a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>
  <p:sp><p:nvSpPr><p:cNvPr id="5" name="Gone" hidden="1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/>
    <a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></p:spPr></p:sp>
</p:spTree></p:cSld></p:sldLayout>"#;

const DECOR_MASTER: &[u8] = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
  <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Rule"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="0" y="6000000"/><a:ext cx="12192000" cy="63500"/></a:xfrm><a:prstGeom prst="rect"/>
      <a:solidFill><a:srgbClr val="ABCDEF"/></a:solidFill></p:spPr></p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="635000" y="1270000"/><a:ext cx="6350000" cy="1270000"/></a:xfrm></p:spPr></p:sp>
  </p:spTree></p:cSld></p:sldMaster>"#;

fn decor_slide(show_master_sp: &str) -> String {
    format!(
        r#"<p:sld xmlns:p="p" xmlns:a="a" {show_master_sp}><p:cSld><p:spTree>
          <p:sp><p:spPr><a:xfrm><a:off x="635000" y="635000"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:p><a:r><a:t>Protect life</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>"#
    )
}

fn els(deck: &Value, slide: usize) -> &Vec<Value> {
    deck["slides"][slide]["elements"].as_array().unwrap()
}

fn texts(deck: &Value) -> Vec<&Value> {
    els(deck, 0).iter().filter(|e| e["type"] == "text").collect()
}

fn text_of<'a>(deck: &'a Value, start: &str) -> &'a Value {
    texts(deck)
        .into_iter()
        .find(|t| t["text"].as_str().is_some_and(|s| s.starts_with(start)))
        .unwrap_or_else(|| panic!("no text starting {start}: {deck:#}"))
}

fn near(v: &Value, want: f64) {
    let got = v.as_f64().unwrap_or(f64::NAN);
    assert!((got - want).abs() < 0.2, "{got} != {want}");
}

/// Each element of the first slide as a short label, back to front.
fn layers(deck: &Value) -> Vec<String> {
    let mut v: Vec<&Value> = els(deck, 0).iter().collect();
    v.sort_by(|a, b| a["zIndex"].as_f64().partial_cmp(&b["zIndex"].as_f64()).unwrap());
    v.iter()
        .map(|e| match e["type"].as_str().unwrap() {
            "text" => format!("text {}", e["text"].as_str().unwrap()),
            "image" => "image".to_string(),
            "shape" => format!("shape {}", e["fill"].as_str().unwrap_or("")),
            t => t.to_string(),
        })
        .collect()
}

fn parts_deck(master: &[u8], layout: &[u8], slide: &[u8]) -> Value {
    conv(&pptx_with(&[
        ("ppt/slideMasters/slideMaster1.xml", master),
        ("ppt/slideLayouts/slideLayout1.xml", layout),
        ("ppt/slides/slide1.xml", slide),
    ]))
    .unwrap()
}

const EMPTY_LAYOUT: &[u8] =
    br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sldLayout>"#;

#[test]
fn each_import_gets_its_own_ids() {
    let (a, b) = (conv(&sample_pptx()).unwrap(), conv(&sample_pptx()).unwrap());
    assert_ne!(a["id"], b["id"]);
    assert_ne!(a["slides"][0]["id"], b["slides"][0]["id"]);
    let ea = a["slides"][0]["elements"][0]["id"].as_str().unwrap();
    let eb = b["slides"][0]["elements"][0]["id"].as_str().unwrap();
    assert_ne!(ea, eb);
}

#[test]
fn slide_count_size_and_scheme_background() {
    let deck = conv(&sample_pptx()).unwrap();
    assert_eq!(deck["slides"].as_array().unwrap().len(), 1);
    assert_eq!(deck["size"]["w"], 1920);
    assert_eq!(deck["slides"][0]["background"]["color"], "#4472c4");
}

#[test]
fn title_inherits_master_and_theme() {
    let deck = conv(&sample_pptx()).unwrap();
    let t = text_of(&deck, "Welcome");
    assert_eq!(t["fontSize"], 80);
    assert_eq!(t["fontFamily"], "Georgia");
    assert_eq!(t["color"], "#1f1f1f");
    assert_eq!(t["align"], "center");
    assert_eq!(t["vAlign"], "middle");
    assert_eq!(t["x"], 132);
}

#[test]
fn body_preserves_mixed_runs() {
    let deck = conv(&sample_pptx()).unwrap();
    let body = text_of(&deck, "Give thanks");
    let runs = body["paragraphs"][0]["runs"].as_array().unwrap();
    assert_eq!(body["paragraphs"].as_array().unwrap().len(), 1);
    assert_eq!(runs.len(), 2);
    assert!(runs[0].get("color").is_none());
    assert_eq!(runs[1]["text"], "the LORD");
    assert_eq!(runs[1]["color"], "#d4af37");
    assert_eq!(runs[1]["fontWeight"], 700);
    assert_eq!(body["text"], "Give thanks to the LORD");
}

#[test]
fn scheme_fill_and_grouped_shape() {
    let deck = conv(&sample_pptx()).unwrap();
    let shapes: Vec<&Value> = els(&deck, 0).iter().filter(|e| e["type"] == "shape").collect();
    let ellipse = shapes.iter().find(|s| s["shape"] == "ellipse").unwrap();
    assert_eq!(ellipse["fill"], "#4472c4");
    let rect = shapes.iter().find(|s| s["shape"] == "rect").unwrap();
    assert_eq!(rect["fill"], "#00b050");
    near(&rect["x"], 945.0);
}

#[test]
fn color_modifiers_lummod_lumoff() {
    let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/>
      <a:solidFill><a:schemeClr val="accent1"><a:lumMod val="50000"/></a:schemeClr></a:solidFill></p:spPr></p:sp>
    </p:spTree></p:cSld></p:sld>"#;
    let deck = conv(&single_slide_pptx(slide, None, &[])).unwrap();
    let fill = els(&deck, 0)[0]["fill"].as_str().unwrap().to_string();
    assert_ne!(fill, "#2563eb");
    let r = u8::from_str_radix(&fill[1..3], 16).unwrap();
    assert!(r < 0x25, "{fill}");
}

#[test]
fn resolve_rel_handles_parent_dirs() {
    use crate::pkg::resolve_rel;
    assert_eq!(resolve_rel("ppt", "slides/slide1.xml"), "ppt/slides/slide1.xml");
    assert_eq!(resolve_rel("ppt/slides", "../media/i.png"), "ppt/media/i.png");
    assert_eq!(resolve_rel("ppt", "/ppt/slides/slide1.xml"), "ppt/slides/slide1.xml");
    assert_eq!(resolve_rel("ppt/slides", "/ppt/media/i.png"), "ppt/media/i.png");
    assert_eq!(resolve_rel("ppt/slides", "\\ppt\\media\\i.png"), "ppt/media/i.png");
}

#[test]
fn empty_zip_is_an_error() {
    let mut buf = Vec::new();
    ZipWriter::new(Cursor::new(&mut buf)).finish().unwrap();
    assert!(conv(&buf).is_err());
}

#[test]
fn filled_shape_with_text_style_refs_and_clrmap_override() {
    let bytes = single_slide_pptx(
        br#"<p:sld xmlns:p="p" xmlns:a="a">
          <p:clrMapOvr><a:overrideClrMapping bg1="dk1" tx1="lt1" accent1="accent1"/></p:clrMapOvr>
          <p:cSld>
            <p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></p:bgPr></p:bg>
            <p:spTree>
              <p:sp>
                <p:spPr>
                  <a:xfrm><a:off x="635000" y="635000"/><a:ext cx="3175000" cy="635000"/></a:xfrm>
                  <a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 50000"/></a:avLst></a:prstGeom>
                  <a:solidFill><a:srgbClr val="FFC23C"/></a:solidFill>
                </p:spPr>
                <p:txBody><a:p><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="1F1A3D"/></a:solidFill></a:rPr><a:t>PILL</a:t></a:r></a:p></p:txBody>
              </p:sp>
              <p:sp>
                <p:spPr><a:xfrm><a:off x="635000" y="2000000"/><a:ext cx="2540000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>
                <p:style>
                  <a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef>
                  <a:fontRef idx="minor"><a:schemeClr val="tx1"/></a:fontRef>
                </p:style>
                <p:txBody><a:p><a:r><a:t>Styled Card</a:t></a:r></a:p></p:txBody>
              </p:sp>
            </p:spTree>
          </p:cSld></p:sld>"#,
        None,
        &[],
    );
    let deck = conv(&bytes).unwrap();
    assert_eq!(deck["slides"][0]["background"]["color"], "#111111");
    let all = els(&deck, 0);
    assert_eq!(all.len(), 2, "{deck:#}");
    // The crate keeps a filled shape's text inside the shape.
    let pill = all.iter().find(|e| e["fill"] == "#ffc23c").unwrap_or_else(|| panic!("{deck:#}"));
    assert_eq!(pill["text"]["text"], "PILL");
    near(&pill["radius"], 50.0);
    let card = all.iter().find(|e| e["fill"] == "#2563eb").unwrap();
    assert_eq!(card["shape"], "rect");
    assert_eq!(card["text"]["text"], "Styled Card");
    assert_eq!(card["text"]["color"], "#ffffff");
}

#[test]
fn table_graphic_frame_flattens_cells_and_spans() {
    let bytes = single_slide_pptx(
        br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
          <p:graphicFrame>
            <p:xfrm><a:off x="635000" y="1270000"/><a:ext cx="6350000" cy="1270000"/></p:xfrm>
            <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
              <a:tbl>
                <a:tblGrid><a:gridCol w="3175000"/><a:gridCol w="3175000"/></a:tblGrid>
                <a:tr h="635000">
                  <a:tc gridSpan="2">
                    <a:txBody><a:p><a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Schedule</a:t></a:r></a:p></a:txBody>
                    <a:tcPr anchor="ctr"><a:solidFill><a:srgbClr val="0F3D2E"/></a:solidFill></a:tcPr>
                  </a:tc>
                  <a:tc hMerge="1"><a:txBody><a:p/></a:txBody><a:tcPr/></a:tc>
                </a:tr>
                <a:tr h="635000">
                  <a:tc><a:txBody><a:p><a:r><a:t>9:00</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
                  <a:tc><a:txBody><a:p><a:r><a:t>Worship</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
                </a:tr>
              </a:tbl>
            </a:graphicData></a:graphic>
          </p:graphicFrame>
        </p:spTree></p:cSld></p:sld>"#,
        None,
        &[],
    );
    let deck = conv(&bytes).unwrap();
    let table = els(&deck, 0).iter().find(|e| e["type"] == "table").expect("a table element");
    let s = table.to_string();
    assert!(s.contains("Schedule") && s.contains("9:00") && s.contains("Worship"), "{s}");
    assert!(s.contains("#0f3d2e"), "{s}");
    assert!(s.contains("middle"), "{s}");
}

#[test]
fn google_libreoffice_keynote_quirks_and_hidden_slide() {
    let bytes = single_slide_pptx(
        br#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r" xmlns:mc="mc" show="0">
          <p:cSld><p:spTree>
            <p:sp>
              <p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
              <p:spPr/>
              <p:txBody><a:p>
                <a:r><a:rPr b="true" i="true"><a:solidFill><a:prstClr val="white"/></a:solidFill></a:rPr><a:t>A</a:t></a:r>
                <a:tab/>
                <a:r><a:rPr><a:solidFill><a:scrgbClr r="100000" g="50000" b="0"/></a:solidFill></a:rPr><a:t>B</a:t></a:r>
              </a:p></p:txBody>
            </p:sp>
            <p:sp>
              <p:spPr>
                <a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm>
                <a:blipFill><a:blip r:embed="rImg"/></a:blipFill>
              </p:spPr>
            </p:sp>
            <mc:AlternateContent>
              <mc:Choice Requires="p14"><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>Choice</a:t></a:r></a:p></p:txBody></p:sp></mc:Choice>
              <mc:Fallback><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>Fallback</a:t></a:r></a:p></p:txBody></p:sp></mc:Fallback>
            </mc:AlternateContent>
          </p:spTree></p:cSld></p:sld>"#,
        Some(
            br#"<Relationships xmlns="rel">
              <Relationship Id="rIdL" Type="http://x/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
              <Relationship Id="rImg" Type="http://x/image" Target="../media/photo.png"/>
            </Relationships>"#,
        ),
        &[("ppt/media/photo.png", &crate::tests::png())],
    );
    let deck = conv(&bytes).unwrap();
    assert_eq!(deck["slides"][0]["hidden"], true);
    let body = text_of(&deck, "A");
    assert_eq!(body["fontWeight"], 700);
    assert_eq!(body["italic"], true);
    assert_eq!(body["color"], "#ffffff");
    near(&body["x"], 100.0);
    assert!(body["text"].as_str().unwrap().contains("    B"), "{body}");
    let b = body["paragraphs"][0]["runs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["text"] == "B")
        .unwrap();
    // The crate applies the sRGB curve to scRGB, so 50% is #bc rather than #80.
    assert_eq!(b["color"], "#ffbc00");
    let img = els(&deck, 0).iter().any(|e| {
        e["type"] == "image" || e["imageFill"].is_object() || e.to_string().contains("media/")
    });
    assert!(img, "picture-filled shape should keep its picture: {deck:#}");
    // The crate takes mc:Choice, as PowerPoint does for p14. Main took the Fallback.
    assert!(texts(&deck).iter().any(|t| t["text"] == "Choice"));
    assert!(!texts(&deck).iter().any(|t| t["text"] == "Fallback"));
}

/// A zip of `parts` in order, stored without compression.
fn zip_of(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut buf = Vec::new();
    {
        let mut zip = ZipWriter::new(Cursor::new(&mut buf));
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, data) in parts {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }
    buf
}

#[test]
fn root_relative_rels_bom_bgref_and_zero_stroke() {
    // OpenXML SDK / Walnut-style package: UTF-8 BOM on .rels and leading-slash targets.
    let png = crate::tests::png();
    let buf = zip_of(&[
        (
            "_rels/.rels",
            b"\xEF\xBB\xBF<?xml version=\"1.0\" encoding=\"utf-8\"?><Relationships xmlns=\"rel\">\
              <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"/deck/pres.xml\"/>\
              </Relationships>",
        ),
        (
            "deck/pres.xml",
            br#"<?xml version="1.0" encoding="utf-8"?><p:presentation xmlns:p="p" xmlns:r="r">
              <p:sldIdLst><p:sldId id="256" r:id="Rslide1"/></p:sldIdLst>
              <p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#,
        ),
        (
            "deck/_rels/pres.xml.rels",
            b"\xEF\xBB\xBF<?xml version=\"1.0\" encoding=\"utf-8\"?><Relationships xmlns=\"rel\">\
              <Relationship Id=\"Rext\" Type=\"http://x/slide\" Target=\"https://example.com\" TargetMode=\"External\"/>\
              <Relationship Id=\"Rslide1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide\" Target=\"/deck/slides/slide1.xml\"/>\
              </Relationships>",
        ),
        (
            "deck/theme/theme1.xml",
            br#"<a:theme xmlns:a="a"><a:themeElements>
              <a:clrScheme name="x">
                <a:dk1><a:srgbClr val="111E37"/></a:dk1>
                <a:lt1><a:srgbClr val="F5F7FC"/></a:lt1>
              </a:clrScheme>
              <a:fontScheme name="x">
                <a:majorFont><a:latin typeface="Aptos"/></a:majorFont>
                <a:minorFont><a:latin typeface="Aptos"/></a:minorFont>
              </a:fontScheme>
            </a:themeElements></a:theme>"#,
        ),
        (
            "deck/slideMasters/slideMaster1.xml",
            br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
              <p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree/></p:cSld>
              <p:clrMap bg1="lt1" tx1="dk1"/>
            </p:sldMaster>"#,
        ),
        (
            "deck/slideMasters/_rels/slideMaster1.xml.rels",
            b"\xEF\xBB\xBF<Relationships xmlns=\"rel\">\
              <Relationship Id=\"Rth\" Type=\"http://x/theme\" Target=\"/deck/theme/theme1.xml\"/>\
              </Relationships>",
        ),
        (
            "deck/slideLayouts/slideLayout1.xml",
            br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sldLayout>"#,
        ),
        (
            "deck/slideLayouts/_rels/slideLayout1.xml.rels",
            b"\xEF\xBB\xBF<Relationships xmlns=\"rel\">\
              <Relationship Id=\"Rm\" Type=\"http://x/slideMaster\" Target=\"/deck/slideMasters/slideMaster1.xml\"/>\
              </Relationships>",
        ),
        ("deck/media/my image.png", &png),
        (
            "deck/slides/_rels/slide1.xml.rels",
            b"\xEF\xBB\xBF<Relationships xmlns=\"rel\">\
              <Relationship Id=\"Rl\" Type=\"http://x/slideLayout\" Target=\"/deck/slideLayouts/slideLayout1.xml\"/>\
              <Relationship Id=\"Rimg\" Type=\"http://x/image\" Target=\"/deck/media/my%20image.png\"/>\
              </Relationships>",
        ),
        (
            "deck/slides/slide1.xml",
            br#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>
              <p:pic>
                <p:blipFill><a:blip r:embed="Rimg"/></p:blipFill>
                <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6000000" cy="6000000"/></a:xfrm></p:spPr>
              </p:pic>
              <p:sp>
                <p:spPr>
                  <a:xfrm><a:off x="685800" y="6286500"/><a:ext cx="10820400" cy="19050"/></a:xfrm>
                  <a:prstGeom prst="rect"/>
                  <a:solidFill><a:srgbClr val="D5DEEE"/></a:solidFill>
                  <a:ln w="0"><a:noFill/></a:ln>
                </p:spPr>
              </p:sp>
              <p:sp>
                <p:spPr><a:xfrm><a:off x="1000000" y="6400000"/><a:ext cx="500000" cy="300000"/></a:xfrm></p:spPr>
                <p:txBody><a:p><a:fld type="slidenum"><a:t>01</a:t></a:fld></a:p></p:txBody>
              </p:sp>
            </p:spTree></p:cSld></p:sld>"#,
        ),
    ]);
    let deck = conv(&buf).unwrap();
    assert_eq!(deck["slides"].as_array().unwrap().len(), 1);
    assert_eq!(deck["slides"][0]["background"]["color"], "#f5f7fc");
    let img = els(&deck, 0)
        .iter()
        .find(|e| e["type"] == "image")
        .expect("image should resolve from root-relative percent-encoded target");
    assert!(img["src"].as_str().unwrap().starts_with("media/"), "{img}");
    assert!(
        std::path::Path::new(img["src"].as_str().unwrap())
            .extension()
            .is_some_and(|e| e == "png"),
        "{img}"
    );
    let shape = els(&deck, 0)
        .iter()
        .find(|e| e["type"] == "shape")
        .expect("solid rect should exist");
    assert_eq!(shape["fill"], "#d5deee");
    assert_eq!(shape["strokeWidth"].as_f64().unwrap_or(0.0), 0.0, "{shape}");
    // The crate writes the slide number itself, as PowerPoint shows it.
    assert!(texts(&deck).iter().any(|t| t["text"] == "1" || t["text"] == "01"), "{deck:#}");
}

#[test]
fn strict_ooxml_default_namespace_4x3_and_unsupported_media() {
    // Default-namespace XML (no `p:` prefix), a custom `rel:` prefix, the Strict OOXML URI and a 4:3 size.
    let buf = zip_of(&[
        (
            "ppt/presentation.xml",
            br#"<presentation xmlns="http://purl.oclc.org/ooxml/presentationml/main"
                xmlns:rel="http://purl.oclc.org/ooxml/officeDocument/relationships">
              <sldIdLst>
                <sldId id="256" rel:id="rId1"/>
                <sldId id="257" rel:id="rIdMissing"/>
              </sldIdLst>
              <sldSz cx="9144000" cy="6858000"/></presentation>"#,
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
              <Relationship Id="rId1" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/slide" Target="slides/slide1.xml"/>
            </Relationships>"#,
        ),
        (
            "ppt/slides/slide1.xml",
            br#"<sld xmlns="http://purl.oclc.org/ooxml/presentationml/main"
                xmlns:dml="http://purl.oclc.org/ooxml/drawingml/main"
                xmlns:rel="http://purl.oclc.org/ooxml/officeDocument/relationships">
              <cSld><spTree>
                <pic>
                  <blipFill><dml:blip rel:embed="rEmf"/></blipFill>
                  <spPr><dml:xfrm><dml:off x="0" y="0"/><dml:ext cx="9144000" cy="6858000"/></dml:xfrm></spPr>
                </pic>
                <sp>
                  <spPr><dml:xfrm><dml:off x="4572000" y="3429000"/><dml:ext cx="4572000" cy="3429000"/></dml:xfrm></spPr>
                  <txBody><dml:p><dml:r><dml:rPr sz="2400"/><dml:t>Strict 4:3</dml:t></dml:r></dml:p></txBody>
                </sp>
              </spTree></cSld></sld>"#,
        ),
        (
            "ppt/slides/_rels/slide1.xml.rels",
            br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
              <Relationship Id="rEmf" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/image" Target="../media/vector.emf"/>
            </Relationships>"#,
        ),
        ("ppt/media/vector.emf", b"not-a-web-image"),
    ]);
    let deck = conv(&buf).unwrap();
    assert_eq!(deck["slides"].as_array().unwrap().len(), 1);
    let t = text_of(&deck, "Strict 4:3");
    // A 4:3 deck keeps its shape at 1440 by 1080, so screens can bar it like PowerPoint.
    assert_eq!(deck["size"], serde_json::json!({"w": 1440, "h": 1080}));
    near(&t["x"], 720.0);
    near(&t["y"], 540.0);
    near(&t["fontSize"], 48.0);
    let has_picture = els(&deck, 0)
        .iter()
        .any(|e| e["type"] == "image" && e["src"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(!has_picture, "a broken .emf should be dropped without failing the import: {deck:#}");
}

fn decor_deck(master: &[u8], layout: &[u8], slide: &[u8]) -> Value {
    let png = crate::tests::png();
    conv(&pptx_with(&[
        ("ppt/slideMasters/slideMaster1.xml", master),
        ("ppt/slideLayouts/slideLayout1.xml", layout),
        ("ppt/slideLayouts/_rels/slideLayout1.xml.rels", LAYOUT_RELS),
        ("ppt/media/badge.png", &png),
        ("ppt/slides/slide1.xml", slide),
    ]))
    .unwrap()
}

#[test]
fn layout_and_master_shapes_sit_behind_the_slide() {
    let deck = decor_deck(DECOR_MASTER, DECOR_LAYOUT, decor_slide("").as_bytes());
    assert_eq!(
        layers(&deck),
        ["shape #abcdef", "shape #23403b", "image", "text Protect life"]
    );
    let decor: Vec<&Value> = els(&deck, 0).iter().filter(|e| e["role"] == "decor").collect();
    assert_eq!(decor.len(), 3, "master and layout parts are marked as decor: {deck:#}");
}

#[test]
fn decor_main_could_not_draw_now_comes_through() {
    // Main left custom outlines, triangles and chevrons out. The crate draws
    // presets and custom paths, so they stay, back to front, behind the slide.
    let shape = |geom: &str, color: &str| {
        format!(
            r#"<p:sp><p:nvSpPr><p:cNvPr id="4" name="D"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="6858000"/></a:xfrm>{geom}
            <a:solidFill><a:srgbClr val="{color}"/></a:solidFill></p:spPr></p:sp>"#
        )
    };
    let tree = [
        shape("<a:custGeom><a:pathLst/></a:custGeom>", "111111"),
        shape(r#"<a:prstGeom prst="triangle"/>"#, "222222"),
        format!(
            "<p:grpSp><p:grpSpPr/>{}</p:grpSp>",
            shape(r#"<a:prstGeom prst="chevron"/>"#, "333333")
        ),
        shape(r#"<a:prstGeom prst="ellipse"/>"#, "444444"),
    ]
    .concat();
    let master = String::from_utf8(DECOR_MASTER.to_vec())
        .unwrap()
        .replacen("<p:cSld><p:spTree>", &format!("<p:cSld><p:spTree>{tree}"), 1);
    let deck = decor_deck(master.as_bytes(), DECOR_LAYOUT, decor_slide("").as_bytes());
    assert_eq!(
        layers(&deck),
        [
            "shape #222222",
            "shape #333333",
            "shape #444444",
            "shape #abcdef",
            "shape #23403b",
            "image",
            "text Protect life"
        ],
        "an empty custom outline draws nothing and is dropped"
    );
}

#[test]
fn show_master_sp_off_hides_the_parts_above() {
    let deck = decor_deck(DECOR_MASTER, DECOR_LAYOUT, decor_slide(r#"showMasterSp="0""#).as_bytes());
    assert_eq!(layers(&deck), ["text Protect life"]);

    let layout_off = String::from_utf8(DECOR_LAYOUT.to_vec())
        .unwrap()
        .replacen("<p:sldLayout ", r#"<p:sldLayout showMasterSp="0" "#, 1);
    let deck = decor_deck(DECOR_MASTER, layout_off.as_bytes(), decor_slide("").as_bytes());
    assert_eq!(layers(&deck), ["shape #23403b", "image", "text Protect life"]);
}

/// The line height a text box reads with: its first paragraph's own value, else the box's.
fn line_height(t: &Value) -> f64 {
    t["paragraphs"][0]["lineHeight"]
        .as_f64()
        .or_else(|| t["lineHeight"].as_f64())
        .unwrap_or_else(|| panic!("no line height: {t}"))
}

#[test]
fn line_spacing_follows_the_paragraph_list_style_and_master() {
    let master = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
      <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
      <p:cSld><p:spTree/></p:cSld>
      <p:txStyles><p:titleStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="90000"/></a:lnSpc></a:lvl1pPr></p:titleStyle></p:txStyles>
    </p:sldMaster>"#;
    let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
        <p:txBody><a:p><a:pPr><a:lnSpc><a:spcPct val="85000"/></a:lnSpc></a:pPr><a:r><a:t>Pct</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
        <p:txBody><a:lstStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="150%"/></a:lnSpc></a:lvl1pPr></a:lstStyle>
        <a:p><a:r><a:t>Strict</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
        <p:txBody><a:p><a:pPr><a:lnSpc><a:spcPts val="3600"/></a:lnSpc></a:pPr><a:r><a:rPr sz="3600"/><a:t>Points</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="9" name="T"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
        <p:txBody><a:p><a:r><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
        <p:txBody><a:p><a:r><a:t>Plain</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sld>"#;
    let deck = parts_deck(master, EMPTY_LAYOUT, slide);
    let lh = |text: &str| line_height(text_of(&deck, text));
    assert!((lh("Pct") - 1.02).abs() < 1e-6, "{}", lh("Pct"));
    assert!((lh("Strict") - 1.8).abs() < 1e-6, "{}", lh("Strict"));
    assert!((lh("Title") - 1.08).abs() < 1e-6, "{}", lh("Title"));
    assert!((lh("Plain") - 1.2).abs() < 1e-6, "{}", lh("Plain"));
    // Exact spacing stays exact: 36 pt lines are 72 px at 1080 high.
    let points = text_of(&deck, "Points");
    assert_eq!(points["paragraphs"][0]["lineHeight"]["px"], 72, "{points}");
}

#[test]
fn line_breaks_take_the_size_of_the_text_around_them() {
    let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
        <p:txBody><a:p>
          <a:r><a:rPr sz="2100"><a:latin typeface="Segoe UI"/></a:rPr><a:t>One</a:t></a:r>
          <a:br><a:rPr sz="2100"><a:latin typeface="Segoe UI"/></a:rPr></a:br>
          <a:r><a:rPr sz="2100"><a:latin typeface="Segoe UI"/></a:rPr><a:t>Two</a:t></a:r>
          <a:br/><a:tab/>
          <a:r><a:rPr sz="2100"><a:latin typeface="Segoe UI"/></a:rPr><a:t>Three</a:t></a:r>
        </a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sld>"#;
    let deck = conv(&single_slide_pptx(slide, None, &[])).unwrap();
    let t = texts(&deck)[0];
    assert_eq!(t["fontSize"], 42);
    let runs = t["paragraphs"][0]["runs"].as_array().unwrap();
    assert_eq!(runs.len(), 6, "{t}");
    for r in runs {
        assert!(
            r.get("fontSize").is_none() && r.get("fontFamily").is_none(),
            "{r} has its own size or font"
        );
    }
}

#[test]
fn placeholders_take_spacing_from_the_layout_then_the_master() {
    let master = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
      <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
      <p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:lstStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="110000"/></a:lnSpc></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>
      </p:spTree></p:cSld>
      <p:txStyles><p:titleStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="90000"/></a:lnSpc></a:lvl1pPr></p:titleStyle></p:txStyles>
    </p:sldMaster>"#;
    let layout = br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
        <p:txBody><a:lstStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="80000"/></a:lnSpc></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sldLayout>"#;
    let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/>
        <p:txBody><a:p><a:r><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>
        <p:txBody><a:p><a:r><a:t>Body</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/>
        <p:txBody><a:lstStyle><a:lvl1pPr><a:lnSpc><a:spcPct val="100000"/></a:lnSpc></a:lvl1pPr></a:lstStyle>
        <a:p><a:r><a:t>Own</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sld>"#;
    let deck = parts_deck(master, layout, slide);
    let lh = |text: &str| line_height(text_of(&deck, text));
    assert!((lh("Title") - 0.96).abs() < 1e-6, "layout title wins over the master: {}", lh("Title"));
    assert!((lh("Body") - 1.32).abs() < 1e-6, "the master's body placeholder: {}", lh("Body"));
    assert!((lh("Own") - 1.2).abs() < 1e-6, "the slide's own list style wins: {}", lh("Own"));
    let title = text_of(&deck, "Title");
    near(&title["w"], 1000.0);
    near(&title["h"], 100.0);
}

#[test]
fn all_caps_text_is_written_in_capitals() {
    let master = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
      <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
      <p:cSld><p:spTree/></p:cSld>
      <p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr cap="all"/></a:lvl1pPr></p:titleStyle></p:txStyles>
    </p:sldMaster>"#;
    let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/>
        <p:txBody><a:p><a:r><a:t>Sermon </a:t></a:r><a:r><a:rPr cap="none"/><a:t>notes</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
        <p:txBody><a:p><a:r><a:rPr cap="all"/><a:t>Text: </a:t></a:r><a:r><a:rPr cap="small"/><a:t>Psalms</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sld>"#;
    let deck = parts_deck(master, EMPTY_LAYOUT, slide);
    let all: Vec<&str> = texts(&deck).iter().filter_map(|t| t["text"].as_str()).collect();
    assert!(all.contains(&"SERMON notes"), "{all:?}");
    assert!(all.contains(&"TEXT: Psalms"), "{all:?}");
}

/// Each paragraph's `list`, with `none` where the crate leaves it out.
fn lists(t: &Value) -> Vec<String> {
    t["paragraphs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["list"].as_str().unwrap_or("none").to_string())
        .collect()
}

#[test]
fn placeholders_take_bullets_from_the_layout_then_the_master() {
    let master = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
      <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
      <p:cSld><p:spTree/></p:cSld>
      <p:txStyles><p:bodyStyle><a:lvl1pPr><a:buChar char="&#8226;"/></a:lvl1pPr></p:bodyStyle></p:txStyles>
    </p:sldMaster>"#;
    let layout = br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph idx="2"/></p:nvPr></p:nvSpPr>
        <p:txBody><a:lstStyle><a:lvl1pPr><a:buNone/></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sldLayout>"#;
    let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>
        <p:txBody><a:p><a:r><a:t>One</a:t></a:r></a:p><a:p/>
        <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>Two</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:nvPr><p:ph idx="2"/></p:nvPr></p:nvSpPr><p:spPr/>
        <p:txBody><a:p><a:r><a:t>Plain</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
        <p:txBody><a:p><a:r><a:t>Box</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sld>"#;
    let deck = parts_deck(master, layout, slide);
    assert_eq!(
        lists(text_of(&deck, "One")),
        ["bullet", "none", "number"],
        "the master's bullets, none on the empty line"
    );
    assert_eq!(lists(text_of(&deck, "Plain")), ["none"], "the layout's placeholder wins over the master");
    assert_eq!(lists(text_of(&deck, "Box")), ["none"], "a plain text box takes no bullets from the master");
}

#[test]
fn master_placeholders_match_by_type_not_index() {
    // A second content box (idx 3) matches the master's body, not its footer,
    // which happens to share the index.
    let master = br#"<p:sldMaster xmlns:p="p" xmlns:a="a">
      <p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>
      <p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:lstStyle><a:lvl1pPr><a:buAutoNum type="arabicPeriod"/></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="ftr" idx="3"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:lstStyle><a:lvl1pPr><a:buNone/></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>
      </p:spTree></p:cSld>
    </p:sldMaster>"#;
    let layout = br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph idx="3"/></p:nvPr></p:nvSpPr><p:txBody><a:p/></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sldLayout>"#;
    let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph idx="3"/></p:nvPr></p:nvSpPr><p:spPr/>
        <p:txBody><a:p/><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sld>"#;
    let deck = parts_deck(master, layout, slide);
    let t = texts(&deck)
        .into_iter()
        .find(|t| t["text"].as_str().is_some_and(|s| s.contains("Second")))
        .unwrap();
    assert_eq!(lists(t), ["none", "number"]);
}

#[test]
fn a_font_bigger_than_it_claims_is_refused_at_what_it_claimed() {
    let mut buf = Vec::new();
    {
        let mut zip = ZipWriter::new(Cursor::new(&mut buf));
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("lying.fntdata", opts).unwrap();
        zip.write_all(&[7u8; 4096]).unwrap();
        zip.start_file("honest.fntdata", opts).unwrap();
        zip.write_all(&[8u8; 800]).unwrap();
        zip.finish().unwrap();
    }
    // Make the first part's headers claim 100 bytes, as a hostile file could.
    for sig in [&b"PK\x03\x04"[..], &b"PK\x01\x02"[..]] {
        let at = buf.windows(4).position(|w| w == sig).unwrap();
        let size_at = at + if sig[2] == 3 { 22 } else { 24 };
        buf[size_at..size_at + 4].copy_from_slice(&100u32.to_le_bytes());
    }
    let pkg = crate::pkg::Package::open(&buf).unwrap();
    let mut budget = 1000;
    assert!(pkg.read_capped("lying.fntdata", budget, &mut budget).is_none());
    assert!(budget >= 900, "it can't spend more than it claimed: {budget} left");
    let honest = pkg.read_capped("honest.fntdata", budget, &mut budget).unwrap();
    assert_eq!(honest, [8u8; 800]);
    assert!(budget <= 200, "what was read is spent: {budget} left");
    assert!(pkg.read_capped("honest.fntdata", budget, &mut budget).is_none());
}

/// An EOT wrapper around `font`, the way PowerPoint stores `.fntdata`.
fn eot(font: &[u8], flags: u32) -> Vec<u8> {
    let header = 120usize;
    let total = header + font.len();
    let mut out = vec![0u8; header];
    out[0..4].copy_from_slice(&u32::try_from(total).unwrap().to_le_bytes());
    out[4..8].copy_from_slice(&u32::try_from(font.len()).unwrap().to_le_bytes());
    out[8..12].copy_from_slice(&0x0002_0001u32.to_le_bytes());
    out[12..16].copy_from_slice(&flags.to_le_bytes());
    out[34..36].copy_from_slice(&0x504Cu16.to_le_bytes());
    if flags & 0x1000_0000 != 0 {
        out.extend(font.iter().map(|b| b ^ 0x50));
    } else {
        out.extend_from_slice(font);
    }
    out
}

#[test]
fn fntdata_unwraps_eot() {
    use crate::fonts::font_from_fntdata;
    let font = [0u8, 1, 0, 0, 9, 9, 9, 9];
    assert_eq!(font_from_fntdata(font.to_vec()).unwrap(), font, "a bare font passes through");
    assert_eq!(font_from_fntdata(eot(&font, 0)).unwrap(), font);
    assert_eq!(font_from_fntdata(eot(&font, 0x1000_0000)).unwrap(), font, "XORed");
    assert!(font_from_fntdata(eot(&font, 0x4)).is_none(), "not MicroType Express inside");
    assert_eq!(
        font_from_fntdata(eot(&font, 0x1)).unwrap(),
        font,
        "a subset comes through for the deck fonts to judge"
    );
    assert!(font_from_fntdata(eot(b"ttcf1234", 0)).is_none());
    let mut bad = eot(&font, 0);
    bad[34] = 0;
    assert!(font_from_fntdata(bad).is_none());
    let mut short = eot(&font, 0);
    short.truncate(100);
    assert!(font_from_fntdata(short).is_none());
    assert!(font_from_fntdata(vec![1, 2, 3]).is_none());
}

#[test]
fn embedded_fonts_are_read_from_the_font_list() {
    let regular = eot(&[0, 1, 0, 0, 1], 0);
    let bold = eot(b"OTTO\x02", 0x1000_0000);
    let pres = br#"<p:presentation xmlns:p="p" xmlns:r="r">
      <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
      <p:sldSz cx="12192000" cy="6858000"/>
      <p:embeddedFontLst>
        <p:embeddedFont><p:font typeface="Commissioner SemiBold"/><p:regular r:id="rF1"/><p:bold r:id="rF2"/><p:italic r:id="rMissing"/></p:embeddedFont>
        <p:embeddedFont><p:font typeface="Broken"/><p:regular r:id="rF3"/></p:embeddedFont>
        <p:embeddedFont><p:font typeface="Again"/><p:regular r:id="rF1"/></p:embeddedFont>
      </p:embeddedFontLst></p:presentation>"#;
    let rels = br#"<Relationships xmlns="rel">
      <Relationship Id="rId1" Type="http://x/slide" Target="slides/slide1.xml"/>
      <Relationship Id="rF1" Type="http://x/font" Target="fonts/font1.fntdata"/>
      <Relationship Id="rF2" Type="http://x/font" Target="fonts/font2.fntdata"/>
      <Relationship Id="rF3" Type="http://x/font" Target="fonts/font3.fntdata"/></Relationships>"#;
    let bytes = pptx_with(&[
        ("ppt/presentation.xml", pres),
        ("ppt/_rels/presentation.xml.rels", rels),
        ("ppt/fonts/font1.fntdata", &regular),
        ("ppt/fonts/font2.fntdata", &bold),
        ("ppt/fonts/font3.fntdata", b"garbage"),
    ]);
    let faces: Vec<_> = crate::embedded_fonts(&bytes)
        .into_iter()
        .map(|f| (f.family, f.weight, f.style, f.data))
        .collect();
    assert_eq!(
        faces,
        [
            ("Commissioner SemiBold".to_string(), 400, "normal", vec![0, 1, 0, 0, 1]),
            ("Commissioner SemiBold".to_string(), 700, "normal", b"OTTO\x02".to_vec()),
        ]
    );
    assert!(crate::embedded_fonts(&sample_pptx()).is_empty());
}
