//! Deck storage for Hark: one folder per deck, the shared picture store, the
//! move from the old single-file library and the sweep that removes pictures
//! nothing uses. Pure Rust with no Tauri, so it is tested on its own.

mod error;
mod fsx;
mod library;
mod media;
mod refs;
mod store;
mod sweep;

pub use error::{DeckError, Result};
pub use library::{externalize, legacy_exists, move_library, retire_legacy, Moved};
pub use media::{hash_bytes, inline_data_url, media_dir, parse_data_url, put_data_url, put_media, MEDIA_FOLDER};
pub use refs::{is_media_ref, named_refs};
pub use store::{commit_index, decks_dir, delete_deck, has_index, index, load_all, write_deck, write_many, IndexEntry, Loaded, Saved};
pub use sweep::{sweep_media, Swept};
