use crate::meter;
use crate::types::AudioFrame;

#[derive(Debug, Clone)]
pub struct VadConfig {
    /// RMS level, from 0.0 to 1.0, below which a frame counts as silence.
    pub silence_threshold: f32,
    /// Per-frame voice energy threshold.
    pub frame_threshold: f32,
    /// Overall voice threshold, as the share of voiced frames in the window.
    pub overall_threshold: f32,
    /// Consecutive silent frames needed to move to Silence.
    pub silence_frame_count: usize,
    /// Voiced frames needed to move to Speech.
    pub min_voice_frames: usize,
    /// Longest utterance in frames before it is flushed anyway.
    pub max_utterance_frames: usize,
    /// Frames to keep from before speech starts so the first word isn't cut off.
    pub pre_buffer_frames: usize,
}

impl Default for VadConfig {
    fn default() -> Self {
        // At 16kHz with frames of about 1024 samples, one frame is about 64ms.
        Self {
            silence_threshold: 0.005,
            frame_threshold: 0.0025,
            overall_threshold: 0.05,
            silence_frame_count: 12,       // ~750ms of silence to end
            min_voice_frames: 4,           // ~250ms of voice to start
            max_utterance_frames: 240,     // ~15s max utterance
            pre_buffer_frames: 4,          // ~250ms pre-buffer
        }
    }
}

/// VAD state machine states.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadState {
    /// No speech. Audio is not forwarded.
    Silence,
    /// Speech. Audio is forwarded.
    Speech,
    /// Speech ended but the trailing window is still open. Audio is still forwarded.
    Trailing,
}

/// Voice activity detector that decides which audio frames get through.
///
/// Only frames in the Speech or Trailing state reach the consumer. Detection is
/// energy based, using RMS levels from the meter module.
pub struct Vad {
    config: VadConfig,
    state: VadState,
    /// Consecutive voiced frames, for moving from Silence to Speech.
    voice_count: usize,
    /// Consecutive silent frames, for moving from Speech back to Silence.
    silence_count: usize,
    /// Total frames in the current utterance.
    utterance_frames: usize,
    /// Ring buffer of recent frames, filled during Silence.
    pre_buffer: Vec<AudioFrame>,
}

impl Vad {
    pub fn new(config: VadConfig) -> Self {
        Self {
            pre_buffer: Vec::with_capacity(config.pre_buffer_frames),
            config,
            state: VadState::Silence,
            voice_count: 0,
            silence_count: 0,
            utterance_frames: 0,
        }
    }

    /// Returns the current VAD state.
    pub fn state(&self) -> VadState {
        self.state
    }

    /// Process an audio frame and return the frames to forward, which may be
    /// none.
    ///
    /// In Silence, frames go into the pre-buffer and nothing is forwarded.
    /// When speech starts, the pre-buffer and the current frame are flushed.
    /// In Speech or Trailing, each frame is forwarded right away. The move
    /// back to Silence returns no frames.
    ///
    /// The result also carries a transition event if the state changed.
    pub fn process(&mut self, frame: &AudioFrame) -> VadResult {
        let level = meter::compute_level(&frame.samples);
        let is_voiced = level.rms >= self.config.silence_threshold
            && level.rms >= self.config.frame_threshold;

        match self.state {
            VadState::Silence => {
                if is_voiced {
                    self.voice_count += 1;
                    if self.voice_count >= self.config.min_voice_frames {
                        self.state = VadState::Speech;
                        self.silence_count = 0;
                        self.utterance_frames = 0;

                        // Flush the pre-buffer and the current frame.
                        let mut frames: Vec<AudioFrame> = self.pre_buffer.drain(..).collect();
                        frames.push(frame.clone());
                        self.utterance_frames += frames.len();

                        log::debug!(
                            "[VAD] Silence -> Speech (flushed {} pre-buffer frames)",
                            frames.len() - 1,
                        );
                        return VadResult {
                            frames,
                            transition: Some(VadTransition::SpeechStarted),
                        };
                    }
                } else {
                    self.voice_count = 0;
                }

                // Keep the frame in case speech starts next.
                if self.pre_buffer.len() >= self.config.pre_buffer_frames {
                    self.pre_buffer.remove(0);
                }
                self.pre_buffer.push(frame.clone());

                VadResult {
                    frames: vec![],
                    transition: None,
                }
            }

            VadState::Speech => {
                self.utterance_frames += 1;

                // Flush once the utterance hits the length cap.
                if self.utterance_frames >= self.config.max_utterance_frames {
                    log::debug!(
                        "[VAD] Speech -> Silence FORCED (max_utterance={} frames)",
                        self.utterance_frames,
                    );
                    self.state = VadState::Silence;
                    self.voice_count = 0;
                    self.silence_count = 0;
                    self.pre_buffer.clear();
                    return VadResult {
                        frames: vec![frame.clone()],
                        transition: Some(VadTransition::SpeechEnded),
                    };
                }

                if is_voiced {
                    self.silence_count = 0;
                } else {
                    self.silence_count += 1;
                    if self.silence_count >= self.config.silence_frame_count {
                        log::debug!(
                            "[VAD] Speech -> Silence (utterance={} frames, pre_buf={})",
                            self.utterance_frames,
                            self.pre_buffer.len(),
                        );
                        // Go straight to Silence. Trailing is skipped.
                        self.state = VadState::Silence;
                        self.voice_count = 0;
                        self.silence_count = 0;
                        self.pre_buffer.clear();
                        return VadResult {
                            frames: vec![], // Don't forward trailing silence
                            transition: Some(VadTransition::SpeechEnded),
                        };
                    }
                }

                VadResult {
                    frames: vec![frame.clone()],
                    transition: None,
                }
            }

            VadState::Trailing => {
                // Speech goes straight to Silence, so nothing enters this
                // state yet.
                self.state = VadState::Silence;
                VadResult {
                    frames: vec![],
                    transition: Some(VadTransition::SpeechEnded),
                }
            }
        }
    }

