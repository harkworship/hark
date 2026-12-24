use std::collections::VecDeque;

use crate::{meter::compute_level, AudioFrame, FRAME_MS};

#[derive(Debug, Clone)]
pub struct VadConfig {
    pub voice_rms: f32,
    pub attack_ms: u64,
    pub silence_ms: u64,
    pub pre_roll_ms: u64,
}

impl Default for VadConfig {
    fn default() -> Self {
        Self {
            voice_rms: 0.005,
            attack_ms: 120,
            silence_ms: 750,
            pre_roll_ms: 240,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadTransition {
    SpeechStarted,
    SpeechEnded,
}

/// Gate frames on RMS, retaining audio from before the attack so it includes
/// the first word even when it starts quietly.
pub struct Vad {
    config: VadConfig,
    speaking: bool,
    run_ms: u64,
    pre_roll_frames: usize,
    pre_roll: VecDeque<(AudioFrame, f32)>,
}

impl Vad {
    pub fn new(config: VadConfig) -> Self {
        let pre_roll_frames = usize::try_from(
            config
                .pre_roll_ms
                .saturating_add(config.attack_ms)
                .div_ceil(FRAME_MS),
        )
        .unwrap_or(usize::MAX);
        Self {
            config,
            speaking: false,
            run_ms: 0,
            pre_roll_frames,
            pre_roll: VecDeque::with_capacity(pre_roll_frames),
        }
    }

    pub fn process(
        &mut self,
        frame: AudioFrame,
        mut forward: impl FnMut(&AudioFrame, f32),
    ) -> Option<VadTransition> {
        let rms = compute_level(&frame.samples).rms;
        let voiced = rms >= self.config.voice_rms;
        if self.speaking {
            self.run_ms = if voiced { 0 } else { self.run_ms + FRAME_MS };
            forward(&frame, rms);
            if !voiced && self.run_ms >= self.config.silence_ms {
                self.speaking = false;
                self.run_ms = 0;
                return Some(VadTransition::SpeechEnded);
            }
        } else {
            self.run_ms = if voiced { self.run_ms + FRAME_MS } else { 0 };
            if voiced && self.run_ms >= self.config.attack_ms {
                self.speaking = true;
                self.run_ms = 0;
                self.pre_roll
                    .drain(..)
                    .for_each(|(frame, rms)| forward(&frame, rms));
                forward(&frame, rms);
                return Some(VadTransition::SpeechStarted);
            }
            if self.pre_roll_frames != 0 {
                if self.pre_roll.len() == self.pre_roll_frames {
                    self.pre_roll.pop_front();
                }
                self.pre_roll.push_back((frame, rms));
            }
        }
        None
    }

    pub fn reset(&mut self) {
        self.speaking = false;
        self.run_ms = 0;
        self.pre_roll.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcm::CapturePcm;

    /// Frames of `ms` at `level`, given one after another; what started or ended, and how many were passed on.
    fn run(vad: &mut Vad, parts: &[(u64, f32)]) -> (Vec<VadTransition>, usize) {
        let (mut transitions, mut forwarded) = (Vec::new(), 0);
        for &(ms, level) in parts {
            for _ in 0..ms / FRAME_MS {
                let frame = AudioFrame { samples: [level; crate::FRAME_SAMPLES], timestamp_ms: 0 };
                transitions.extend(vad.process(frame, |_, _| forwarded += 1));
            }
        }
        (transitions, forwarded)
    }

    #[test]
    fn a_knock_is_not_speech_and_a_breath_does_not_end_it() {
        use VadTransition::{SpeechEnded, SpeechStarted};
        let mut vad = Vad::new(VadConfig::default());
        let knocks = [(100, 0.05), (40, 0.0), (100, 0.05), (40, 0.0)];
        assert_eq!(run(&mut vad, &knocks), (vec![], 0));
        assert_eq!(run(&mut vad, &[(1_000, 0.0049)]), (vec![], 0), "too quiet to be a voice");

        let (transitions, _) = run(&mut vad, &[(120, 0.0051), (740, 0.0), (20, 0.05), (740, 0.0)]);
        assert_eq!(transitions, [SpeechStarted], "a pause shorter than the limit");
        assert_eq!(run(&mut vad, &[(20, 0.0)]).0, [SpeechEnded]);
        assert_eq!(run(&mut vad, &[(100, 0.05)]).0, [], "a knock straight after speech");
    }

    #[test]
    fn a_new_start_forgets_the_speech_before_it() {
        let mut vad = Vad::new(VadConfig::default());
        run(&mut vad, &[(400, 0.05)]);
        vad.reset();
        assert_eq!(run(&mut vad, &[(1_000, 0.0)]), (vec![], 0), "still speaking after a reset");

        run(&mut vad, &[(100, 0.05)]);
        vad.reset();
        let started = run(&mut vad, &[(120, 0.05)]);
        assert_eq!(started, (vec![VadTransition::SpeechStarted], 6), "the old lead-in came along");
    }

    #[test]
    fn attack_release_and_pre_roll_are_independent_of_callback_size() {
        let mut input = vec![0.0; 48 * 1_600];
        input[48 * 400..48 * 800].fill(0.05);
        for size in [160, 441, 1_024, input.len()] {
            let mut vad = Vad::new(VadConfig::default());
            let mut pcm = CapturePcm::new(48_000, 1);
            let mut transitions = Vec::new();
            let mut forwarded_ms = Vec::new();
            for callback in input.chunks(size) {
                pcm.process(callback, 1.0, |frame| {
                    let ms = frame.timestamp_ms;
                    if let Some(transition) =
                        vad.process(frame, |frame, _| forwarded_ms.push(frame.timestamp_ms))
                    {
                        transitions.push((ms + FRAME_MS, transition));
                    }
                });
            }
            assert_eq!(
                transitions,
                [
                    (520, VadTransition::SpeechStarted),
                    (1_580, VadTransition::SpeechEnded)
                ]
            );
            assert_eq!(forwarded_ms, (140..1_580).step_by(20).collect::<Vec<_>>());
        }
    }
}
