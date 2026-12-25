//! Imports `.pptx` files as editable decks. The converter is the `hark-pptx`
//! crate. Pictures and videos go straight into the deck picture store as
//! `deck-media/<hash>.<ext>` files, and the fonts a file embeds join the deck
//! fonts. Rendering a file in the real app that made it is `pptx.rs`.

use std::path::Path;

use serde_json::Value;
use tauri::{AppHandle, Runtime};

use super::upload::{in_place, Upload};

/// Add the file's fonts to the deck fonts, leaving out families this computer
/// already has: a face embedded as a subset would otherwise hide the full one.
/// Returns how many faces were new.
fn install_fonts(root: &Path, bytes: &[u8], installed: &dyn Fn(&str) -> bool) -> usize {
    let mut added = 0;
    for face in hark_pptx::embedded_fonts(bytes) {
        if installed(&face.family) {
            continue;
        }
        match hark_decks::add_font(root, &face.family, face.weight, face.style, &face.data) {
            Ok(true) => added += 1,
            Ok(false) => {}
            Err(e) => log::warn!("[pptx] left out the font {}: {e}", face.family),
        }
    }
    added
}

/// Log what the converter had to leave out or guess, one line per kind of issue.
fn log_report(report: &Value) {
    let source = report["source"].as_str().unwrap_or("a deck");
    let mut counts = std::collections::BTreeMap::<&str, usize>::new();
    for slide in report["slides"].as_array().into_iter().flatten() {
        for issue in slide["issues"].as_array().into_iter().flatten() {
            *counts.entry(issue["code"].as_str().unwrap_or("other")).or_default() += 1;
        }
    }
    log::info!(
        "[pptx] converted {source} in {} ms, pictures in {} ms",
        report["ms"]["convert"],
        report["ms"]["media"]
    );
    for (code, n) in counts {
        log::info!("[pptx] {source}: {code} x{n}");
    }
}

/// Dates PowerPoint would have kept up to date, by the numbers of their slides.
fn fixed_dates(slides: &[usize]) -> Option<String> {
    let on = match slides {
        [] => return None,
        [n] => return Some(format!("A date on slide {n} won't update by itself.")),
        [a, b] => format!("slides {a} and {b}"),
        [a, b, c] => format!("slides {a}, {b} and {c}"),
        more => format!("{} slides", more.len()),
    };
    Some(format!("Dates on {on} won't update by themselves."))
}

/// What the operator should check after an import: slides or objects that were left
/// out, pictures and charts that lost some of their look, and dates that stay put.
/// Guesses that keep the slide looking right, like a changed transition, stay in the log.
fn import_note(report: &Value) -> Option<String> {
    let (mut blank, mut left_out, mut partial, mut charts) = (0usize, 0usize, false, 0usize);
    let mut dated = Vec::new();
    for (i, slide) in report["slides"].as_array().into_iter().flatten().enumerate() {
        for issue in slide["issues"].as_array().into_iter().flatten() {
            match issue["code"].as_str() {
                Some("slide-failed") => blank += 1,
                Some("too-many-elements" | "object-dropped" | "image-missing" | "linked-media") => {
                    left_out += 1;
                }
                Some("picture-partial") => partial = true,
                Some("chart-partial") => charts += 1,
                Some("date-fixed") if dated.last() != Some(&(i + 1)) => dated.push(i + 1),
                _ => {}
            }
        }
    }
    let plural = |n: usize, one: &str, many: &str| if n == 1 { format!("1 {one}") } else { format!("{n} {many}") };
    let mut parts = Vec::new();
    if blank > 0 {
        parts.push(format!("{} couldn't be read and became blank.", plural(blank, "slide", "slides")));
    }
    if left_out > 0 {
        parts.push(format!("{} left out.", plural(left_out, "picture or object was", "pictures or objects were")));
    }
    // One drawing on a layout is named on every slide that shows it, so a
    // count would say more than there are.
    if partial {
        parts.push("Some pictures may look different.".into());
    }
    if charts > 0 {
        parts.push(format!("{} may look different.", plural(charts, "chart", "charts")));
    }
    parts.extend(fixed_dates(&dated));
    (!parts.is_empty()).then(|| format!("{} Check the deck before the service.", parts.join(" ")))
}

