//! Word, plain text and Markdown notes go to the model as text.
//! PDFs go as documents so the model can read the pages.

use std::fs::File;
use std::io::{Cursor, Read};
use std::path::Path;

use quick_xml::escape::unescape;
use quick_xml::events::Event;
use quick_xml::Reader;
use zip::ZipArchive;

use crate::DesignError;

/// The largest .docx. A sermon with a few pictures is well under this.
pub const MAX_DOCX_BYTES: u64 = 5 * 1024 * 1024;
/// The largest .pdf. Base64 makes it a third bigger, 13.4 MB at the limit, so
/// the request stays far below the 32 MB the service accepts, with room for
/// 40 thumbnails.
pub const MAX_PDF_BYTES: u64 = 10 * 1024 * 1024;
/// The most text sent as notes, in characters: about 15,000 words, which
/// is a long sermon, and about 25,000 input tokens.
pub const MAX_TEXT_CHARS: usize = 100_000;
/// The most XML unpacked from a .docx, so a small file can't expand into
/// gigabytes.
const MAX_XML_BYTES: u64 = 40 * 1024 * 1024;

/// What was read from the file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Notes {
    /// Word paragraphs or the original plain text or Markdown.
    Text(String),
    /// A .pdf, as the bytes of the file.
    Pdf { name: String, bytes: Vec<u8> },
}

pub enum NotesFormat {
    Docx,
    Pdf,
    Text,
}

impl NotesFormat {
    pub fn from_path(path: &Path) -> Option<Self> {
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "docx" => Some(Self::Docx),
            "pdf" => Some(Self::Pdf),
            "txt" | "md" | "markdown" => Some(Self::Text),
            _ => None,
        }
    }

    pub fn byte_limit(&self) -> u64 {
        match self {
            Self::Docx => MAX_DOCX_BYTES,
            Self::Pdf => MAX_PDF_BYTES,
            // Up to four bytes per UTF-8 character and an optional byte order mark.
            Self::Text => MAX_TEXT_CHARS as u64 * 4 + 3,
        }
    }
}

enum Fail {
    Unreadable,
    Empty,
    TooBig,
}

pub fn read(path: &Path) -> Result<Notes, DesignError> {
    let name = path
        .file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
    let format = NotesFormat::from_path(path)
        .ok_or_else(|| DesignError::NotesUnreadable { name: name.clone() })?;
    let limit = format.byte_limit();

    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|f| f.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|_| DesignError::NotesUnreadable { name: name.clone() })?;
    if bytes.len() as u64 > limit {
        return Err(DesignError::NotesTooBig { name });
    }

    let text = match format {
        NotesFormat::Pdf => {
            // The header sits in the first kilobyte. Anything else isn't a PDF.
            let head = &bytes[..bytes.len().min(1024)];
            if !head.windows(5).any(|w| w == b"%PDF-") {
                return Err(DesignError::NotesUnreadable { name });
            }
            return Ok(Notes::Pdf { name, bytes });
        }
        NotesFormat::Docx => docx_text(&bytes),
        NotesFormat::Text => {
            let mut text = String::from_utf8(bytes)
                .map_err(|_| DesignError::NotesUnreadable { name: name.clone() })?;
            if text.starts_with('\u{feff}') {
                text.remove(0);
            }
            checked_text(text)
        }
    };
    match text {
        Ok(text) => Ok(Notes::Text(text)),
        Err(Fail::Unreadable) => Err(DesignError::NotesUnreadable { name }),
        Err(Fail::Empty) => Err(DesignError::NotesEmpty { name }),
        Err(Fail::TooBig) => Err(DesignError::NotesTooBig { name }),
    }
}

