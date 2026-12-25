pub const EVENT_AUDIO_LEVEL: &str = "audio_level";
pub const EVENT_SONG_DETECTIONS: &str = "song_detections";
/// A hymn was called that Hark can't show.
pub const EVENT_SONG_HYMNAL_MISSING: &str = "song_hymnal_missing";
/// The songs couldn't be read, so one called may not come up.
pub const EVENT_SONGS_UNREAD: &str = "songs_unread";
/// The Bible couldn't be searched, so a verse quoted may not come up.
pub const EVENT_QUOTES_UNREAD: &str = "quotes_unread";
/// The Bible couldn't be read, so a chapter or a Bible asked for may not come up.
pub const EVENT_BIBLE_UNREAD: &str = "bible_unread";
/// A Bible asked for by voice isn't on this computer.
pub const EVENT_BIBLE_MISSING: &str = "bible_missing";
pub const EVENT_TRANSCRIPT_PARTIAL: &str = "transcript_partial";
pub const EVENT_TRANSCRIPT_FINAL: &str = "transcript_final";
pub const EVENT_AUDIO_SOURCE_LOST: &str = "audio_source_lost";
pub const EVENT_AUDIO_SOURCE_RECOVERED: &str = "audio_source_recovered";
/// How far the speech model download has got.
pub const EVENT_WHISPER_DOWNLOAD: &str = "whisper_download";
/// How far a Bible or hymnal download has got.
pub const EVENT_PACK_DOWNLOAD: &str = "pack_download";

#[derive(Clone, serde::Serialize)]
pub struct AudioLevelPayload {
    pub rms: f32,
    pub peak: f32,
}

#[derive(Clone, serde::Serialize)]
pub struct TranscriptPayload {
    pub text: String,
    pub is_final: bool,
    pub confidence: f64,
}