/// The deck in `bytes` as JSON, and how many font faces it added. An error is
/// the reason alone, since the page names the file.
fn deck_json(root: &Path, name: &str, bytes: &[u8], installed: &dyn Fn(&str) -> bool) -> Result<(String, usize), String> {
    let opts = hark_pptx::ConvertOptions {
        source_name: name,
        media_dir: &hark_decks::media_dir(root),
        media_prefix: hark_decks::MEDIA_FOLDER,
    };
    let mut deck = hark_pptx::convert(bytes, &opts).map_err(|e| match e {
        hark_pptx::ConvertError::Storage(e) => {
            format!("Hark couldn't save this deck's pictures: {}", hark_decks::disk_reason(&e))
        }
        e => e.to_string(),
    })?;
    if let Some(d) = deck.as_object_mut() {
        if let Some(report) = d.remove("report") {
            log_report(&report);
            if let Some(note) = import_note(&report) {
                d.insert("importNote".into(), Value::from(note));
            }
        }
    }
    let fonts = install_fonts(root, bytes, installed);
    Ok((serde_json::to_string(&deck).map_err(|e| e.to_string())?, fonts))
}

/// Convert the file in `bytes`, then tell the windows if any fonts arrived.
fn import<R: Runtime>(app: &AppHandle<R>, name: &str, bytes: &[u8]) -> Result<String, String> {
    use tauri::Emitter;
    let root = super::decks::root(app)?;
    let system = super::harkpres::system_faces();
    let (json, fonts) = deck_json(&root, name, bytes, &|family| !system(family).is_empty())?;
    if fonts > 0 {
        if let Err(e) = app.emit(super::harkpres::FONTS_CHANGED, ()) {
            log::warn!("[pptx] couldn't tell the windows about new fonts: {e}");
        }
    }
    Ok(json)
}

fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map_or_else(|| path.to_owned(), |n| n.to_string_lossy().into_owned())
}

/// The bytes of the `.pptx` at `path`. One longer than `most` is refused by its length,
/// before any of it takes up memory.
fn read_deck(path: &Path, most: u64) -> Result<Vec<u8>, String> {
    let unread = |e: std::io::Error| format!("Hark couldn't read this file: {}", hark_decks::disk_reason(&e));
    if std::fs::metadata(path).map_err(unread)?.len() > most {
        return Err(hark_pptx::ConvertError::TooLarge.to_string());
    }
    std::fs::read(path).map_err(unread)
}

/// Import the `.pptx` at `path` as an editable deck.
#[tauri::command]
pub async fn import_pptx<R: Runtime>(app: AppHandle<R>, path: String) -> Result<String, String> {
    super::decks::blocking(move || {
        let bytes = read_deck(Path::new(&path), hark_pptx::MAX_COMPRESSED)?;
        import(&app, &file_name(&path), &bytes)
    })
    .await
}

