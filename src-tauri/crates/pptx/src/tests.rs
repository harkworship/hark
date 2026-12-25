use std::fmt::Write as _;
use std::io::{Cursor, Write};

use serde_json::{json, Value};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use crate::pkg::MAX_ELEMENTS;
use crate::{convert, slide_ids, ConvertError, ConvertOptions};

pub(crate) fn zip_of(files: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut buf = Vec::new();
    {
        let mut zip = ZipWriter::new(Cursor::new(&mut buf));
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, data) in files {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }
    buf
}

pub(crate) fn tiny_zip() -> Vec<u8> {
    zip_of(&[("a.txt", b"hi".to_vec())])
}

const THEME: &str = r#"<a:theme xmlns:a="a"><a:themeElements>
  <a:clrScheme name="x"><a:dk1><a:srgbClr val="111111"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
  <a:dk2><a:srgbClr val="333333"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>
  <a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
  <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>
  <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>
  <a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>
  <a:fontScheme name="x"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Verdana"/></a:minorFont></a:fontScheme>
  </a:themeElements></a:theme>"#;

const MASTER: &str = r#"<p:sldMaster xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
  <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
  <p:spPr><a:xfrm><a:off x="838200" y="365125"/><a:ext cx="10515600" cy="1325563"/></a:xfrm></p:spPr>
  <p:txBody><a:bodyPr/><a:p><a:r><a:t>Click</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4000"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>
  <p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles>
  </p:sldMaster>"#;

const LAYOUT: &str = r#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
  <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>
  </p:spTree></p:cSld></p:sldLayout>"#;

pub(crate) fn slide(body: &str, attrs: &str) -> String {
    format!(
        r#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r" {attrs}><p:cSld><p:spTree>{body}</p:spTree></p:cSld></p:sld>"#
    )
}

/// A relationship's id, type and target.
pub(crate) type Rel<'a> = (&'a str, &'a str, &'a str);

