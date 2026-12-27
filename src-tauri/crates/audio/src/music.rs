//! How loud the music is, low to high, for the sound background to move with.

use crate::types::{AudioFrame, FRAME_MS, SAMPLE_RATE};

/// The loudness of the music's low, middle and high notes, each from 0 to 1,
/// against the loudest it has been lately.
#[derive(Debug, Clone, Copy, Default, PartialEq, serde::Serialize)]
pub struct MusicLevel {
    pub low: f32,
    pub mid: f32,
    pub high: f32,
}

/// Frames in one reading: 40 ms, so 25 readings a second.
const FRAMES_PER_READING: usize = 2;
/// Where the low notes end and the high ones begin, in Hz.
const LOW_TO_MID: f32 = 250.0;
const MID_TO_HIGH: f32 = 2_000.0;
/// The quietest loudness that counts as full, per band. A room's own hum
/// stays under it, so an empty hall never looks like singing.
const FLOOR: [f32; 3] = [0.02, 0.02, 0.006];
/// Below the first the room is silent. From the second on, a reading counts in full.
const SILENT: f32 = 0.003;
const HEARD: f32 = 0.009;
/// The share of full that still shows nothing, so held notes have room to move.
const REST: f32 = 0.15;
/// How long the loudest moment takes to fade to a third, in seconds. A quiet
/// verse after a loud chorus finds its own range within about one line.
const MEMORY_SECS: f32 = 20.0;

/// Reads frames of sound into [`MusicLevel`]s. The full mark follows the
/// music, so a quiet mixer lead and a loud room both move the background.
pub struct MusicLevels {
    low_pass: [f32; 2],
    smoothing: [f32; 2],
    energy: [f32; 3],
    samples: usize,
    full: [f32; 3],
    fade: f32,
}

impl Default for MusicLevels {
    fn default() -> Self {
        Self::new()
    }
}

#[expect(clippy::cast_precision_loss, reason = "the rate and counts are small")]
impl MusicLevels {
    pub fn new() -> Self {
        let smoothing = [LOW_TO_MID, MID_TO_HIGH]
            .map(|hz| 1.0 - (-std::f32::consts::TAU * hz / SAMPLE_RATE as f32).exp());
        let reading_secs = FRAMES_PER_READING as f32 * FRAME_MS as f32 / 1_000.0;
        Self {
            low_pass: [0.0; 2],
            smoothing,
            energy: [0.0; 3],
            samples: 0,
            full: FLOOR,
            fade: (-reading_secs / MEMORY_SECS).exp(),
        }
    }

    /// Take in a frame. Every second frame completes a reading.
    pub fn push(&mut self, frame: &AudioFrame) -> Option<MusicLevel> {
        for &sample in &frame.samples {
            let sample = if sample.is_finite() { sample } else { 0.0 };
            self.low_pass[0] += self.smoothing[0] * (sample - self.low_pass[0]);
            self.low_pass[1] += self.smoothing[1] * (sample - self.low_pass[1]);
            let [low, up_to_mid] = self.low_pass;
            for (energy, band) in
                self.energy
                    .iter_mut()
                    .zip([low, up_to_mid - low, sample - up_to_mid])
            {
                *energy += band * band;
            }
        }
        self.samples += frame.samples.len();
        if self.samples < FRAMES_PER_READING * frame.samples.len() {
            return None;
        }
        let count = self.samples as f32;
        let loudness = self.energy.map(|energy| (energy / count).sqrt());
        self.energy = [0.0; 3];
        self.samples = 0;
        Some(self.read(loudness))
    }

    fn read(&mut self, loudness: [f32; 3]) -> MusicLevel {
        let all = loudness.iter().map(|l| l * l).sum::<f32>().sqrt();
        let heard = ((all - SILENT) / (HEARD - SILENT)).clamp(0.0, 1.0);
        let mut bands = [0.0; 3];
        for (i, band) in bands.iter_mut().enumerate() {
            self.full[i] = (self.full[i] * self.fade).max(loudness[i]).max(FLOOR[i]);
            let share = loudness[i] / self.full[i];
            *band = heard * ((share - REST) / (1.0 - REST)).max(0.0);
        }
        let [low, mid, high] = bands;
        MusicLevel { low, mid, high }
    }
}

#[cfg(test)]
#[expect(clippy::cast_precision_loss, reason = "tests make short tones")]
mod tests {
    use super::{MusicLevel, MusicLevels};
    use crate::types::{AudioFrame, FRAME_SAMPLES, SAMPLE_RATE};

    /// Plays a tone for `secs` and returns the last reading.
    fn play(levels: &mut MusicLevels, hz: f32, loudness: f32, secs: f32) -> MusicLevel {
        let mut at = 0_u32;
        let mut last = MusicLevel::default();
        while (at as f32) < secs * SAMPLE_RATE as f32 {
            let mut samples = [0.0; FRAME_SAMPLES];
            for sample in &mut samples {
                let turn = std::f32::consts::TAU * hz * at as f32 / SAMPLE_RATE as f32;
                *sample = loudness * turn.sin();
                at += 1;
            }
            let frame = AudioFrame {
                samples,
                timestamp_ms: 0,
            };
            last = levels.push(&frame).unwrap_or(last);
        }
        last
    }

    #[test]
    fn a_reading_comes_every_second_frame() {
        let mut levels = MusicLevels::new();
        let silence = AudioFrame {
            samples: [0.0; FRAME_SAMPLES],
            timestamp_ms: 0,
        };
        assert_eq!(levels.push(&silence), None);
        assert_eq!(levels.push(&silence), Some(MusicLevel::default()));
        assert_eq!(levels.push(&silence), None);
    }

    #[test]
    fn low_middle_and_high_notes_move_their_own_part() {
        let low = play(&mut MusicLevels::new(), 80.0, 0.03, 1.0);
        assert!(low.low > low.mid && low.low > 0.5, "{low:?}");
        let mid = play(&mut MusicLevels::new(), 700.0, 0.03, 1.0);
        assert!(mid.mid > mid.low && mid.mid > 0.5, "{mid:?}");
        let high = play(&mut MusicLevels::new(), 5_000.0, 0.01, 1.0);
        assert!(high.high > high.low && high.high > high.mid, "{high:?}");
    }

    #[test]
    fn an_empty_room_stays_still() {
        let hum = play(&mut MusicLevels::new(), 100.0, 0.004, 60.0);
        assert_eq!(hum, MusicLevel::default());
    }

    #[test]
    fn quiet_music_after_loud_finds_its_own_range() {
        let mut levels = MusicLevels::new();
        play(&mut levels, 500.0, 0.8, 2.0);
        let at_first = play(&mut levels, 500.0, 0.08, 0.5);
        assert!(at_first.mid < 0.05, "{at_first:?}");
        let later = play(&mut levels, 500.0, 0.08, 45.0);
        assert!(later.mid > 0.8, "{later:?}");
    }

    #[test]
    fn a_level_never_leaves_0_to_1_and_a_broken_sample_does_not_stick() {
        let mut levels = MusicLevels::new();
        let mut frame = AudioFrame {
            samples: [f32::NAN; FRAME_SAMPLES],
            timestamp_ms: 0,
        };
        levels.push(&frame);
        frame.samples = [50.0; FRAME_SAMPLES];
        levels.push(&frame);
        let level = play(&mut levels, 300.0, 1.0, 1.0);
        for band in [level.low, level.mid, level.high] {
            assert!((0.0..=1.0).contains(&band), "{level:?}");
        }
    }
}
