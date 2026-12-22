//! Imports `.pptx` files as editable decks. The converter is the `hark-pptx`
//! crate. Pictures and videos go straight into the deck picture store as
//! `deck-media/<hash>.<ext>` files, and the fonts a file embeds join the deck
//! fonts. Rendering a file in the real app that made it is `pptx.rs`.

use std::path::Path;

use serde::Deserialize;
use serde_json::Value;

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

/// What the operator should check after an import, when slides or objects
/// were left out. Guesses that keep the slide looking right, like a changed
/// transition, stay in the log.
fn import_note(report: &Value) -> Option<String> {
    let (mut blank, mut left_out) = (0usize, 0usize);
    for slide in report["slides"].as_array().into_iter().flatten() {
        for issue in slide["issues"].as_array().into_iter().flatten() {
            match issue["code"].as_str() {
                Some("slide-failed") => blank += 1,
                Some("too-many-elements" | "object-dropped" | "image-missing" | "linked-media") => {
                    left_out += 1;
                }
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
    (!parts.is_empty()).then(|| format!("{} Check the deck before the service.", parts.join(" ")))
}

/// One imported deck as JSON, and how many font faces it added.
fn deck_json(root: &Path, name: &str, bytes: &[u8], installed: &dyn Fn(&str) -> bool) -> Result<(String, usize), String> {
    let opts = hark_pptx::ConvertOptions {
        source_name: name,
        media_dir: &hark_decks::media_dir(root),
        media_prefix: hark_decks::MEDIA_FOLDER,
    };
    let mut deck = hark_pptx::convert(bytes, &opts).map_err(|e| match e {
        hark_pptx::ConvertError::Storage(e) => {
            format!("{name}: Hark couldn't save this deck's pictures: {}", hark_decks::disk_reason(&e))
        }
        e => format!("{name}: {e}"),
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

/// Reads one file the operator picked, giving its name and bytes.
type ReadFile<T> = fn(&T) -> Result<(String, Vec<u8>), String>;

/// Import each file with `read`, then tell the windows if any fonts arrived.
async fn import_all<T: Send + 'static>(app: &tauri::AppHandle, items: Vec<T>, read: ReadFile<T>) -> Result<Vec<String>, String> {
    use tauri::Emitter;
    let root = super::decks::root(app)?;
    let (decks, fonts) = super::decks::blocking(move || {
        let system = super::harkpres::system_faces();
        let installed = |family: &str| !system(family).is_empty();
        let mut decks = Vec::with_capacity(items.len());
        let mut fonts = 0;
        for item in &items {
            match read(item).and_then(|(name, bytes)| deck_json(&root, &name, &bytes, &installed)) {
                Ok((json, added)) => {
                    decks.push(json);
                    fonts += added;
                }
                // Fonts from the files before this one are kept, so the
                // windows still hear about them.
                Err(e) => return Ok((Err(e), fonts)),
            }
        }
        Ok::<_, String>((Ok(decks), fonts))
    })
    .await?;
    if fonts > 0 {
        if let Err(e) = app.emit(super::harkpres::FONTS_CHANGED, ()) {
            log::warn!("[pptx] couldn't tell the windows about new fonts: {e}");
        }
    }
    decks
}

fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map_or_else(|| path.to_string(), |n| n.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn import_pptx(app: tauri::AppHandle, paths: Vec<String>) -> Result<Vec<String>, String> {
    import_all(&app, paths, |p| {
        let name = file_name(p);
        let bytes =
            std::fs::read(p).map_err(|e| format!("Hark couldn't read {name}: {}", hark_decks::disk_reason(&e)))?;
        Ok((name, bytes))
    })
    .await
}

#[derive(Deserialize)]
pub struct PptxUpload {
    name: String,
    /// Base64-encoded file contents.
    data: String,
}

#[tauri::command]
pub async fn import_pptx_bytes(app: tauri::AppHandle, files: Vec<PptxUpload>) -> Result<Vec<String>, String> {
    import_all(&app, files, |f| {
        Ok((f.name.clone(), super::upload::decode(&f.name, &f.data)?))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    /// A one-slide deck with one picture.
    fn deck_with_picture() -> Vec<u8> {
        let png = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
            .unwrap();
        let ct = br#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#;
        let root_rels = br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>"#;
        let pres = br#"<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#;
        let pres_rels = br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"#;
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
            let parts: [(&str, &[u8]); 7] = [
                ("[Content_Types].xml", ct),
                ("_rels/.rels", root_rels),
                ("ppt/presentation.xml", pres),
                ("ppt/_rels/presentation.xml.rels", pres_rels),
                ("ppt/slides/slide1.xml", slide),
                ("ppt/slides/_rels/slide1.xml.rels", slide_rels),
                ("ppt/media/image1.png", &png),
            ];
            for (name, data) in parts {
                zip.start_file(name, opts).unwrap();
                zip.write_all(data).unwrap();
            }
            zip.finish().unwrap();
        }
        buf
    }

    fn temp_root() -> std::path::PathBuf {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("hark_pptx_import_{}_{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn pictures_land_in_the_deck_picture_store() {
        let root = temp_root();
        let (json, fonts) = deck_json(&root, "talk.pptx", &deck_with_picture(), &|_| false).unwrap();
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
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_file_that_is_not_a_deck_names_itself_in_the_error() {
        let root = temp_root();
        let err = deck_json(&root, "notes.pptx", b"hello", &|_| false).unwrap_err();
        assert!(err.starts_with("notes.pptx: "), "{err}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_note_counts_what_was_left_out_and_skips_guesses() {
        let report = serde_json::json!({"slides": [
            {"issues": [{"code": "slide-failed"}]},
            {"issues": [{"code": "image-missing"}, {"code": "object-dropped"}, {"code": "transition-changed"}]},
        ]});
        assert_eq!(
            import_note(&report).as_deref(),
            Some("1 slide couldn't be read and became blank. 2 pictures or objects were left out. Check the deck before the service.")
        );
        let guesses = serde_json::json!({"slides": [{"issues": [{"code": "wordart"}, {"code": "font-missing"}]}]});
        assert_eq!(import_note(&guesses), None);
    }

    #[test]
    fn file_names_come_from_the_path() {
        assert_eq!(file_name("/home/a/Sunday.pptx"), "Sunday.pptx");
        assert_eq!(file_name("Sunday.pptx"), "Sunday.pptx");
    }
}