    /// Reset the VAD state, for example when transcription stops.
    pub fn reset(&mut self) {
        self.state = VadState::Silence;
        self.voice_count = 0;
        self.silence_count = 0;
        self.utterance_frames = 0;
        self.pre_buffer.clear();
    }
}

/// Result of processing a single audio frame through the VAD.
pub struct VadResult {
    /// Frames to forward to the consumer. Empty while audio is held back.
    pub frames: Vec<AudioFrame>,
    /// State transition that occurred, if any.
    pub transition: Option<VadTransition>,
}

/// VAD state transitions emitted as events.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadTransition {
    SpeechStarted,
    SpeechEnded,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_frame(rms_level: f32) -> AudioFrame {
        // Constant samples give roughly the requested RMS level.
        let amplitude = (rms_level * i16::MAX as f32) as i16;
        let samples = vec![amplitude; 1024];
        AudioFrame {
            samples,
            timestamp_ms: 0,
        }
    }

    fn silent_frame() -> AudioFrame {
        make_frame(0.0)
    }

    fn voiced_frame() -> AudioFrame {
        make_frame(0.05) // Well above silence_threshold of 0.005
    }

    #[test]
    fn test_starts_in_silence() {
        let vad = Vad::new(VadConfig::default());
        assert_eq!(vad.state(), VadState::Silence);
    }

    #[test]
    fn test_silence_gates_audio() {
        let mut vad = Vad::new(VadConfig::default());
        let result = vad.process(&silent_frame());
        assert!(result.frames.is_empty());
        assert!(result.transition.is_none());
    }

    #[test]
    fn test_speech_detection() {
        let mut config = VadConfig::default();
        config.min_voice_frames = 2; // Lower for testing
        let mut vad = Vad::new(config);

        // One voiced frame isn't enough yet.
        let result = vad.process(&voiced_frame());
        assert!(result.frames.is_empty());
        assert_eq!(vad.state(), VadState::Silence);

        // The second voiced frame starts Speech.
        let result = vad.process(&voiced_frame());
        assert!(!result.frames.is_empty());
        assert_eq!(vad.state(), VadState::Speech);
        assert_eq!(result.transition, Some(VadTransition::SpeechStarted));
    }

    #[test]
    fn test_speech_forwards_audio() {
        let mut config = VadConfig::default();
        config.min_voice_frames = 1;
        let mut vad = Vad::new(config);

        // Trigger speech
        let _ = vad.process(&voiced_frame());

        // Later frames are forwarded.
        let result = vad.process(&voiced_frame());
        assert_eq!(result.frames.len(), 1);
    }

    #[test]
    fn test_silence_after_speech() {
        let mut config = VadConfig::default();
        config.min_voice_frames = 1;
        config.silence_frame_count = 2; // Quick silence detection for testing
        let mut vad = Vad::new(config);

        // Start speech
        let _ = vad.process(&voiced_frame());
        assert_eq!(vad.state(), VadState::Speech);

        // After one silent frame it is still in Speech.
        let _ = vad.process(&silent_frame());
        assert_eq!(vad.state(), VadState::Speech);

        // The second silent frame moves it to Silence.
        let result = vad.process(&silent_frame());
        assert_eq!(vad.state(), VadState::Silence);
        assert_eq!(result.transition, Some(VadTransition::SpeechEnded));
    }

    #[test]
    fn test_pre_buffer_flushed_on_speech() {
        let mut config = VadConfig::default();
        config.min_voice_frames = 1;
        config.pre_buffer_frames = 2;
        let mut vad = Vad::new(config);

        // Two silent frames go into the pre-buffer.
        vad.process(&silent_frame());
        vad.process(&silent_frame());

        // Starting speech flushes the 2 buffered frames plus the current one.
        let result = vad.process(&voiced_frame());
        assert_eq!(result.frames.len(), 3);
        assert_eq!(result.transition, Some(VadTransition::SpeechStarted));
    }

    #[test]
    fn test_reset() {
        let mut config = VadConfig::default();
        config.min_voice_frames = 1;
        let mut vad = Vad::new(config);

        let _ = vad.process(&voiced_frame());
        assert_eq!(vad.state(), VadState::Speech);

        vad.reset();
        assert_eq!(vad.state(), VadState::Silence);
    }
}