fn rel(id: &str, ty: &str, target: &str) -> String {
    format!(r#"<Relationship Id="{id}" Type="http://x/{ty}" Target="{target}"/>"#)
}

fn rels(items: &[Rel]) -> Vec<u8> {
    let mut s = String::from(r#"<Relationships xmlns="rel">"#);
    for (id, ty, target) in items {
        s += &rel(id, ty, target);
    }
    s.push_str("</Relationships>");
    s.into_bytes()
}

pub(crate) fn deck_with(
    slides: &[(String, Vec<Rel>)],
    extra: &[(&str, Vec<u8>)],
    pres_extra: &str,
) -> Vec<u8> {
    let mut ids = String::new();
    let mut pres_rels = Vec::new();
    for i in 0..slides.len() {
        let _ = write!(ids, r#"<p:sldId id="{}" r:id="rId{}"/>"#, 256 + i, i + 1);
        pres_rels.push((
            format!("rId{}", i + 1),
            format!("slides/slide{}.xml", i + 1),
        ));
    }
    let pres = format!(
        r#"<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/>{pres_extra}</p:presentation>"#
    );
    let pr: Vec<Rel> = pres_rels
        .iter()
        .map(|(a, b)| (a.as_str(), "slide", b.as_str()))
        .collect();
    let mut files: Vec<(String, Vec<u8>)> = vec![
        (
            "_rels/.rels".into(),
            rels(&[("rId1", "officeDocument", "ppt/presentation.xml")]),
        ),
        ("ppt/presentation.xml".into(), pres.into_bytes()),
        ("ppt/_rels/presentation.xml.rels".into(), rels(&pr)),
        ("ppt/theme/theme1.xml".into(), THEME.as_bytes().to_vec()),
        (
            "ppt/slideMasters/slideMaster1.xml".into(),
            MASTER.as_bytes().to_vec(),
        ),
        (
            "ppt/slideMasters/_rels/slideMaster1.xml.rels".into(),
            rels(&[("rId1", "theme", "../theme/theme1.xml")]),
        ),
        (
            "ppt/slideLayouts/slideLayout1.xml".into(),
            LAYOUT.as_bytes().to_vec(),
        ),
        (
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels".into(),
            rels(&[("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")]),
        ),
    ];
    for (i, (xml, rs)) in slides.iter().enumerate() {
        files.push((
            format!("ppt/slides/slide{}.xml", i + 1),
            xml.clone().into_bytes(),
        ));
        let mut all = vec![("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")];
        all.extend(rs.iter().copied());
        files.push((
            format!("ppt/slides/_rels/slide{}.xml.rels", i + 1),
            rels(&all),
        ));
    }
    for (n, d) in extra {
        // One of the deck's own files, given again, takes its place.
        files.retain(|(name, _)| name != n);
        files.push(((*n).to_string(), d.clone()));
    }
    let refs: Vec<(&str, Vec<u8>)> = files.iter().map(|(n, d)| (n.as_str(), d.clone())).collect();
    zip_of(&refs)
}

pub(crate) fn run(bytes: &[u8]) -> Result<Value, ConvertError> {
    let dir = std::env::temp_dir().join(format!("hark-pptx-test-{}", crate::media::hash16(bytes)));
    let media = dir.join("media");
    convert(
        bytes,
        &ConvertOptions {
            source_name: "talk.pptx",
            media_dir: &media,
            media_prefix: "media",
        },
    )
}

pub(crate) fn png() -> Vec<u8> {
    let img = image::RgbaImage::from_pixel(8, 8, image::Rgba([200, 30, 30, 255]));
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

const TITLE: &str = r#"<p:sp><p:nvSpPr><p:cNvPr id="2" name="T"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/>
  <p:txBody><a:bodyPr/><a:p><a:r><a:t>Hello</a:t></a:r></a:p></p:txBody></p:sp>"#;

#[test]
fn title_inherits_master_and_report_is_filled() {
    let bytes = deck_with(&[(slide(TITLE, ""), vec![])], &[], "");
    let deck = run(&bytes).unwrap();
    assert_eq!(deck["version"], 2);
    assert!(deck.get("origin").is_none());
    assert_eq!(deck["report"]["sourceHash"].as_str().unwrap().len(), 16);
    assert_eq!(deck["report"]["slides"].as_array().unwrap().len(), 1);
    let el = &deck["slides"][0]["elements"][0];
    assert_eq!(el["role"], "title");
    assert_eq!(el["x"], 132);
    assert_eq!(el["fontSize"], 80);
    // The frontend scales it as a number, so a 0 has to be there.
    assert_eq!(el["letterSpacing"], 0);
}

#[test]
fn links_in_the_words_go_where_the_file_says_or_nowhere() {
    let words = |name: &str, attrs: &str, inside: &str| {
        format!("<a:r><a:rPr {attrs}>{inside}</a:rPr><a:t>{name}</a:t></a:r>")
    };
    let link = |id: &str| format!(r#"<a:hlinkClick r:id="{id}"/>"#);
    let jump = r#"<a:hlinkClick r:id="rNext" action="ppaction://hlinksldjump"/>"#;
    let own = format!(r#"<a:solidFill><a:srgbClr val="00FF00"/></a:solidFill>{}"#, link("rWeb"));
    let runs = [
        words("plain", "", ""),
        words("web", "", &link("rWeb")),
        words("old", "", &link("rOld")),
        words("mail", "", &link("rMail")),
        words("jump", "", jump),
        words("own", r#"u="none""#, &own),
        words("script", "", &link("rScript")),
        words("file", "", &link("rFile")),
        words("gone", "", &link("rGone")),
    ]
    .concat();
    let body = format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="4" name="W"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="6350000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p>{runs}</a:p></p:txBody></p:sp>"#
    );
    let outside = r#"" TargetMode="External"#;
    let targets = [
        ("rWeb", format!("https://x.org{outside}")),
        ("rOld", format!("http://x.org{outside}")),
        ("rMail", format!("mailto:a@x.org{outside}")),
        ("rScript", format!("javascript:x(){outside}")),
        ("rFile", format!("file:///C:/a.exe{outside}")),
        ("rNext", "slide2.xml".to_string()),
    ];
    let links = targets.iter().map(|(id, target)| (*id, "hyperlink", target.as_str())).collect();
    let deck = run(&deck_with(&[(slide(&body, ""), links), (slide(TITLE, ""), vec![])], &[], "")).unwrap();
    let runs = &deck["slides"][0]["elements"][0]["paragraphs"][0]["runs"];
    let run_of = |name: &str| runs.as_array().unwrap().iter().find(|r| r["text"] == name).unwrap();
    for (name, want) in [
        ("web", json!({"url": "https://x.org"})),
        ("old", json!({"url": "http://x.org"})),
        ("mail", json!({"url": "mailto:a@x.org"})),
        ("jump", json!({"slide": 1})),
    ] {
        let r = run_of(name);
        assert_eq!((&r["link"], &r["color"], &r["underline"]), (&want, &json!("#0563c1"), &json!(true)), "{name}");
    }
    assert_eq!(run_of("own")["color"], "#00ff00");
    assert!(run_of("own").get("underline").is_none());
    for name in ["plain", "script", "file", "gone"] {
        assert!(run_of(name).get("link").is_none(), "{name}");
    }
}

#[test]
fn notes_hidden_and_sections_come_through() {
    let notes = br#"<p:notes xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="n"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Say this</a:t></a:r></a:p><a:p><a:r><a:t>Then this</a:t></a:r></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld></p:notes>"#;
    let sect = r#"<p:extLst><p:ext><p14:sectionLst xmlns:p14="p14">
      <p14:section name="Opening"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section>
      <p14:section name="Close"><p14:sldIdLst><p14:sldId id="257"/></p14:sldIdLst></p14:section>
      </p14:sectionLst></p:ext></p:extLst>"#;
    let bytes = deck_with(
        &[
            (
                slide(TITLE, ""),
                vec![("rId2", "notesSlide", "../notesSlides/notesSlide1.xml")],
            ),
            (slide(TITLE, r#"show="0""#), vec![]),
        ],
        &[("ppt/notesSlides/notesSlide1.xml", notes.to_vec())],
        sect,
    );
    let deck = run(&bytes).unwrap();
    let s = deck["slides"].as_array().unwrap();
    assert_eq!(s[0]["notes"], serde_json::json!(["Say this", "Then this"]));
    assert_eq!(s[0]["section"], "Opening");
    assert!(s[0].get("hidden").is_none());
    assert_eq!(s[1]["hidden"], true);
    assert_eq!(s[1]["section"], "Close");
    assert_eq!(s[0]["origin"]["sldId"], 256);
}

fn pic_xml(id: u32, rid: &str, x: u32) -> String {
    format!(
        r#"<p:pic><p:nvPicPr><p:cNvPr id="{id}" name="P{id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="{rid}"/><a:stretch/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="{x}" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr></p:pic>"#
    )
}

#[test]
fn the_same_picture_is_stored_once_and_a_missing_one_is_reported() {
    let body = format!(
        "{}{}{}",
        pic_xml(3, "rId2", 0),
        pic_xml(4, "rId3", 1_000_000),
        pic_xml(5, "rId9", 2_000_000)
    );
    let bytes = deck_with(
        &[(
            slide(&body, ""),
            vec![
                ("rId2", "image", "../media/a.png"),
                ("rId3", "image", "../media/b.png"),
                ("rId9", "image", "../media/gone.png"),
            ],
        )],
        &[("ppt/media/a.png", png()), ("ppt/media/b.png", png())],
        "",
    );
    let deck = run(&bytes).unwrap();
    let els = deck["slides"][0]["elements"].as_array().unwrap();
    assert_eq!(els.len(), 2);
    assert_eq!(els[0]["src"], els[1]["src"]);
    assert!(els[0]["src"].as_str().unwrap().starts_with("media/"));
    assert_eq!(els[0]["natural"]["w"], 8);
    let codes: Vec<&str> = deck["report"]["slides"][0]["issues"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["code"].as_str().unwrap())
        .collect();
    assert!(codes.contains(&"image-missing"));
}

fn svg_blip(raster: &str, svg: &str) -> String {
    format!(
        r#"<a:blip {raster}><a:extLst><a:ext uri="{{96DAC541-7B7A-43D3-8B79-37D633B846F1}}"><asvg:svgBlip xmlns:asvg="asvg" r:embed="{svg}"/></a:ext></a:extLst></a:blip>"#
    )
}

#[test]
fn svg_only_pictures_are_kept_cleaned_and_preferred_over_png() {
    // Canva writes freeforms filled with an SVG and no PNG beside it.
    let shape = format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="3" name="Freeform"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm>
        <a:custGeom><a:pathLst><a:path w="10" h="10"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="10" y="0"/></a:lnTo><a:lnTo><a:pt x="10" y="10"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>
        <a:blipFill>{}<a:stretch><a:fillRect/></a:stretch></a:blipFill></p:spPr></p:sp>"#,
        svg_blip("", "rId2")
    );
    let pic = format!(
        r#"<p:pic><p:nvPicPr><p:cNvPr id="4" name="P"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill>{}<a:srcRect l="40000"/><a:stretch/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="1000000" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr></p:pic>"#,
        svg_blip(r#"r:embed="rId3""#, "rId2")
    );
    let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><path d="M0 0H9V9z"/></svg>"#;
    let bytes = deck_with(
        &[(
            slide(&format!("{shape}{pic}"), ""),
            vec![
                ("rId2", "image", "../media/image1.svg"),
                ("rId3", "image", "../media/image2.png"),
            ],
        )],
        &[("ppt/media/image1.svg", svg.to_vec()), ("ppt/media/image2.png", png())],
        "",
    );
    let deck = run(&bytes).unwrap();
    let els = deck["slides"][0]["elements"].as_array().unwrap();
    assert_eq!(els.len(), 2, "{els:?}");
    let fill = els[0]["imageFill"]["src"].as_str().unwrap();
    assert_eq!(fill.rsplit('.').next(), Some("svg"), "{fill}");
    assert_eq!(els[1]["src"].as_str().unwrap(), fill, "the SVG wins over the PNG");
    // A vector picture keeps its crop instead of having it baked in.
    assert_eq!(els[1]["crop"]["x"], 0.4, "{}", els[1]);
    let dir = std::env::temp_dir().join(format!("hark-pptx-test-{}", crate::media::hash16(&bytes)));
    let stored = std::fs::read_to_string(dir.join(fill)).unwrap();
    assert!(stored.contains("<path") && !stored.contains("alert"), "{stored}");
}

#[test]
fn a_faded_picture_fill_keeps_its_fade() {
    // Canva fades its corner flourishes with alphaModFix on the fill.
    let geom = r#"<a:custGeom><a:pathLst><a:path w="10" h="10"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="10" y="0"/></a:lnTo><a:lnTo><a:pt x="10" y="10"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>"#;
    let body = format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="3" name="Freeform"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm>{geom}
        <a:blipFill><a:blip r:embed="rId2"><a:alphaModFix amt="60000"/></a:blip><a:stretch><a:fillRect/></a:stretch></a:blipFill></p:spPr></p:sp>
        <p:pic><p:nvPicPr><p:cNvPr id="4" name="P"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"><a:alphaModFix amt="55000"/></a:blip><a:stretch/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="1000000" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm>{geom}</p:spPr></p:pic>"#
    );
    let bytes = deck_with(
        &[(slide(&body, ""), vec![("rId2", "image", "../media/a.png")])],
        &[("ppt/media/a.png", png())],
        "",
    );
    let deck = run(&bytes).unwrap();
    let els = deck["slides"][0]["elements"].as_array().unwrap();
    assert_eq!(els[0]["opacity"], 0.6, "{}", els[0]);
    assert_eq!(els[1]["opacity"], 0.55, "{}", els[1]);
}

#[test]
fn a_mirrored_shape_mirrors_its_picture_fill() {
    // Canva mirrors one corner flourish into the other with flipH.
    let body = r#"<p:sp><p:nvSpPr><p:cNvPr id="3" name="Freeform"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm flipH="1"><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm>
        <a:custGeom><a:pathLst><a:path w="10" h="10"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="10" y="0"/></a:lnTo><a:lnTo><a:pt x="10" y="10"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>
        <a:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></p:spPr></p:sp>
        <p:sp><p:nvSpPr><p:cNvPr id="4" name="Plain"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/>
        <a:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></p:spPr></p:sp>"#;
    let bytes = deck_with(
        &[(slide(body, ""), vec![("rId2", "image", "../media/a.png")])],
        &[("ppt/media/a.png", png())],
        "",
    );
    let deck = run(&bytes).unwrap();
    let els = deck["slides"][0]["elements"].as_array().unwrap();
    assert_eq!(els[0]["imageFill"]["flipX"], true, "{}", els[0]);
    assert!(els[0]["imageFill"].get("flipY").is_none(), "{}", els[0]);
    assert!(els[0]["imageFill"].get("box").is_none(), "an outline filling its frame needs no box");
    assert!(els[1]["imageFill"].get("flipX").is_none(), "{}", els[1]);
}

#[test]
fn a_picture_cut_to_a_freeform_is_clipped_to_it() {
    // A photo cropped at both sides and cut to a rounded card drawn as a freeform.
    let body = r#"<p:pic><p:nvPicPr><p:cNvPr id="8" name="Image 8"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/><a:srcRect l="18254" r="18254"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="635000" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm>
        <a:custGeom><a:pathLst><a:path w="10" h="10"><a:moveTo><a:pt x="1" y="1"/></a:moveTo><a:lnTo><a:pt x="9" y="1"/></a:lnTo><a:lnTo><a:pt x="9" y="9"/></a:lnTo><a:lnTo><a:pt x="1" y="9"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>
        </p:spPr></p:pic>"#;
    let bytes = deck_with(
        &[(slide(body, ""), vec![("rId2", "image", "../media/a.png")])],
        &[("ppt/media/a.png", png())],
        "",
    );
    let deck = run(&bytes).unwrap();
    let el = &deck["slides"][0]["elements"][0];
    assert_eq!(el["type"], "shape", "{el}");
    assert_eq!(el["shape"], "path");
    assert_eq!(el["name"], "Image 8");
    assert!(el["path"].as_str().unwrap().starts_with("M10 10"), "{el}");
    assert!(el["imageFill"]["src"].as_str().unwrap().starts_with("media/"));
    // PowerPoint stretches the picture over the card, not the whole frame.
    assert_eq!(el["imageFill"]["box"], serde_json::json!([0.1, 0.1, 0.8, 0.8]), "{el}");
    assert_eq!(el["strokeWidth"], 0);
}

#[test]
fn a_video_is_stored_and_played_from_its_path() {
    let body = r#"<p:pic><p:nvPicPr><p:cNvPr id="4" name="V"/><p:cNvPicPr/>
        <p:nvPr><a:videoFile r:link="rId3"/><p:extLst><p:ext><p14:media r:embed="rId4"/></p:ext></p:extLst></p:nvPr></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/><a:stretch/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm></p:spPr></p:pic>"#;
    let bytes = deck_with(
        &[(
            slide(body, ""),
            vec![
                ("rId2", "image", "../media/poster.png"),
                ("rId3", "video", "../media/clip.MP4"),
                ("rId4", "media", "../media/clip.MP4"),
            ],
        )],
        &[
            ("ppt/media/poster.png", png()),
            ("ppt/media/clip.MP4", b"not really a video".to_vec()),
        ],
        "",
    );
    let deck = run(&bytes).unwrap();
    let v = &deck["slides"][0]["elements"][0];
    assert_eq!(v["type"], "video", "{v}");
    let path = v["path"].as_str().unwrap();
    assert!(path.starts_with("media/"), "{path}");
    // The stored name is always lower case, so ".MP4" must come out as ".mp4".
    assert_eq!(
        std::path::Path::new(path).extension().and_then(|e| e.to_str()),
        Some("mp4")
    );
    assert!(v.get("src").is_none());
}

fn sound_xml(id: u32, rid: &str) -> String {
    format!(
        r#"<p:pic><p:nvPicPr><p:cNvPr id="{id}" name="S"/><p:cNvPicPr/>
        <p:nvPr><a:audioFile r:link="{rid}"/><p:extLst><p:ext><p14:media r:embed="{rid}"/></p:ext></p:extLst></p:nvPr></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/><a:stretch/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm></p:spPr></p:pic>"#
    )
}

fn media_call(spid: u32, node_type: &str) -> String {
    format!(
        r#"<p:par><p:cTn presetID="1" presetClass="mediacall" nodeType="{node_type}"><p:childTnLst>
        <p:cmd type="call" cmd="playFrom(0.0)"><p:cBhvr><p:cTn dur="1000"/><p:tgtEl><p:spTgt spid="{spid}"/></p:tgtEl></p:cBhvr></p:cmd>
        </p:childTnLst></p:cTn></p:par>"#
    )
}

#[test]
fn a_sound_plays_by_itself_only_when_the_file_says_so() {
    let timing = format!(
        r#"<p:timing><p:tnLst><p:par><p:cTn nodeType="tmRoot"><p:childTnLst>
        <p:seq><p:cTn nodeType="mainSeq"><p:childTnLst>{}{}</p:childTnLst></p:cTn></p:seq>
        <p:audio><p:cMediaNode><p:cTn repeatCount="indefinite"/><p:tgtEl><p:spTgt spid="4"/></p:tgtEl></p:cMediaNode></p:audio>
        </p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>"#,
        media_call(4, "afterEffect"),
        media_call(5, "clickEffect"),
    );
    let xml = format!(
        r#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>{}{}</p:spTree></p:cSld>{timing}</p:sld>"#,
        sound_xml(4, "rId3"),
        sound_xml(5, "rId4"),
    );
    let bytes = deck_with(
        &[(
            xml,
            vec![
                ("rId2", "image", "../media/icon.png"),
                ("rId3", "media", "../media/hymn.mp3"),
                ("rId4", "media", "../media/bell.mp3"),
            ],
        )],
        &[
            ("ppt/media/icon.png", png()),
            ("ppt/media/hymn.mp3", b"one sound".to_vec()),
            ("ppt/media/bell.mp3", b"another sound".to_vec()),
        ],
        "",
    );
    let deck = run(&bytes).unwrap();
    let els = deck["slides"][0]["elements"].as_array().unwrap();
    assert_eq!(els[0]["type"], "audio", "{}", els[0]);
    assert_eq!(els[0]["autoplay"], true);
    assert_eq!(els[0]["loop"], true);
    assert_eq!(els[1]["type"], "audio");
    assert!(els[1].get("autoplay").is_none(), "{}", els[1]);
    assert!(els[1].get("loop").is_none());
    let codes: Vec<&str> = deck["report"]["slides"][0]["issues"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|i| i["code"].as_str())
        .collect();
    assert_eq!(codes, ["sound-on-click"]);
}

#[test]
fn groups_bake_their_flip_into_the_children() {
    let body = r#"<p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="G"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm flipH="1"><a:off x="6350000" y="0"/><a:ext cx="6350000" cy="6350000"/><a:chOff x="0" y="0"/><a:chExt cx="6350000" cy="6350000"/></a:xfrm></p:grpSpPr>
      <p:sp><p:nvSpPr><p:cNvPr id="11" name="B"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>
      </p:grpSp>"#;
    let deck = run(&deck_with(&[(slide(body, ""), vec![])], &[], "")).unwrap();
    let el = &deck["slides"][0]["elements"][0];
    assert_eq!(el["x"], 1800);
    assert!(el["groupId"].is_string());
}

/// A group with these properties and children.
pub(crate) fn group_of(properties: &str, children: &str) -> String {
    format!("<p:grpSp><p:grpSpPr>{properties}</p:grpSpPr>{children}</p:grpSp>")
}

/// A square with this fill.
fn square(fill: &str) -> String {
    format!(
        r#"<p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm>
        <a:prstGeom prst="rect"/>{fill}<a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></p:spPr></p:sp>"#
    )
}

#[test]
fn shapes_filled_by_their_group_take_its_colour() {
    const OF_GROUP: &str = "<a:grpFill/>";
    const BLUE: &str = r#"<a:solidFill><a:srgbClr val="1F4E79"/></a:solidFill>"#;
    const GREEN: &str = r#"<a:solidFill><a:srgbClr val="00B050"/></a:solidFill>"#;
    let fades = r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="1F4E79"/></a:gs>
        <a:gs pos="100000"><a:srgbClr val="00B050"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>"#;
    let in_group = square(OF_GROUP);
    let body = [
        group_of(BLUE, &(in_group.clone() + &square(GREEN) + &square("<a:noFill/>"))),
        // A group in a group: one takes the outer colour, one has its own.
        group_of(BLUE, &(group_of(OF_GROUP, &in_group) + &group_of(GREEN, &in_group))),
        group_of(fades, &in_group),
        group_of("", &in_group),
    ]
    .concat();
    let deck = run(&deck_with(&[(slide(&body, ""), vec![])], &[], "")).unwrap();
    let shapes = deck["slides"][0]["elements"].as_array().unwrap();
    let fills: Vec<&str> = shapes.iter().filter_map(|s| s["fill"].as_str()).collect();
    let (blue, green, clear) = ("#1f4e79", "#00b050", "#00000000");
    assert_eq!(fills, [blue, green, clear, blue, green, blue, clear]);
    assert_eq!(shapes[5]["fillGradient"]["stops"][1]["color"], green, "{}", shapes[5]);
}

#[test]
fn reader_limits_refuse_bad_files() {
    let evil = zip_of(&[("ppt/../evil.xml", b"x".to_vec())]);
    assert!(matches!(run(&evil), Err(ConvertError::UnsafeNames)));
    assert!(matches!(
        run(b"not a zip"),
        Err(ConvertError::NotPowerPoint)
    ));

    let slides: Vec<(String, Vec<Rel>)> =
        (0..2_001).map(|_| (slide("", ""), vec![])).collect();
    assert!(matches!(
        run(&deck_with(&slides, &[], "")),
        Err(ConvertError::TooLarge)
    ));

    let mut buf = Vec::new();
    {
        let mut zip = ZipWriter::new(Cursor::new(&mut buf));
        let opts =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("ppt/media/zeros.bin", opts).unwrap();
        let chunk = vec![0u8; 1024 * 1024];
        for _ in 0..80 {
            zip.write_all(&chunk).unwrap();
        }
        zip.finish().unwrap();
    }
    assert!(matches!(run(&buf), Err(ConvertError::TooLarge)));
}

#[test]
fn a_locked_or_old_powerpoint_file_says_how_to_save_it() {
    // PowerPoint 97 to 2003 files, and any file with a password, start like this.
    let old = [&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1][..], &[0; 504]].concat();
    let said = run(&old).unwrap_err().to_string();
    assert!(said.contains("password") && said.contains(".pptx"), "{said}");
    // Even with a whole deck inside it, as an old file with an embedded one has.
    let holding = [old, deck_with(&[(slide(TITLE, ""), vec![])], &[], "")].concat();
    assert_eq!(run(&holding).unwrap_err().to_string(), said);
}

#[test]
fn a_slide_the_deck_lists_but_cannot_find_stays_as_a_blank_one() {
    let slides = [(slide(TITLE, ""), vec![]), (slide(TITLE, ""), vec![]), (slide(TITLE, ""), vec![])];
    let listing = |items: &[Rel]| {
        let part = ("ppt/_rels/presentation.xml.rels", rels(items));
        run(&deck_with(&slides, &[part], ""))
    };
    let deck = listing(&[
        ("rId1", "slide", "slides/slide1.xml"),
        ("rId3", "slide", "slides/slide3.xml"),
    ])
    .unwrap();
    let shown: Vec<_> = deck["slides"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["elements"].as_array().unwrap().len())
        .collect();
    assert_eq!(shown, [1, 0, 1]);
    assert_eq!(codes(&deck, 1), ["slide-failed"]);
    assert!(matches!(listing(&[]), Err(ConvertError::NoSlides)));
}

#[test]
fn a_paragraph_smaller_than_its_box_carries_its_own_size() {
    let body = r#"<p:sp><p:nvSpPr><p:cNvPr id="2" name="T"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6096000" cy="3429000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/>
        <a:p><a:r><a:rPr sz="4800"/><a:t>Big</a:t></a:r></a:p>
        <a:p><a:endParaRPr sz="2000"/></a:p>
        <a:p><a:r><a:rPr sz="2400"/><a:t>Small </a:t></a:r><a:r><a:rPr sz="3300"/><a:t>mid</a:t></a:r></a:p>
        <a:p><a:r><a:rPr sz="2400"/><a:t>small </a:t></a:r><a:r><a:rPr sz="6000"/><a:t>huge</a:t></a:r></a:p>
      </p:txBody></p:sp>"#;
    let deck = run(&deck_with(&[(slide(body, ""), vec![])], &[], "")).unwrap();
    let el = &deck["slides"][0]["elements"][0];
    let box_size = el["fontSize"].as_f64().unwrap();
    let paras = el["paragraphs"].as_array().unwrap();
    // The box takes the first run's size, so that paragraph needs nothing.
    assert!(paras[0].get("fontSize").is_none());
    // An empty one takes its end size, and a mixed one its tallest run.
    let gap = paras[1]["fontSize"].as_f64().unwrap();
    assert_eq!(paras[1]["fontSize"], paras[1]["runs"][0]["fontSize"]);
    assert!((gap / box_size - 20.0 / 48.0).abs() < 0.01);
    assert_eq!(paras[2]["fontSize"], paras[2]["runs"][1]["fontSize"]);
    // One run taller than the box already makes the line tall enough.
    assert!(paras[3].get("fontSize").is_none());
}

#[test]
fn words_in_a_star_sit_in_its_middle() {
    let sp = |id: u32, prst: &str, flip: &str| {
        format!(
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="S{id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm{flip}><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm><a:prstGeom prst="{prst}"><a:avLst/></a:prstGeom>
            <a:solidFill><a:srgbClr val="8064A2"/></a:solidFill></p:spPr>
            <p:txBody><a:bodyPr anchor="ctr"/><a:p><a:r><a:t>Five</a:t></a:r></a:p></p:txBody></p:sp>"#
        )
    };
    let body = format!(
        "{}{}{}",
        sp(3, "star5", ""),
        sp(4, "rect", ""),
        sp(5, "rightArrow", r#" flipH="1""#)
    );
    let bytes = deck_with(&[(slide(&body, ""), vec![])], &[], "");
    let deck = run(&bytes).unwrap();
    let els = deck["slides"][0]["elements"].as_array().unwrap();
    let b: Vec<f64> = els[0]["textBox"]
        .as_array()
        .unwrap_or_else(|| panic!("{}", els[0]))
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    // The star's text box is its middle, well inside the frame.
    assert!(b[0] > 0.25 && b[1] > 0.3 && b[2] < 0.5 && b[3] < 0.5, "{b:?}");
    assert_eq!(els[0]["text"]["paragraphs"][0]["runs"][0]["text"], "Five", "{}", els[0]);
    assert!(els[1].get("textBox").is_none(), "a plain box keeps its whole frame: {}", els[1]);
    // A right arrow's words keep clear of its head; mirrored, the head is on the left.
    let a: Vec<f64> = els[2]["textBox"]
        .as_array()
        .unwrap_or_else(|| panic!("{}", els[2]))
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    assert!(a[0] > 0.0 && (a[0] + a[2] - 1.0).abs() < 1e-3, "{a:?}");
}

#[test]
fn a_sound_that_isnt_a_sound_is_stored_under_a_plain_name() {
    let xml = format!(
        r#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>{}</p:spTree></p:cSld></p:sld>"#,
        sound_xml(4, "rId3"),
    );
    let bytes = deck_with(
        &[(
            xml,
            vec![
                ("rId2", "image", "../media/icon.png"),
                ("rId3", "media", "../media/evil.svg"),
            ],
        )],
        &[
            ("ppt/media/icon.png", png()),
            ("ppt/media/evil.svg", b"<svg><script>alert(1)</script></svg>".to_vec()),
        ],
        "",
    );
    let deck = run(&bytes).unwrap();
    let el = &deck["slides"][0]["elements"][0];
    assert_eq!(el["path"].as_str().unwrap().rsplit('.').next(), Some("bin"), "{el}");
}

#[test]
fn a_colour_with_odd_characters_keeps_the_slide() {
    let body = r#"<p:sp><p:nvSpPr><p:cNvPr id="3" name="S"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/>
        <a:solidFill><a:srgbClr val="€€"/></a:solidFill></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:rPr><a:solidFill><a:srgbClr val="000000€"/></a:solidFill></a:rPr><a:t>Keep me</a:t></a:r></a:p></p:txBody></p:sp>"#;
    let bytes = deck_with(&[(slide(body, ""), vec![])], &[], "");
    let deck = run(&bytes).unwrap();
    let el = &deck["slides"][0]["elements"][0];
    assert_eq!(el["paragraphs"][0]["runs"][0]["text"], "Keep me", "{el}");
    let issues = deck["report"]["slides"][0]["issues"].to_string();
    assert!(!issues.contains("slide-failed"), "{issues}");
}

#[test]
fn words_that_look_like_a_file_marker_are_kept() {
    let body = TITLE.replace("Hello", "@m: Sunday, 9am");
    let deck = run(&deck_with(&[(slide(&body, ""), vec![])], &[], "")).unwrap();
    let el = &deck["slides"][0]["elements"][0];
    let run = &el["paragraphs"][0]["runs"][0];
    assert_eq!(run["text"], "@m: Sunday, 9am", "{el}");
}

#[test]
fn a_text_rect_outside_the_shape_is_ignored() {
    let body = r#"<p:sp><p:nvSpPr><p:cNvPr id="3" name="S"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm>
        <a:custGeom><a:rect l="700000" t="0" r="800000" b="635000"/><a:pathLst><a:path w="635000" h="635000"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="635000" y="0"/></a:lnTo><a:lnTo><a:pt x="635000" y="635000"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>
        <a:solidFill><a:srgbClr val="8064A2"/></a:solidFill></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>Words</a:t></a:r></a:p></p:txBody></p:sp>"#;
    let bytes = deck_with(&[(slide(body, ""), vec![])], &[], "");
    let deck = run(&bytes).unwrap();
    let el = &deck["slides"][0]["elements"][0];
    assert_eq!(el["text"]["paragraphs"][0]["runs"][0]["text"], "Words", "{el}");
    if let Some(b) = el.get("textBox").and_then(Value::as_array) {
        assert!(b.iter().all(|v| v.as_f64().unwrap() >= 0.0), "{el}");
    }
}

#[cfg(unix)]
#[test]
fn a_picture_that_cant_be_saved_fails_the_import() {
    use std::os::unix::fs::PermissionsExt;
    let bytes = deck_with(
        &[(slide(&pic_xml(3, "rId2", 0), ""), vec![("rId2", "image", "../media/a.png")])],
        &[("ppt/media/a.png", png())],
        "",
    );
    let dir = std::env::temp_dir().join(format!("hark-pptx-ro-{}", std::process::id()));
    let media = dir.join("media");
    std::fs::create_dir_all(&media).unwrap();
    std::fs::set_permissions(&media, std::fs::Permissions::from_mode(0o555)).unwrap();
    // Root can write to a read-only folder, so there's nothing to test then.
    let probe = media.join("probe");
    let writable = std::fs::write(&probe, b"x").is_ok();
    let res = convert(
        &bytes,
        &ConvertOptions {
            source_name: "talk.pptx",
            media_dir: &media,
            media_prefix: "media",
        },
    );
    std::fs::set_permissions(&media, std::fs::Permissions::from_mode(0o755)).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    if !writable {
        assert!(matches!(res, Err(ConvertError::Storage(_))), "{:?}", res.map(|_| ()));
    }
}

#[test]
fn a_plain_text_box_keeps_powerpoints_default_padding() {
    let body = r#"<p:sp><p:nvSpPr><p:cNvPr id="3" name="T"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>Padded</a:t></a:r></a:p></p:txBody></p:sp>"#;
    let bytes = deck_with(&[(slide(body, ""), vec![])], &[], "");
    let deck = run(&bytes).unwrap();
    let el = &deck["slides"][0]["elements"][0];
    assert_eq!(el["type"], "text", "{el}");
    assert_eq!(el["inset"], serde_json::json!({"l": 14.4, "t": 7.2, "r": 14.4, "b": 7.2}), "{el}");
}

fn diagram_frame(rid: &str) -> String {
    format!(
        r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="D"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="d" r:dm="{rid}"/></a:graphicData></a:graphic></p:graphicFrame>"#
    )
}

#[test]
fn a_diagram_that_contains_itself_is_left_out() {
    let data = r#"<dgm:dataModel xmlns:dgm="d" xmlns:dsp="s"><dgm:extLst><dsp:dataModelExt relId="rId6"/></dgm:extLst></dgm:dataModel>"#;
    let drawing = format!(
        r#"<dsp:drawing xmlns:dsp="s" xmlns:p="p" xmlns:a="a" xmlns:r="r"><dsp:spTree>{}</dsp:spTree></dsp:drawing>"#,
        diagram_frame("rId5")
    );
    let bytes = deck_with(
        &[(
            slide(&diagram_frame("rId5"), ""),
            vec![
                ("rId5", "diagramData", "../diagrams/data1.xml"),
                ("rId6", "diagramDrawing", "../diagrams/drawing1.xml"),
            ],
        )],
        &[
            ("ppt/diagrams/data1.xml", data.as_bytes().to_vec()),
            ("ppt/diagrams/drawing1.xml", drawing.into_bytes()),
        ],
        "",
    );
    let deck = run(&bytes).unwrap();
    let issues = deck["report"]["slides"][0]["issues"].to_string();
    assert!(issues.contains("diagram inside a diagram"), "{issues}");
    assert!(!issues.contains("slide-failed"), "{issues}");
}

/// A diagram saved without its drawing, holding these points.
fn undrawn_diagram(points: &str) -> Vec<u8> {
    let data = format!(
        r#"<dgm:dataModel xmlns:dgm="d" xmlns:a="a"><dgm:ptLst>{points}</dgm:ptLst></dgm:dataModel>"#
    );
    deck_with(
        &[(
            slide(&diagram_frame("rId5"), ""),
            vec![("rId5", "diagramData", "../diagrams/data1.xml")],
        )],
        &[("ppt/diagrams/data1.xml", data.into_bytes())],
        "",
    )
}

#[test]
fn a_diagram_with_no_drawing_is_shown_as_a_plain_list() {
    let deck = run(&undrawn_diagram(
        r#"<dgm:pt type="doc"><dgm:t><a:p><a:r><a:t>Not a point</a:t></a:r></a:p></dgm:t></dgm:pt>
        <dgm:pt><dgm:t><a:p><a:pPr algn="r" lvl="3"/><a:r><a:t>Pray</a:t></a:r></a:p></dgm:t></dgm:pt>
        <dgm:pt type="node"><dgm:t><a:p><a:r><a:t>Give</a:t></a:r></a:p><a:p><a:r><a:t> </a:t></a:r></a:p></dgm:t></dgm:pt>"#,
    ))
    .unwrap();
    let el = &deck["slides"][0]["elements"][0];
    assert_eq!(el["type"], "text", "{el}");
    let words = el.to_string();
    assert!(words.contains("Pray") && words.contains("Give"), "{el}");
    assert!(!words.contains("Not a point"), "{el}");
    // The bullet's own settings are used, not the diagram's.
    assert!(!words.contains("right"), "{el}");
    let issues = deck["report"]["slides"][0]["issues"].to_string();
    assert!(issues.contains("smartart-no-drawing"), "{issues}");
}

#[test]
fn a_diagram_with_no_words_adds_nothing() {
    let deck = run(&undrawn_diagram("<dgm:pt><dgm:t><a:p/></dgm:t></dgm:pt>")).unwrap();
    assert_eq!(deck["slides"][0]["elements"].as_array().map(Vec::len), Some(0));
}

#[test]
fn a_slide_with_too_many_objects_keeps_the_first_and_says_so_once() {
    let shape = r#"<p:sp><p:nvSpPr><p:cNvPr id="4" name="B"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm><a:prstGeom prst="rect"/>
      <a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>"#;
    let count = |n: usize| {
        let deck = run(&deck_with(&[(slide(&shape.repeat(n), ""), vec![])], &[], "")).unwrap();
        let shown = deck["slides"][0]["elements"].as_array().unwrap().len();
        let issues = deck["report"]["slides"][0]["issues"].as_array().unwrap();
        let said = issues.iter().filter(|i| i["code"] == "too-many-elements");
        (shown, said.count())
    };
    assert_eq!(count(MAX_ELEMENTS), (MAX_ELEMENTS, 0));
    assert_eq!(count(MAX_ELEMENTS + 3), (MAX_ELEMENTS, 1));
}

/// A chart of a newer kind, with the picture PowerPoint saves for older apps.
fn newer_chart(inside: &str) -> String {
    format!(
        r#"<mc:AlternateContent xmlns:mc="mc"><mc:Choice Requires="cx1"><p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="4" name="C"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></p:xfrm>
        <a:graphic>{inside}</a:graphic></p:graphicFrame></mc:Choice>
        <mc:Fallback>{}</mc:Fallback></mc:AlternateContent>"#,
        pic_xml(5, "rId2", 0)
    )
}

#[test]
fn a_chart_hark_cant_draw_is_shown_as_its_picture() {
    for inside in [
        r#"<a:graphicData uri="http://schemas.microsoft.com/office/drawing/2014/chartex"/>"#,
        r#"<a:graphicData uri="other"><cx:chart xmlns:cx="cx"/></a:graphicData>"#,
    ] {
        let bytes = deck_with(
            &[(slide(&newer_chart(inside), ""), vec![("rId2", "image", "../media/a.png")])],
            &[("ppt/media/a.png", png())],
            "",
        );
        let deck = run(&bytes).unwrap();
        let el = &deck["slides"][0]["elements"][0];
        assert_eq!((&el["type"], &el["what"]), (&"preview".into(), &"other".into()), "{el}");
        let issues = deck["report"]["slides"][0]["issues"].to_string();
        assert!(issues.contains("its picture is shown instead"), "{issues}");
    }
}

/// A line chart whose series say how many points they have, and give none.
fn chart_claiming(series: usize, points: usize) -> Vec<u8> {
    let one = format!(
        r#"<c:ser><c:val><c:numRef><c:numCache><c:ptCount val="{points}"/></c:numCache></c:numRef></c:val></c:ser>"#
    );
    let chart = format!(
        r#"<c:chartSpace xmlns:c="c"><c:chart><c:plotArea><c:lineChart>{}</c:lineChart></c:plotArea></c:chart></c:chartSpace>"#,
        one.repeat(series)
    );
    let frame = object_frame("drawingml/2006/chart", r#"<c:chart xmlns:c="c" r:id="rId2"/>"#);
    deck_with(
        &[(slide(&frame, ""), vec![("rId2", "chart", "../charts/chart1.xml")])],
        &[("ppt/charts/chart1.xml", chart.into_bytes())],
        "",
    )
}

#[test]
fn a_chart_with_too_many_points_is_left_out() {
    assert_eq!(shown_and_codes(&chart_claiming(5, 3_000)), (1, vec![]));
    for (series, points) in [(40, 1_000), (1, usize::MAX)] {
        let deck = chart_claiming(series, points);
        assert_eq!(shown_and_codes(&deck), (0, vec!["object-dropped".to_string()]));
        let issues = run(&deck).unwrap()["report"]["slides"][0]["issues"].to_string();
        assert!(issues.contains("chart too big to show"), "{issues}");
    }
}

/// A frame holding something from another app.
fn object_frame(kind: &str, inside: &str) -> String {
    format!(
        r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="O"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/{kind}">{inside}</a:graphicData></a:graphic></p:graphicFrame>"#
    )
}

#[test]
fn an_object_that_leaves_nothing_on_the_slide_is_reported_as_left_out() {
    let newer = newer_chart(
        r#"<a:graphicData uri="http://schemas.microsoft.com/office/drawing/2014/chartex"/>"#,
    );
    let fallback = newer.find("<mc:Fallback>").unwrap();
    for (what, body) in [
        (
            "a chart whose part is missing",
            object_frame("drawingml/2006/chart", r#"<c:chart xmlns:c="c" r:id="rId9"/>"#),
        ),
        (
            "a newer chart saved without a picture",
            format!("{}</mc:AlternateContent>", &newer[..fallback]),
        ),
        (
            "an object saved without a picture",
            object_frame("presentationml/2006/ole", r#"<p:oleObj progId="Excel.Sheet.12"/>"#),
        ),
        (
            "a diagram with no drawing and no words",
            object_frame("drawingml/2006/diagram", r#"<dgm:relIds xmlns:dgm="d" r:dm="rId9"/>"#),
        ),
    ] {
        let deck = run(&deck_with(&[(slide(&body, ""), vec![])], &[], "")).unwrap();
        let shown = deck["slides"][0]["elements"].as_array().unwrap().len();
        let issues = deck["report"]["slides"][0]["issues"].as_array().unwrap();
        let codes: Vec<_> = issues.iter().map(|i| i["code"].as_str().unwrap()).collect();
        assert_eq!((shown, codes), (0, vec!["object-dropped"]), "{what}");
    }
}

/// How many elements the first slide has, and the codes of its issues.
fn shown_and_codes(bytes: &[u8]) -> (usize, Vec<String>) {
    let deck = run(bytes).unwrap();
    let shown = deck["slides"][0]["elements"].as_array().unwrap().len();
    (shown, codes(&deck, 0))
}

fn codes(deck: &Value, slide: usize) -> Vec<String> {
    let issues = deck["report"]["slides"][slide]["issues"].as_array().unwrap();
    let codes = issues.iter().map(|i| i["code"].as_str().unwrap().to_string());
    // The decks here use fonts they don't carry, which isn't what's asked about.
    codes.filter(|c| c != "font-missing").collect()
}

#[test]
fn a_group_a_frame_and_a_table_that_cannot_be_placed_are_reported_as_left_out() {
    let table = object_frame("drawingml/2006/table", "<a:tbl><a:tblPr/></a:tbl>");
    let place = r#"<p:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></p:xfrm>"#;
    let nowhere = object_frame("drawingml/2006/table", "").replace(place, "<p:xfrm/>");
    assert!(nowhere.contains("<p:xfrm/>"));
    let group = format!("<p:grpSp><p:grpSpPr><a:xfrm/></p:grpSpPr>{TITLE}</p:grpSp>");
    for (what, body) in [("table", table), ("frame", nowhere), ("group", group)] {
        let got = shown_and_codes(&deck_with(&[(slide(&body, ""), vec![])], &[], ""));
        assert_eq!(got, (0, vec!["object-dropped".to_string()]), "{what}");
    }
}

/// A fill with a picture found through `attr`, such as `r:embed="rId2"`.
fn picture_fill(attr: &str) -> String {
    format!("<a:blipFill><a:blip {attr}/><a:stretch/></a:blipFill>")
}

/// The ways a file can fail to bring a picture: with no such part, with no such
/// relationship, and with a picture that was only ever linked to.
const LOST: [&str; 3] = [r#"r:embed="rId2""#, r#"r:embed="rId9""#, r#"r:link="rId3""#];
const LOST_RELS: [Rel; 2] = [
    ("rId2", "image", "../media/gone.png"),
    ("rId3", "image\" TargetMode=\"External", "file:///C:/photo.png"),
];

#[test]
fn a_slide_keeps_the_colour_or_blend_behind_it() {
    let blend = r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="101820"/></a:gs><a:gs pos="100000"><a:srgbClr val="FEE715"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>"#;
    for (fill, kind, colour) in [
        (r#"<a:solidFill><a:srgbClr val="204060"/></a:solidFill>"#, "solid", "#204060"),
        // The first colour of a blend tells Hark whether words on it should be light or dark.
        (blend, "gradient", "#101820"),
        ("<a:noFill/>", "none", "#ffffff"),
    ] {
        let behind = format!("<p:cSld><p:bg><p:bgPr>{fill}</p:bgPr></p:bg>");
        let xml = slide(TITLE, "").replace("<p:cSld>", &behind);
        let background = run(&deck_with(&[(xml, vec![])], &[], "")).unwrap()["slides"][0]["background"].clone();
        assert_eq!((&background["type"], &background["color"]), (&json!(kind), &json!(colour)), "{fill}");
        assert_eq!(background.get("gradient").is_some(), kind == "gradient", "{background}");
    }
}

#[test]
fn a_picture_behind_a_slide_takes_the_two_colours_it_is_given() {
    let two = r#"<a:duotone><a:srgbClr val="101820"/><a:srgbClr val="FEE715"/></a:duotone>"#;
    let one = r#"<a:duotone><a:srgbClr val="101820"/></a:duotone>"#;
    let [plain, tinted, unclear] = ["", two, one].map(|duotone| {
        let fill = format!(r#"<a:blipFill><a:blip r:embed="rId9">{duotone}</a:blip></a:blipFill>"#);
        let behind = format!("<p:cSld><p:bg><p:bgPr>{fill}</p:bgPr></p:bg>");
        let xml = slide(TITLE, "").replace("<p:cSld>", &behind);
        let picture = [("ppt/media/a.png", png_of([10, 200, 30]))];
        let deck = deck_with(&[(xml, vec![("rId9", "image", "../media/a.png")])], &picture, "");
        let background = run(&deck).unwrap()["slides"][0]["background"].clone();
        assert_eq!(background["type"], "image", "{background}");
        background["image"]["src"].as_str().unwrap().to_string()
    });
    assert_ne!(tinted, plain);
    assert_eq!(unclear, plain, "one colour is no pair, so the picture stays as it is");
}

#[test]
fn a_missing_font_is_reported_once_on_the_first_slide_that_uses_it() {
    let own = TITLE.replace("<a:r>", r#"<a:r><a:rPr><a:latin typeface="Hymn Hand"/></a:rPr>"#);
    let slides = [TITLE, &own, &own].map(|body| (slide(body, ""), vec![]));
    let deck = run(&deck_with(&slides, &[], "")).unwrap();
    let missing = |slide: usize| -> Vec<String> {
        let issues = deck["report"]["slides"][slide]["issues"].as_array().unwrap();
        let fonts = issues.iter().filter(|issue| issue["code"] == "font-missing");
        fonts.map(|issue| issue["detail"].as_str().unwrap().split(" isn't").next().unwrap().to_string()).collect()
    };
    assert_eq!(missing(0), ["Georgia"]);
    assert_eq!(missing(1), ["Hymn Hand"]);
    assert_eq!(missing(2), [""; 0]);
}

#[test]
fn a_background_or_shape_that_lost_its_picture_is_reported() {
    let damaged = [("ppt/media/broken.png", b"not a picture".to_vec())];
    let rels = [LOST_RELS.to_vec(), vec![("rId4", "image", "../media/broken.png")]].concat();
    for attr in LOST.into_iter().chain([r#"r:embed="rId4""#]) {
        let fill = picture_fill(attr);
        let background = slide("", "").replace(
            "<p:cSld>",
            &format!("<p:cSld><p:bg><p:bgPr>{fill}</p:bgPr></p:bg>"),
        );
        let got = shown_and_codes(&deck_with(&[(background, rels.clone())], &damaged, ""));
        assert_eq!(got, (0, vec!["image-missing".to_string()]), "a background with {attr}");

        let shape = TITLE.replace("<p:spPr/>", &format!("<p:spPr>{fill}</p:spPr>"));
        let deck = deck_with(&[(slide(&shape, ""), rels.clone())], &damaged, "");
        let got = shown_and_codes(&deck);
        assert_eq!(got, (1, vec!["image-missing".to_string()]), "a shape with {attr}");
        let el = run(&deck).unwrap()["slides"][0]["elements"][0].clone();
        assert!(el.to_string().contains("Hello") && el.get("imageFill").is_none(), "only its words stay: {el}");
    }
}

#[test]
fn what_every_slide_shares_is_reported_once() {
    let chart = object_frame("drawingml/2006/chart", r#"<c:chart xmlns:c="c" r:id="rId9"/>"#);
    let master = MASTER
        .replace(r#"xmlns:a="a">"#, r#"xmlns:a="a" xmlns:r="r">"#)
        .replace(
            "<p:cSld>",
            &format!("<p:cSld><p:bg><p:bgPr>{}</p:bgPr></p:bg>", picture_fill(LOST[0])),
        )
        .replace("</p:spTree>", &format!("{chart}{}</p:spTree>", pic_xml(7, "rId2", 0)));
    let own = format!("{TITLE}{}", pic_xml(8, "rId2", 2_000_000));
    let slides: Vec<_> =
        (0..3).map(|_| (slide(&own, ""), vec![("rId2", "image", "../media/gone.png")])).collect();
    let deck = deck_with(
        &slides,
        &[
            ("ppt/slideMasters/slideMaster1.xml", master.into_bytes()),
            (
                "ppt/slideMasters/_rels/slideMaster1.xml.rels",
                rels(&[
                    ("rId1", "theme", "../theme/theme1.xml"),
                    ("rId2", "image", "../media/gone.png"),
                ]),
            ),
        ],
        "",
    );
    let deck = run(&deck).unwrap();
    // The master's chart, picture and background, then the slide's own picture.
    let mut first = codes(&deck, 0);
    first.sort();
    assert_eq!(first, ["image-missing", "image-missing", "image-missing", "object-dropped"]);
    for later in 1..3 {
        assert_eq!(codes(&deck, later), ["image-missing"], "slide {later}'s own picture");
    }
}

#[test]
fn a_diagram_whose_drawing_cannot_be_used_is_shown_as_its_words() {
    let data = r#"<dgm:dataModel xmlns:dgm="d" xmlns:a="a" xmlns:dsp="s"><dgm:ptLst><dgm:pt><dgm:t>
        <a:p><a:r><a:t>Give</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst>
        <dgm:extLst><dsp:dataModelExt relId="rId6"/></dgm:extLst></dgm:dataModel>"#;
    let deck = deck_with(
        &[(
            slide(&diagram_frame("rId5"), ""),
            vec![
                ("rId5", "diagramData", "../diagrams/data1.xml"),
                ("rId6", "diagramDrawing", "../diagrams/drawing1.xml"),
            ],
        )],
        &[
            ("ppt/diagrams/data1.xml", data.as_bytes().to_vec()),
            ("ppt/diagrams/drawing1.xml", br#"<dsp:drawing xmlns:dsp="s"/>"#.to_vec()),
        ],
        "",
    );
    assert_eq!(shown_and_codes(&deck), (1, vec!["smartart-no-drawing".to_string()]));
}

#[test]
fn a_picture_box_with_no_place_of_its_own_goes_where_the_layout_puts_it() {
    let layout = r#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Date"/><p:cNvSpPr/><p:nvPr><p:ph type="dt"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr><p:ph type="obj"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="2540000" y="635000"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr></p:sp>
      </p:spTree></p:cSld></p:sldLayout>"#;
    // PowerPoint leaves out the type of a plain content box, and may leave out its settings too.
    for settings in ["<p:spPr/>", ""] {
        let body = format!(
            r#"<p:pic><p:nvPicPr><p:cNvPr id="5" name="P"/><p:cNvPicPr/><p:nvPr><p:ph/></p:nvPr></p:nvPicPr>
            <p:blipFill><a:blip r:embed="rId2"/></p:blipFill>{settings}</p:pic>"#
        );
        let bytes = deck_with(
            &[(slide(&body, ""), vec![("rId2", "image", "../media/a.png")])],
            &[
                ("ppt/media/a.png", png()),
                ("ppt/slideLayouts/slideLayout1.xml", layout.as_bytes().to_vec()),
            ],
            "",
        );
        let el = run(&bytes).unwrap()["slides"][0]["elements"][0].clone();
        assert_eq!((&el["x"], &el["y"]), (&400.into(), &100.into()), "{el}");
    }
}

#[test]
fn a_table_with_a_huge_empty_grid_is_left_out() {
    let cols = r#"<a:gridCol w="1000"/>"#.repeat(5000);
    let rows = r#"<a:tr h="1000"/>"#.repeat(5000);
    let body = format!(
        r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="T"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid>{cols}</a:tblGrid>{rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>"#
    );
    let bytes = deck_with(&[(slide(&body, ""), vec![])], &[], "");
    let deck = run(&bytes).unwrap();
    assert_eq!(deck["slides"][0]["elements"].as_array().map(Vec::len), Some(0));
    let issues = deck["report"]["slides"][0]["issues"].to_string();
    assert!(issues.contains("too big to show"), "{issues}");
}

#[test]
fn a_table_uses_the_style_its_deck_brings() {
    let table = |style: &str| {
        let body = format!(
            r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="T"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
            <p:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></p:xfrm>
            <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>
            <a:tblPr><a:tableStyleId>{style}</a:tableStyleId></a:tblPr><a:tblGrid><a:gridCol w="1270000"/></a:tblGrid>
            <a:tr h="1270000"><a:tc><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>"#
        );
        let own = r#"<a:tblStyleLst><a:tblStyle styleId="{OURS}"><a:wholeTbl><a:tcStyle><a:fill>
            <a:solidFill><a:srgbClr val="0A7B3C"/></a:solidFill></a:fill></a:tcStyle></a:wholeTbl></a:tblStyle></a:tblStyleLst>"#;
        let bytes = deck_with(
            &[(slide(&body, ""), vec![])],
            &[
                (
                    "ppt/_rels/presentation.xml.rels",
                    rels(&[
                        ("rId1", "slide", "slides/slide1.xml"),
                        ("rId2", "tableStyles", "tableStyles.xml"),
                    ]),
                ),
                ("ppt/tableStyles.xml", own.as_bytes().to_vec()),
            ],
            "",
        );
        run(&bytes).unwrap()["slides"][0]["elements"][0]["cells"][0][0]["fill"].clone()
    };
    assert_eq!(table("{OURS}"), "#0a7b3c");
    // A style the deck names and doesn't bring gets PowerPoint's usual one.
    assert_eq!(table("{THEIRS}"), table(""));
    assert!(table("").is_string() && table("") != "#0a7b3c");
}

#[test]
fn a_slide_hash_changes_when_its_picture_changes() {
    let hash_with = |pic: Vec<u8>| {
        let bytes = deck_with(
            &[(slide(&pic_xml(3, "rId2", 0), ""), vec![("rId2", "image", "../media/a.png")])],
            &[("ppt/media/a.png", pic)],
            "",
        );
        run(&bytes).unwrap()["slides"][0]["origin"]["hash"].clone()
    };
    let mut other = image::RgbaImage::from_pixel(8, 8, image::Rgba([10, 200, 30, 255]));
    other.put_pixel(0, 0, image::Rgba([0, 0, 0, 255]));
    let mut buf = Cursor::new(Vec::new());
    other.write_to(&mut buf, image::ImageFormat::Png).unwrap();
    assert_eq!(hash_with(png()), hash_with(png()));
    assert_ne!(hash_with(png()), hash_with(buf.into_inner()));
}


/// A deck whose files each name their own picture `rId2`: the slide's is red, the
/// layout's green, the master's blue, the theme's yellow and a diagram drawing's white.
/// What a part names has to be looked for among that part's own pictures.
const OWN_PICTURES: [(&str, [u8; 3]); 5] = [
    ("slide", [255, 0, 0]),
    ("layout", [0, 255, 0]),
    ("master", [0, 0, 255]),
    ("theme", [255, 255, 0]),
    ("drawing", [255, 255, 255]),
];

fn png_of(rgb: [u8; 3]) -> Vec<u8> {
    let img = image::RgbImage::from_pixel(8, 8, image::Rgb(rgb));
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

/// Converts `slides` in a deck where every part has its own `rId2`, with these files
/// changed. With `held` false the pictures are named and never brought along.
fn with_own_pictures(slides: &[String], held: bool, changed: &[(&str, String)]) -> Vec<u8> {
    let own = |part: &str| format!("../media/{part}.png");
    let (of_slide, of_layout) = (own("slide"), own("layout"));
    let (of_master, of_theme) = (own("master"), own("theme"));
    let of_drawing = own("drawing");
    let slides: Vec<(String, Vec<Rel>)> = slides
        .iter()
        .map(|xml| {
            let rels = vec![
                ("rId2", "image", of_slide.as_str()),
                ("rId5", "diagramData", "../diagrams/data1.xml"),
                ("rId6", "diagramDrawing", "../diagrams/drawing1.xml"),
            ];
            (xml.clone(), rels)
        })
        .collect();
    let mut files: Vec<(String, Vec<u8>)> = vec![
        (
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels".into(),
            rels(&[
                ("rId1", "slideMaster", "../slideMasters/slideMaster1.xml"),
                ("rId2", "image", &of_layout),
            ]),
        ),
        (
            "ppt/slideMasters/_rels/slideMaster1.xml.rels".into(),
            rels(&[("rId1", "theme", "../theme/theme1.xml"), ("rId2", "image", &of_master)]),
        ),
        ("ppt/theme/_rels/theme1.xml.rels".into(), rels(&[("rId2", "image", &of_theme)])),
        ("ppt/diagrams/_rels/drawing1.xml.rels".into(), rels(&[("rId2", "image", &of_drawing)])),
    ];
    if held {
        for (part, rgb) in OWN_PICTURES {
            files.push((format!("ppt/media/{part}.png"), png_of(rgb)));
        }
    }
    files.extend(changed.iter().map(|(name, xml)| ((*name).to_string(), xml.clone().into_bytes())));
    let refs: Vec<(&str, Vec<u8>)> = files.iter().map(|(n, d)| (n.as_str(), d.clone())).collect();
    deck_with(&slides, &refs, "")
}

/// Which part's picture a stored file holds, going by its colour.
fn whose_picture(bytes: &[u8], src: &Value) -> &'static str {
    let src = src.as_str().unwrap_or("nothing");
    let dir = std::env::temp_dir().join(format!("hark-pptx-test-{}", crate::media::hash16(bytes)));
    let Ok(img) = image::open(dir.join(src)) else {
        return "nothing";
    };
    let got = img.to_rgb8().get_pixel(4, 4).0;
    let near = |a: u8, b: u8| a.abs_diff(b) < 40;
    let found = OWN_PICTURES.iter().find(|(_, rgb)| (0..3).all(|i| near(rgb[i], got[i])));
    found.map_or("another", |(part, _)| part)
}

const DIAGRAM_WORDS: &str = r#"<dgm:dataModel xmlns:dgm="d" xmlns:a="a" xmlns:dsp="s"><dgm:ptLst><dgm:pt><dgm:t>
    <a:p><a:r><a:t>Give</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst>
    <dgm:extLst><dsp:dataModelExt relId="rId6"/></dgm:extLst></dgm:dataModel>"#;

/// A diagram's drawing, with these shapes in it.
fn drawing(shapes: &str) -> String {
    format!(
        r#"<dsp:drawing xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:p="p" xmlns:a="a" xmlns:r="r"><dsp:spTree>
        <dsp:nvGrpSpPr><dsp:cNvPr id="0" name=""/></dsp:nvGrpSpPr><dsp:grpSpPr/>{shapes}</dsp:spTree></dsp:drawing>"#
    )
}

fn filled_box(prefix: &str, fill: &str) -> String {
    format!(
        r#"<{prefix}:sp><{prefix}:nvSpPr><{prefix}:cNvPr id="3" name="Box"/><{prefix}:cNvSpPr/></{prefix}:nvSpPr>
        <{prefix}:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/>{fill}</{prefix}:spPr></{prefix}:sp>"#
    )
}

#[test]
fn a_picture_in_a_diagram_is_the_diagrams_own() {
    let shapes = filled_box("dsp", &picture_fill(r#"r:embed="rId2""#));
    let bytes = with_own_pictures(
        &[slide(&diagram_frame("rId5"), "")],
        true,
        &[
            ("ppt/diagrams/data1.xml", DIAGRAM_WORDS.into()),
            ("ppt/diagrams/drawing1.xml", drawing(&shapes)),
        ],
    );
    let deck = run(&bytes).unwrap();
    let el = &deck["slides"][0]["elements"][0];
    assert_eq!(whose_picture(&bytes, &el["imageFill"]["src"]), "drawing", "{el}");
    // The slide's own things after a diagram still use the slide's own pictures.
    let after = format!("{}{}", diagram_frame("rId5"), pic_xml(9, "rId2", 2_000_000));
    let bytes = with_own_pictures(
        &[slide(&after, "")],
        true,
        &[
            ("ppt/diagrams/data1.xml", DIAGRAM_WORDS.into()),
            ("ppt/diagrams/drawing1.xml", drawing(&shapes)),
        ],
    );
    let deck = run(&bytes).unwrap();
    let el = &deck["slides"][0]["elements"][1];
    assert_eq!(whose_picture(&bytes, &el["src"]), "slide", "{el}");
}

#[test]
fn a_diagram_whose_drawing_is_empty_is_shown_as_its_words() {
    let bytes = with_own_pictures(
        &[slide(&diagram_frame("rId5"), "")],
        true,
        &[
            ("ppt/diagrams/data1.xml", DIAGRAM_WORDS.into()),
            ("ppt/diagrams/drawing1.xml", drawing("")),
        ],
    );
    assert_eq!(shown_and_codes(&bytes), (1, vec!["smartart-no-drawing".to_string()]));
}

/// A placeholder for a sentence, with this fill, in a layout or master.
fn body_box(fill: &str) -> String {
    format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="7" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="4"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm>{fill}</p:spPr></p:sp>"#
    )
}

fn layout_with(shapes: &str) -> String {
    LAYOUT
        .replace(r#"xmlns:a="a">"#, r#"xmlns:a="a" xmlns:r="r">"#)
        .replace("</p:spTree>", &format!("{shapes}</p:spTree>"))
}

fn master_with(shapes: &str) -> String {
    MASTER
        .replace(r#"xmlns:a="a">"#, r#"xmlns:a="a" xmlns:r="r">"#)
        .replace("</p:spTree>", &format!("{shapes}</p:spTree>"))
}

const BODY: &str = r#"<p:sp><p:nvSpPr><p:cNvPr id="5" name="B"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="4"/></p:nvPr></p:nvSpPr><p:spPr/>
  <p:txBody><a:bodyPr/><a:p><a:r><a:t>Sing</a:t></a:r></a:p></p:txBody></p:sp>"#;

/// The files that give a placeholder a picture from the layout, the master and the theme.
fn filled_by(part: &str) -> (String, Vec<(&'static str, String)>) {
    let fill = picture_fill(r#"r:embed="rId2""#);
    let layout = "ppt/slideLayouts/slideLayout1.xml";
    let master = "ppt/slideMasters/slideMaster1.xml";
    match part {
        "layout" => (slide(BODY, ""), vec![(layout, layout_with(&body_box(&fill)))]),
        "master" => (
            slide(BODY, ""),
            vec![(layout, layout_with(&body_box(""))), (master, master_with(&body_box(&fill)))],
        ),
        _ => {
            let styled = filled_box("p", "").replace(
                "</p:sp>",
                r#"<p:style><a:lnRef idx="0"/><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef></p:style></p:sp>"#,
            );
            let formats = format!(
                "<a:fmtScheme><a:fillStyleLst>{fill}</a:fillStyleLst></a:fmtScheme></a:themeElements>"
            );
            let theme = THEME
                .replace(r#"xmlns:a="a">"#, r#"xmlns:a="a" xmlns:r="r">"#)
                .replace("</a:themeElements>", &formats);
            (slide(&styled, ""), vec![("ppt/theme/theme1.xml", theme)])
        }
    }
}

#[test]
fn a_box_that_says_nothing_of_its_corners_keeps_the_layouts() {
    let shape = |adjust: &str| {
        format!(
            r#"<a:prstGeom prst="roundRect"><a:avLst>{adjust}</a:avLst></a:prstGeom><a:solidFill><a:srgbClr val="8064A2"/></a:solidFill>"#
        )
    };
    let layout = layout_with(&body_box(&shape(r#"<a:gd name="adj" fmla="val 50000"/>"#)));
    for (own, radius) in [("", 100), (r#"<a:gd name="adj" fmla="val 10000"/>"#, 20)] {
        let body = BODY.replace("<p:spPr/>", &format!("<p:spPr>{}</p:spPr>", shape(own)));
        let bytes = with_own_pictures(&[slide(&body, "")], false, &[("ppt/slideLayouts/slideLayout1.xml", layout.clone())]);
        let el = run(&bytes).unwrap()["slides"][0]["elements"][0].clone();
        assert_eq!(el["radius"].as_f64(), Some(f64::from(radius)), "{el}");
    }
}

#[test]
fn a_picture_fill_comes_from_the_file_that_sets_it() {
    for part in ["layout", "master", "theme"] {
        let (xml, files) = filled_by(part);
        let bytes = with_own_pictures(&[xml], true, &files);
        let deck = run(&bytes).unwrap();
        let el = &deck["slides"][0]["elements"][0];
        assert_eq!(whose_picture(&bytes, &el["imageFill"]["src"]), part, "{el}");
        assert_eq!(codes(&deck, 0), [""; 0], "{part}");
    }
}

#[test]
fn a_lost_picture_the_slides_share_is_reported_once() {
    for part in ["layout", "master", "theme"] {
        let (xml, files) = filled_by(part);
        let bytes = with_own_pictures(&[xml.clone(), xml], false, &files);
        let deck = run(&bytes).unwrap();
        assert_eq!(codes(&deck, 0), ["image-missing"], "{part}");
        assert_eq!(codes(&deck, 1), [""; 0], "{part}");
    }
}

#[test]
fn a_drawing_hark_can_only_partly_draw_is_reported_once() {
    use crate::emf::tests::{emf, ints, rec};
    // Record 120 is a kind Hark doesn't draw.
    let part = emf(&[rec(120, &[0; 8]), rec(43, &ints(&[0, 0, 5, 5]))]);
    let whole = emf(&[rec(43, &ints(&[0, 0, 5, 5]))]);
    let own = |file: &str| {
        let fill = picture_fill(r#"r:embed="rId2""#);
        let background = format!("<p:cSld><p:bg><p:bgPr>{fill}</p:bgPr></p:bg>");
        let shape = TITLE.replace("<p:spPr/>", &format!("<p:spPr>{fill}</p:spPr>"));
        let body = format!("{}{shape}", pic_xml(8, "rId2", 0));
        let xml = slide(&body, "").replace("<p:cSld>", &background);
        let target = format!("../media/{file}.emf");
        let deck = deck_with(
            &[(xml, vec![("rId2", "image", target.as_str())])],
            &[("ppt/media/part.emf", part.clone()), ("ppt/media/whole.emf", whole.clone())],
            "",
        );
        run(&deck).unwrap()
    };
    assert_eq!(codes(&own("whole"), 0), [""; 0]);
    let deck = own("part");
    // The background, the picture and the shape's fill.
    assert_eq!(codes(&deck, 0), ["picture-partial"; 3]);
    let of: Vec<_> = deck["report"]["slides"][0]["issues"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["code"] == "picture-partial")
        .map(|i| i["elementId"].clone())
        .collect();
    let elements = &deck["slides"][0]["elements"];
    assert_eq!(of, [Value::Null, elements[0]["id"].clone(), elements[1]["id"].clone()]);

    // One on the layout is said once for all its slides.
    let master = ("rId1", "slideMaster", "../slideMasters/slideMaster1.xml");
    let files = [
        ("ppt/slideLayouts/slideLayout1.xml", layout_with(&pic_xml(8, "rId2", 0)).into_bytes()),
        (
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            rels(&[master, ("rId2", "image", "../media/part.emf")]),
        ),
        ("ppt/media/part.emf", part),
    ];
    let slides = [(slide(BODY, ""), vec![]), (slide(BODY, ""), vec![])];
    let deck = run(&deck_with(&slides, &files, "")).unwrap();
    assert_eq!(codes(&deck, 0), ["picture-partial"]);
    assert_eq!(codes(&deck, 1), [""; 0]);
}

/// A master whose lists are marked with a picture.
fn master_with_picture_bullets() -> String {
    master_with("").replace(
        "<p:bodyStyle><a:lvl1pPr>",
        r#"<p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900"><a:buBlip><a:blip r:embed="rId2"/></a:buBlip>"#,
    )
}

fn three_points() -> String {
    let point = "<a:p><a:r><a:t>Sing</a:t></a:r></a:p>";
    BODY.replace(point, &point.repeat(3))
        .replace("<p:spPr/>", r#"<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr>"#)
}

#[test]
fn a_picture_bullet_comes_from_the_file_that_sets_it() {
    let master = ("ppt/slideMasters/slideMaster1.xml", master_with_picture_bullets());
    let bytes = with_own_pictures(&[slide(&three_points(), "")], true, &[master]);
    let deck = run(&bytes).unwrap();
    let el = &deck["slides"][0]["elements"][0];
    let bullet = &el["paragraphs"][0]["bullet"];
    assert_eq!(whose_picture(&bytes, &bullet["image"]), "master", "{el}");
}

#[test]
fn a_lost_picture_bullet_is_reported_once() {
    let master = ("ppt/slideMasters/slideMaster1.xml", master_with_picture_bullets());
    let own = three_points()
        .replace("<a:p>", r#"<a:p><a:pPr><a:buBlip><a:blip r:embed="rId2"/></a:buBlip></a:pPr>"#);
    for (what, body, files) in [
        ("the master's bullet", three_points(), vec![master]),
        ("the slide's own bullet", own, vec![]),
    ] {
        let deck = run(&with_own_pictures(&[slide(&body, "")], false, &files)).unwrap();
        assert_eq!(codes(&deck, 0), ["image-missing"], "{what}");
        assert_eq!(deck["slides"][0]["elements"].as_array().unwrap().len(), 1, "{what}");
    }
}

#[test]
fn a_slide_zoom_or_a_3d_model_is_shown_as_its_picture() {
    let zoom = newer_chart(
        r#"<a:graphicData uri="http://schemas.microsoft.com/office/powerpoint/2016/slidezoom"><pslz:sldZm xmlns:pslz="z"/></a:graphicData>"#,
    );
    let model = newer_chart(
        r#"<a:graphicData uri="http://schemas.microsoft.com/office/drawing/2017/model3d"><am3d:model3d xmlns:am3d="m"/></a:graphicData>"#,
    );
    for body in [&zoom, &model] {
        let bytes = with_own_pictures(&[slide(body, "")], true, &[]);
        let deck = run(&bytes).unwrap();
        let el = &deck["slides"][0]["elements"][0];
        assert_eq!((&el["type"], &el["what"]), (&"preview".into(), &"other".into()), "{el}");
        assert_eq!(whose_picture(&bytes, &el["src"]), "slide", "{el}");
    }
    // Saved with no picture, there's nothing to show and that's said.
    let bare = format!("{}</mc:AlternateContent>", &zoom[..zoom.find("<mc:Fallback>").unwrap()]);
    let got = shown_and_codes(&with_own_pictures(&[slide(&bare, "")], true, &[]));
    assert_eq!(got, (0, vec!["object-dropped".to_string()]));
}

#[test]
fn pictures_behind_a_table_are_reported_once() {
    let fill = picture_fill(r#"r:embed="rId2""#);
    let cell = |fill: &str| {
        format!("<a:tc><a:txBody><a:bodyPr/><a:p/></a:txBody><a:tcPr>{fill}</a:tcPr></a:tc>")
    };
    let table = |pr: &str, cells: &str| {
        let columns = r#"<a:gridCol w="600000"/>"#.repeat(2);
        object_frame(
            "drawingml/2006/table",
            &format!(
                r#"<a:tbl><a:tblPr>{pr}</a:tblPr><a:tblGrid>{columns}</a:tblGrid><a:tr h="600000">{cells}</a:tr></a:tbl>"#
            ),
        )
    };
    for (what, body, said) in [
        ("two cells", table("", &cell(&fill).repeat(2)), 1),
        ("the whole table", table(&fill, &cell("").repeat(2)), 1),
        ("both", table(&fill, &cell(&fill).repeat(2)), 1),
        ("neither", table("", &cell("").repeat(2)), 0),
    ] {
        let (shown, codes) = shown_and_codes(&with_own_pictures(&[slide(&body, "")], true, &[]));
        assert_eq!((shown, codes.len()), (1, said), "{what}: {codes:?}");
    }
}

#[test]
fn a_linked_video_with_no_picture_is_reported_once() {
    let video = |rid: &str| {
        pic_xml(4, rid, 0).replace("<p:nvPr/>", r#"<p:nvPr><a:videoFile r:link="rId3"/></p:nvPr>"#)
    };
    let linked = ("rId3", "video\" TargetMode=\"External", "file:///C:/clip.mp4");
    let deck = |rid: &str| {
        let rels = vec![linked, ("rId2", "image", "../media/a.png")];
        let bytes =
            deck_with(&[(slide(&video(rid), ""), rels)], &[("ppt/media/a.png", png())], "");
        run(&bytes).unwrap()
    };
    let kept = deck("rId2");
    assert_eq!(codes(&kept, 0), ["linked-media"]);
    assert_eq!(kept["slides"][0]["elements"].as_array().unwrap().len(), 1);
    let gone = deck("rId9");
    assert_eq!(codes(&gone, 0), ["linked-media"]);
    assert_eq!(gone["slides"][0]["elements"].as_array().unwrap().len(), 0);
    // Nothing of it was kept, so the note can't say its picture was.
    let said = gone["report"]["slides"][0]["issues"].to_string();
    assert!(!said.contains("picture is kept"), "{said}");
}

#[test]
fn a_picture_with_no_place_goes_where_the_master_puts_it_or_is_reported() {
    let body = r#"<p:pic><p:nvPicPr><p:cNvPr id="5" name="P"/><p:cNvPicPr/><p:nvPr><p:ph type="body" idx="4"/></p:nvPr></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/></p:blipFill><p:spPr/></p:pic>"#;
    let nowhere = body_box("").replace(
        r#"<a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm>"#,
        "",
    );
    assert!(!nowhere.contains("xfrm"));
    let layout = ("ppt/slideLayouts/slideLayout1.xml", layout_with(&nowhere));
    let placed = body_box("").replace(r#"x="0" y="0""#, r#"x="2540000" y="635000""#);
    let master = ("ppt/slideMasters/slideMaster1.xml", master_with(&placed));

    let bytes = with_own_pictures(&[slide(body, "")], true, &[layout.clone(), master]);
    let el = run(&bytes).unwrap()["slides"][0]["elements"][0].clone();
    assert_eq!((&el["x"], &el["y"]), (&400.into(), &100.into()), "{el}");

    let bytes = with_own_pictures(&[slide(body, "")], true, &[layout]);
    assert_eq!(shown_and_codes(&bytes), (0, vec!["object-dropped".to_string()]));
}

#[test]
fn a_picture_cut_short_by_an_earlier_import_is_written_again() {
    let bytes = deck_with(
        &[(slide(&pic_xml(3, "rId2", 0), ""), vec![("rId2", "image", "../media/a.png")])],
        &[("ppt/media/a.png", png())],
        "",
    );
    let stored = |deck: &Value| {
        let src = deck["slides"][0]["elements"][0]["src"].as_str().unwrap().to_string();
        let dir = format!("hark-pptx-test-{}", crate::media::hash16(&bytes));
        std::env::temp_dir().join(dir).join(src)
    };
    let file = stored(&run(&bytes).unwrap());
    let whole = std::fs::read(&file).unwrap();
    // The computer lost power while the picture was being written.
    std::fs::write(&file, &whole[..whole.len() / 2]).unwrap();
    assert_eq!(stored(&run(&bytes).unwrap()), file);
    assert_eq!(std::fs::read(&file).unwrap(), whole);
}

#[test]
fn a_video_that_cannot_be_read_is_not_called_a_picture() {
    // The deck names the clip and doesn't hold it.
    let body = r#"<p:pic><p:nvPicPr><p:cNvPr id="4" name="V"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rId3"/></p:nvPr></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/><a:stretch/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm></p:spPr></p:pic>"#;
    let bytes = deck_with(
        &[(
            slide(body, ""),
            vec![("rId2", "image", "../media/a.png"), ("rId3", "video", "../media/clip.mp4")],
        )],
        &[("ppt/media/a.png", png())],
        "",
    );
    let deck = run(&bytes).unwrap();
    let issues = &deck["report"]["slides"][0]["issues"];
    assert_eq!(codes(&deck, 0), ["image-missing"], "{issues}");
    let said = issues.to_string();
    assert!(said.contains("video"), "{said}");
    assert!(!said.contains("picture"), "{said}");
}

#[test]
fn a_deck_tells_powerpoints_own_id_of_each_slide() {
    let page = || (slide("", ""), vec![]);
    let deck = deck_with(&[page(), page(), page()], &[], "");
    assert_eq!(slide_ids(Cursor::new(deck)), [256, 257, 258]);

    let moved = r#"<x:presentation xmlns:x="http://schemas.openxmlformats.org/presentationml/2006/main">
        <x:sldIdLst><x:sldId id="258"/><x:sldId id="256"/></x:sldIdLst></x:presentation>"#;
    let deck = deck_with(&[], &[("ppt/presentation.xml", moved.into())], "");
    assert_eq!(slide_ids(Cursor::new(deck)), [258, 256]);
}

#[test]
fn a_deck_that_hides_one_slides_id_tells_none() {
    let list = r#"<p:presentation xmlns:p="p"><p:sldIdLst><p:sldId id="256"/><p:sldId/></p:sldIdLst></p:presentation>"#;
    let deck = deck_with(&[], &[("ppt/presentation.xml", list.into())], "");
    assert!(slide_ids(Cursor::new(deck)).is_empty());
    assert!(slide_ids(Cursor::new(tiny_zip())).is_empty());
    assert!(slide_ids(Cursor::new(b"not a deck")).is_empty());
}

#[test]
fn an_oval_holding_only_words_stays_an_oval_and_an_empty_one_is_nothing() {
    let oval = |words: &str| {
        let body = format!(
            r#"<p:sp><p:nvSpPr><p:cNvPr id="5" name="Oval"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="952500"/></a:xfrm>
            <a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
            <p:txBody><a:bodyPr/><a:p>{words}</a:p></p:txBody></p:sp>"#
        );
        let deck = run(&deck_with(&[(slide(&body, ""), vec![])], &[], "")).unwrap();
        deck["slides"][0]["elements"].as_array().unwrap().clone()
    };
    let kept = oval("<a:r><a:t>Welcome</a:t></a:r>");
    assert_eq!(kept.len(), 1, "{kept:?}");
    assert_eq!(kept[0]["type"], "shape", "{kept:?}");
    assert!(kept[0].to_string().contains("Welcome"), "{kept:?}");
    assert!(oval("").is_empty());
}

#[test]
fn a_deck_whose_slide_size_is_nought_gets_the_usual_wide_one() {
    for (size, wanted) in [
        (r#"<p:sldSz cx="9144000" cy="6858000"/>"#, (9_144_000.0, 6_858_000.0)),
        (r#"<p:sldSz cx="0" cy="6000000"/>"#, (12_192_000.0, 6_858_000.0)),
        (r#"<p:sldSz cx="9144000" cy="0"/>"#, (12_192_000.0, 6_858_000.0)),
        ("", (12_192_000.0, 6_858_000.0)),
    ] {
        let xml = format!(r#"<p:presentation xmlns:p="x">{size}</p:presentation>"#);
        let root = crate::xml::parse_xml(xml.as_bytes()).unwrap();
        assert_eq!(crate::slide_size(&root), wanted, "{size}");
    }
}