/// The body text of a .docx: each `w:p` is a line, `w:br` a line break and
/// `w:tab` a tab. Empty paragraphs are dropped. Headers, footers, footnotes
/// and deleted text (`w:delText`) are left out.
fn docx_text(bytes: &[u8]) -> Result<String, Fail> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| Fail::Unreadable)?;
    let entry = zip
        .by_name("word/document.xml")
        .map_err(|_| Fail::Unreadable)?;
    let mut xml = Vec::new();
    entry
        .take(MAX_XML_BYTES + 1)
        .read_to_end(&mut xml)
        .map_err(|_| Fail::Unreadable)?;
    if xml.len() as u64 > MAX_XML_BYTES {
        return Err(Fail::TooBig);
    }

    let mut reader = Reader::from_reader(xml.as_slice());
    let mut buf = Vec::new();
    let mut paragraphs: Vec<String> = Vec::new();
    let mut line = String::new();
    let mut in_text = false;
    let mut end_line = |line: &mut String| {
        let t = line.trim();
        if !t.is_empty() {
            paragraphs.push(t.to_string());
        }
        line.clear();
    };
    loop {
        match reader
            .read_event_into(&mut buf)
            .map_err(|_| Fail::Unreadable)?
        {
            Event::Start(e) => match e.local_name().as_ref() {
                "t" => in_text = true,
                "br" | "cr" => line.push('\n'),
                "tab" => line.push('\t'),
                _ => {}
            },
            Event::Empty(e) => match e.local_name().as_ref() {
                "br" | "cr" => line.push('\n'),
                "tab" => line.push('\t'),
                _ => {}
            },
            Event::End(e) => match e.local_name().as_ref() {
                "t" => in_text = false,
                "p" => end_line(&mut line),
                _ => {}
            },
            Event::Text(t) if in_text => line.push_str(&t.xml10_content()),
            // `&amp;`, `&#8217;` and the like arrive on their own, between two texts.
            Event::GeneralRef(e) if in_text => {
                let entity = format!("&{};", &*e);
                line.push_str(&unescape(&entity).map_err(|_| Fail::Unreadable)?);
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    end_line(&mut line);

    checked_text(paragraphs.join("\n"))
}

fn checked_text(text: String) -> Result<String, Fail> {
    if text.contains('\0') {
        return Err(Fail::Unreadable);
    }
    if text.trim().is_empty() {
        return Err(Fail::Empty);
    }
    if text.chars().count() > MAX_TEXT_CHARS {
        return Err(Fail::TooBig);
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

    /// A .docx with this `word/document.xml` body.
    fn docx(body: &str) -> Vec<u8> {
        let xml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:document xmlns:w=\"{W}\"><w:body>{body}</w:body></w:document>"
        );
        let mut out = Cursor::new(Vec::new());
        let mut zip = ZipWriter::new(&mut out);
        let opts =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("[Content_Types].xml", opts).unwrap();
        zip.write_all(b"<Types/>").unwrap();
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
        zip.finish().unwrap();
        out.into_inner()
    }

    fn p(text: &str) -> String {
        format!("<w:p><w:r><w:t xml:space=\"preserve\">{text}</w:t></w:r></w:p>")
    }

    /// A folder for one test, under the system temp folder.
    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("hark-notes-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn paragraphs_runs_breaks_and_tabs_come_out_as_lines() {
        let body = format!(
            "{}<w:p><w:r><w:t>Grace </w:t></w:r><w:r><w:t>alone</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>Faith</w:t></w:r><w:r><w:tab/><w:t>and works</w:t></w:r></w:p>{}",
            p("Sermon: Romans 3"),
            p("Rom 3:23 &amp; 24")
        );
        let text = docx_text(&docx(&body)).ok().unwrap();
        assert_eq!(
            text,
            "Sermon: Romans 3\nGrace alone\nFaith\tand works\nRom 3:23 & 24"
        );
    }

    #[test]
    fn empty_paragraphs_and_deleted_text_are_left_out() {
        let body = format!(
            "{}<w:p/><w:p><w:r><w:t> </w:t></w:r></w:p><w:p><w:del><w:r><w:delText>old</w:delText></w:r></w:del><w:r><w:t>new</w:t></w:r></w:p>",
            p("One")
        );
        assert_eq!(docx_text(&docx(&body)).ok().unwrap(), "One\nnew");
    }

    #[test]
    fn a_file_with_no_text_is_empty() {
        assert!(matches!(
            docx_text(&docx("<w:p/><w:p><w:r><w:t/></w:r></w:p>")),
            Err(Fail::Empty)
        ));
    }

    #[test]
    fn something_that_is_not_a_docx_is_unreadable() {
        assert!(matches!(
            docx_text(b"not a zip at all"),
            Err(Fail::Unreadable)
        ));
        // A zip with no document part, such as a .pptx renamed.
        let mut out = Cursor::new(Vec::new());
        let mut zip = ZipWriter::new(&mut out);
        zip.start_file("ppt/presentation.xml", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"<p/>").unwrap();
        zip.finish().unwrap();
        assert!(matches!(
            docx_text(&out.into_inner()),
            Err(Fail::Unreadable)
        ));
    }

    #[test]
    fn text_past_the_limit_is_too_big_and_at_the_limit_is_fine() {
        let at = "a".repeat(MAX_TEXT_CHARS);
        assert_eq!(
            docx_text(&docx(&p(&at))).ok().unwrap().chars().count(),
            MAX_TEXT_CHARS
        );
        let over = "a".repeat(MAX_TEXT_CHARS + 1);
        assert!(matches!(docx_text(&docx(&p(&over))), Err(Fail::TooBig)));
    }

    #[test]
    fn a_docx_from_disk_is_text_and_the_name_is_kept_in_errors() {
        let dir = scratch("disk");
        let good = dir.join("Sermon.DOCX");
        std::fs::write(&good, docx(&p("Hello"))).unwrap();
        assert_eq!(read(&good).unwrap(), Notes::Text("Hello".into()));

        let empty = dir.join("Blank.docx");
        std::fs::write(&empty, docx("<w:p/>")).unwrap();
        assert_eq!(
            read(&empty).unwrap_err(),
            DesignError::NotesEmpty {
                name: "Blank.docx".into()
            }
        );

        let junk = dir.join("Junk.docx");
        std::fs::write(&junk, b"nope").unwrap();
        assert_eq!(
            read(&junk).unwrap_err(),
            DesignError::NotesUnreadable {
                name: "Junk.docx".into()
            }
        );

        let missing = dir.join("Gone.docx");
        assert_eq!(
            read(&missing).unwrap_err(),
            DesignError::NotesUnreadable {
                name: "Gone.docx".into()
            }
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn text_notes_reject_blank_invalid_and_oversized_input_without_truncation() {
        let dir = scratch("text");
        let path = dir.join("Notes.md");
        let name = "Notes.md";
        std::fs::write(&path, "\u{feff} \r\n\t").unwrap();
        assert_eq!(
            read(&path),
            Err(DesignError::NotesEmpty { name: name.into() })
        );
        for bytes in [b"a\0b", b"a\xffb"] {
            std::fs::write(&path, bytes).unwrap();
            assert_eq!(
                read(&path),
                Err(DesignError::NotesUnreadable { name: name.into() })
            );
        }
        let at = "🙏".repeat(MAX_TEXT_CHARS);
        std::fs::write(&path, format!("\u{feff}{at}")).unwrap();
        assert_eq!(read(&path), Ok(Notes::Text(at)));
        std::fs::write(&path, "a".repeat(MAX_TEXT_CHARS + 1)).unwrap();
        assert!(matches!(read(&path), Err(DesignError::NotesTooBig { .. })));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn unsupported_files_are_rejected() {
        let dir = scratch("kinds");
        for name in ["Notes.doc", "Notes.md.exe", "Notes"] {
            let f = dir.join(name);
            std::fs::write(&f, b"text").unwrap();
            assert_eq!(
                read(&f).unwrap_err(),
                DesignError::NotesUnreadable { name: name.into() }
            );
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_size_limits_apply_to_the_file() {
        let dir = scratch("size");
        let big_docx = dir.join("Big.docx");
        std::fs::write(
            &big_docx,
            vec![0u8; usize::try_from(MAX_DOCX_BYTES).unwrap() + 1],
        )
        .unwrap();
        assert_eq!(
            read(&big_docx).unwrap_err(),
            DesignError::NotesTooBig {
                name: "Big.docx".into()
            }
        );

        let mut pdf = b"%PDF-1.7\n".to_vec();
        pdf.resize(usize::try_from(MAX_PDF_BYTES).unwrap(), b' ');
        let at = dir.join("At.pdf");
        std::fs::write(&at, &pdf).unwrap();
        assert!(matches!(read(&at), Ok(Notes::Pdf { .. })));

        pdf.push(b' ');
        let over = dir.join("Over.pdf");
        std::fs::write(&over, &pdf).unwrap();
        assert_eq!(
            read(&over).unwrap_err(),
            DesignError::NotesTooBig {
                name: "Over.pdf".into()
            }
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_pdf_keeps_its_bytes_and_a_fake_one_is_unreadable() {
        let dir = scratch("pdf");
        let real = dir.join("Sermon.pdf");
        std::fs::write(&real, b"%PDF-1.4\n1 0 obj\n").unwrap();
        assert_eq!(
            read(&real).unwrap(),
            Notes::Pdf {
                name: "Sermon.pdf".into(),
                bytes: b"%PDF-1.4\n1 0 obj\n".to_vec()
            }
        );
        let fake = dir.join("Fake.pdf");
        std::fs::write(&fake, b"<html>not a pdf</html>").unwrap();
        assert_eq!(
            read(&fake).unwrap_err(),
            DesignError::NotesUnreadable {
                name: "Fake.pdf".into()
            }
        );
        std::fs::remove_dir_all(&dir).ok();
    }
}