/// Import a dropped `.pptx` as an editable deck.
#[tauri::command(async)]
#[expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
pub fn import_pptx_bytes<R: Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let file = Upload::of(&request)?;
    in_place("The import stopped unexpectedly. Try again.", || import(&app, &file.name, file.bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_app::{Folder, Hark};
    use base64::Engine;
    use serde_json::json;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn picture() -> (&'static str, Vec<u8>) {
        let png = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
            .unwrap();
        ("ppt/media/image1.png", png)
    }

    /// A font of symbols: its letters lose their table, and one with only some letters is left out.
    fn font() -> (&'static str, Vec<u8>) {
        let mut face = include_bytes!("../../crates/decks/tests/fixtures/HarkTestSans.ttf").to_vec();
        let letters = face.windows(4).position(|tag| tag == b"cmap").unwrap();
        face[letters..letters + 4].copy_from_slice(b"cmaq");
        ("ppt/fonts/font1.fntdata", face)
    }

    /// A one-slide deck that names one picture and one font, holding the ones in `with`.
    fn deck(with: &[(&str, Vec<u8>)]) -> Vec<u8> {
        let ct = br#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#;
        let root_rels = br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>"#;
        let pres = br#"<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:embeddedFontLst><p:embeddedFont><p:font typeface="Hark Test Sans"/><p:regular r:id="rId3"/></p:embeddedFont></p:embeddedFontLst></p:presentation>"#;
        let pres_rels = br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="fonts/font1.fntdata"/></Relationships>"#;
        let slide = br#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree>
            <p:pic><p:nvPicPr><p:cNvPr id="2" name="P"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch/></p:blipFill>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr></p:pic>
            <p:sp><p:nvSpPr><p:cNvPr id="3" name="T"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="2540000"/><a:ext cx="6350000" cy="635000"/></a:xfrm></p:spPr>
            <p:txBody><a:bodyPr/><a:p><a:r><a:t>Grace</a:t></a:r></a:p></p:txBody></p:sp>
            </p:spTree></p:cSld></p:sld>"#;
        let slide_rels = br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>"#;
        let mut buf = Vec::new();
        {
            let mut zip = ZipWriter::new(std::io::Cursor::new(&mut buf));
            let opts = SimpleFileOptions::default();
            let parts: [(&str, &[u8]); 6] = [
                ("[Content_Types].xml", ct),
                ("_rels/.rels", root_rels),
                ("ppt/presentation.xml", pres),
                ("ppt/_rels/presentation.xml.rels", pres_rels),
                ("ppt/slides/slide1.xml", slide),
                ("ppt/slides/_rels/slide1.xml.rels", slide_rels),
            ];
            for (name, data) in parts.into_iter().chain(with.iter().map(|(name, data)| (*name, &**data))) {
                zip.start_file(name, opts).unwrap();
                zip.write_all(data).unwrap();
            }
            zip.finish().unwrap();
        }
        buf
    }

    #[test]
    fn pictures_land_in_the_deck_picture_store() {
        let root = Folder::new();
        let (json, fonts) = deck_json(&root, "talk.pptx", &deck(&[picture()]), &|_| false).unwrap();
        assert_eq!(fonts, 0);
        let deck: Value = serde_json::from_str(&json).unwrap();
        assert_eq!(deck["version"], 2);
        assert!(deck.get("report").is_none(), "the report stays in the log");
        assert!(deck.get("importNote").is_none(), "nothing was left out");
        assert!(deck.get("origin").is_none());
        let els = deck["slides"][0]["elements"].as_array().unwrap();
        let pic = els.iter().find(|e| e["type"] == "image").unwrap();
        let src = pic["src"].as_str().unwrap();
        assert!(hark_decks::is_media_ref(src), "{src}");
        assert!(root.join(src).is_file());
        assert!(!json.contains("data:image"));
        let text = els.iter().find(|e| e["type"] == "text").unwrap();
        assert_eq!(text["text"], "Grace");
    }

    #[test]
    fn a_file_that_is_not_a_deck_says_so() {
        let root = Folder::new();
        let err = deck_json(&root, "notes.pptx", b"hello", &|_| false).unwrap_err();
        assert_eq!(err, "This file isn't a PowerPoint deck.");
    }

    #[test]
    fn the_note_counts_what_was_left_out_and_skips_guesses() {
        let report = json!({"slides": [
            {"issues": [{"code": "slide-failed"}]},
            {"issues": [{"code": "image-missing"}, {"code": "object-dropped"}, {"code": "transition-changed"}]},
            {"issues": [{"code": "linked-media"}, {"code": "too-many-elements"}]},
        ]});
        assert_eq!(
            import_note(&report).as_deref(),
            Some("1 slide couldn't be read and became blank. 4 pictures or objects were left out. Check the deck before the service.")
        );
        let guesses = json!({"slides": [{"issues": [{"code": "wordart"}, {"code": "font-missing"}]}]});
        assert_eq!(import_note(&guesses), None);
        let partial = json!({"slides": [{"issues": [{"code": "picture-partial"}, {"code": "picture-partial"}]}]});
        assert_eq!(import_note(&partial).as_deref(), Some("Some pictures may look different. Check the deck before the service."));
    }

    #[test]
    fn the_note_names_charts_that_lost_some_of_their_look() {
        let deck = |charts: usize| {
            let issues = vec![json!({"code": "chart-partial"}); charts];
            import_note(&json!({"slides": [{"issues": issues}]})).unwrap()
        };
        assert_eq!(deck(1), "1 chart may look different. Check the deck before the service.");
        assert_eq!(deck(2), "2 charts may look different. Check the deck before the service.");
    }

    #[test]
    fn the_note_says_which_slides_have_a_date_that_stays_put() {
        let deck = |dated: &[usize]| {
            let date = json!({"code": "date-fixed"});
            let slides: Vec<_> = (1..=9)
                .map(|n| json!({"issues": if dated.contains(&n) { vec![&date, &date] } else { Vec::new() }}))
                .collect();
            import_note(&json!({"slides": slides})).unwrap()
        };
        assert_eq!(deck(&[3]), "A date on slide 3 won't update by itself. Check the deck before the service.");
        assert_eq!(deck(&[3, 5]), "Dates on slides 3 and 5 won't update by themselves. Check the deck before the service.");
        assert_eq!(deck(&[1, 3, 5]), "Dates on slides 1, 3 and 5 won't update by themselves. Check the deck before the service.");
        assert_eq!(deck(&[1, 2, 3, 4]), "Dates on 4 slides won't update by themselves. Check the deck before the service.");
    }

    #[test]
    fn a_file_too_big_to_open_is_refused_by_its_length() {
        let root = Folder::new();
        let path = root.join("Sunday.pptx");
        std::fs::write(&path, b"hello").unwrap();
        assert_eq!(read_deck(&path, 5).unwrap(), b"hello");
        assert_eq!(read_deck(&path, 4).unwrap_err(), "This deck is too large to open.");
    }

    #[test]
    fn file_names_come_from_the_path() {
        assert_eq!(file_name("/home/a/Sunday.pptx"), "Sunday.pptx");
        assert_eq!(file_name("Sunday.pptx"), "Sunday.pptx");
    }

    #[test]
    fn a_picked_and_a_dropped_deck_open_the_same_and_say_what_to_check() {
        let hark = Hark::new();
        let fonts = hark.listen(super::super::harkpres::FONTS_CHANGED);
        let opened = |answer: Result<Value, Value>| -> Value { serde_json::from_str(answer.unwrap().as_str().unwrap()).unwrap() };
        // Its picture is missing.
        let bytes = deck(&[font()]);
        let path = hark.folder.join("Sunday.pptx");
        std::fs::write(&path, &bytes).unwrap();

        let picked = opened(hark.ask("import_pptx", json!({ "path": path })));
        assert_eq!(fonts.so_far().len(), 1, "the other windows load its font");
        let dropped = opened(hark.drop_file("import_pptx_bytes", "Sunday.pptx", &bytes));
        for deck in [&picked, &dropped] {
            assert_eq!(deck["title"], "Sunday");
            assert_eq!(deck["importNote"], "1 picture or object was left out. Check the deck before the service.");
            assert_eq!(deck["slides"][0]["elements"][0]["text"], "Grace");
        }
        assert!(fonts.so_far().is_empty(), "its font is already here");
    }

    #[test]
    fn a_file_that_can_not_be_opened_says_why_however_it_came() {
        let hark = Hark::new();
        let path = hark.folder.join("notes.pptx");
        let gone = hark.ask("import_pptx", json!({ "path": path })).unwrap_err();
        assert!(gone.as_str().unwrap().starts_with("Hark couldn't read this file: "), "{gone}");
        std::fs::write(&path, b"hello").unwrap();
        let not_a_deck = "This file isn't a PowerPoint deck.";
        assert_eq!(hark.ask("import_pptx", json!({ "path": path })).unwrap_err(), not_a_deck);
        assert_eq!(hark.drop_file("import_pptx_bytes", "notes.pptx", b"hello").unwrap_err(), not_a_deck);
    }
}
