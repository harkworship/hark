pub const EVENT_AUDIO_LEVEL: &str = "audio_level";
pub const EVENT_SONG_DETECTIONS: &str = "song_detections";
pub const EVENT_TRANSCRIPT_PARTIAL: &str = "transcript_partial";
pub const EVENT_TRANSCRIPT_FINAL: &str = "transcript_final";
pub const EVENT_AUDIO_SOURCE_LOST: &str = "audio_source_lost";
pub const EVENT_AUDIO_SOURCE_RECOVERED: &str = "audio_source_recovered";

#[derive(Clone, serde::Serialize)]
pub struct AudioLevelPayload {
    pub rms: f32,
    pub peak: f32,
    /// The transcription session whose capture measured this level. None for
    /// the settings mic check and for the zero sent when a source is lost,
    /// so neither counts as the session's mic being heard.
    pub session: Option<u64>,
}

impl AudioLevelPayload {
    /// A flat meter that is not a reading from any session's capture.
    pub const SILENT: Self = Self {
        rms: 0.0,
        peak: 0.0,
        session: None,
    };
}

#[derive(Clone, serde::Serialize)]
pub struct TranscriptPayload {
    pub text: String,
    pub is_final: bool,
    pub confidence: f64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_level_says_which_session_measured_it() {
        let heard = AudioLevelPayload {
            rms: 0.1,
            peak: 0.2,
            session: Some(7),
        };
        let json = serde_json::to_value(&heard).unwrap();
        assert_eq!(json["session"], 7);
        let flat = serde_json::to_value(&AudioLevelPayload::SILENT).unwrap();
        assert!(flat["session"].is_null());
    }
}
