//! Deck storage for Hark: one folder per deck, the shared picture store, the
//! move from the old single-file library and the sweep that removes pictures
//! nothing uses. Pure Rust with no Tauri, so it is tested on its own.

mod container;
mod error;
mod export;
mod fonts;
mod fsx;
mod import;
mod library;
mod media;
mod pixels;
mod refs;
mod store;
mod sweep;

pub use container::{app_fonts, fonts_dir, read_fonts_index, FontEntry, FONTS_FOLDER, FORMAT_VERSION, MIMETYPE};
pub use error::{disk_reason, open_elsewhere, DeckError, Result};
pub use fonts::add_font;
pub use fsx::{name_when_stored, replace_file};
pub use export::{export_deck, ExportReport, FaceFile, LeftOut, LeftOutReason};
pub use import::{import_bytes, import_path, Imported};
pub use library::{externalize, legacy_exists, move_library, retire_legacy, Moved};
pub use media::{hash_bytes, media_dir, parse_data_url, put_data_url, put_library_picture, put_media, MEDIA_FOLDER};
pub use refs::{is_media_ref, named_refs};
pub use store::{commit_index, decks_dir, delete_deck, has_index, index, load_all, write_deck, write_many, IndexEntry, Loaded, Saved, Skipped};
pub use sweep::{sweep_media, unused_media, Swept};

#[cfg(test)]
mod container_tests;
