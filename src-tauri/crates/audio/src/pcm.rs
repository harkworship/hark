use cpal::{FromSample, Sample};

use crate::{AudioFrame, FRAME_MS, FRAME_SAMPLES, SAMPLE_RATE};

const PHASES: usize = 32;
const LANES: usize = 8;

struct Resampler {
    input_rate: u32,
    phase: u64,
    filters: Vec<Vec<f32>>,
    history: Vec<f32>,
    position: usize,
}

impl Resampler {
    fn new(input_rate: u32) -> Self {
        let phases = if input_rate.is_multiple_of(SAMPLE_RATE) {
            1
        } else {
            PHASES + 1
        };
        let taps = LANES * (input_rate.div_ceil(4_000) as usize).max(4);
        let filters = (0..phases)
            .map(|phase| low_pass(input_rate, taps, phase))
            .collect();
        Self {
            input_rate,
            phase: 0,
            filters,
            history: vec![0.0; taps * 2],
            position: 0,
        }
    }

    fn push(&mut self, sample: f32, mut output: impl FnMut(f32)) {
        let taps = self.history.len() / 2;
        self.history[self.position] = sample;
        self.history[self.position + taps] = sample;
        self.position += 1;
        if self.position == taps {
            self.position = 0;
        }

        let output_rate = u64::from(SAMPLE_RATE);
        self.phase += output_rate;
        while self.phase >= u64::from(self.input_rate) {
            self.phase -= u64::from(self.input_rate);
            #[expect(
                clippy::cast_possible_truncation,
                reason = "fractional phase maps to an index in 0..=32"
            )]
            let phase = if self.filters.len() == 1 {
                0
            } else {
                ((self.phase * PHASES as u64 + output_rate / 2) / output_rate) as usize
            };
            let samples = &self.history[self.position..self.position + taps];
            output(dot(samples, &self.filters[phase]));
        }
    }
}

/// Independent sums let the compiler vectorize the filter without fast-math.
fn dot(samples: &[f32], weights: &[f32]) -> f32 {
    let (samples, _) = samples.as_chunks::<LANES>();
    let (weights, _) = weights.as_chunks::<LANES>();
    let mut sums = [0.0; LANES];
    for (samples, weights) in samples.iter().zip(weights) {
        for lane in 0..LANES {
            sums[lane] += samples[lane] * weights[lane];
        }
    }
    sums.into_iter().sum()
}

/// Leave transition room below Nyquist so a 7 kHz tone is already in the stopband.
#[expect(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    reason = "small FIR indices and normalized f32 weights"
)]
fn low_pass(input_rate: u32, taps: usize, phase: usize) -> Vec<f32> {
    let cutoff = 5_800.0_f64.min(f64::from(input_rate) * 0.4) / f64::from(input_rate);
    let span = (taps - 1) as f64;
    let centre = span / 2.0 - phase as f64 / PHASES as f64;
    let mut weights = Vec::with_capacity(taps);
    for index in 0..taps {
        let angle = std::f64::consts::TAU * index as f64 / span;
        let blackman = 0.42 - 0.5 * angle.cos() + 0.08 * (2.0 * angle).cos();
        let offset = index as f64 - centre;
        let sinc = if offset.abs() < f64::EPSILON {
            2.0 * cutoff
        } else {
            (std::f64::consts::TAU * cutoff * offset).sin() / (std::f64::consts::PI * offset)
        };
        weights.push((blackman * sinc) as f32);
    }
    let dc_gain: f32 = weights.iter().sum();
    for weight in &mut weights {
        *weight /= dc_gain;
    }
    weights
}

pub(crate) struct CapturePcm {
    channels: usize,
    channel_scale: f32,
    resampler: Option<Resampler>,
    samples: [f32; FRAME_SAMPLES],
    filled: usize,
    timestamp_ms: u64,
}

impl CapturePcm {
    pub(crate) fn new(input_rate: u32, channels: u16) -> Self {
        Self {
            channels: usize::from(channels),
            channel_scale: f32::from(channels).recip(),
            resampler: (input_rate != SAMPLE_RATE).then(|| Resampler::new(input_rate)),
            samples: [0.0; FRAME_SAMPLES],
            filled: 0,
            timestamp_ms: 0,
        }
    }

    pub(crate) fn process<T: Sample>(
        &mut self,
        input: &[T],
        gain: f32,
        mut emit: impl FnMut(AudioFrame),
    ) where
        f32: FromSample<T>,
    {
        let scale = gain * self.channel_scale;
        let mut output = |sample: f32| {
            self.samples[self.filled] = sample.clamp(-1.0, 1.0);
            self.filled += 1;
            if self.filled == FRAME_SAMPLES {
                emit(AudioFrame {
                    samples: self.samples,
                    timestamp_ms: self.timestamp_ms,
                });
                self.timestamp_ms += FRAME_MS;
                self.filled = 0;
            }
        };

        for channels in input.chunks_exact(self.channels) {
            let mono = channels
                .iter()
                .map(|sample| sample.to_sample::<f32>())
                .sum::<f32>()
                * scale;
            let sample = if mono.is_finite() {
                mono.clamp(-1.0, 1.0)
            } else {
                0.0
            };
            if let Some(resampler) = &mut self.resampler {
                resampler.push(sample, &mut output);
            } else {
                output(sample);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[expect(
        clippy::cast_precision_loss,
        reason = "test tone stays below one second"
    )]
    fn tone(hz: f32, len: usize) -> Vec<f32> {
        (0..len)
            .map(|index| (std::f32::consts::TAU * hz * index as f32 / 48_000.0).sin() * 0.25)
            .collect()
    }

    #[test]
    fn speech_band_passes_and_seven_khz_is_attenuated() {
        fn rms_at(hz: f32) -> f32 {
            let mut pcm = CapturePcm::new(48_000, 1);
            let mut levels = Vec::new();
            pcm.process(&tone(hz, 9_600), 1.0, |frame| {
                levels.push(crate::meter::compute_level(&frame.samples).rms);
            });
            levels[5]
        }

        let passed = rms_at(1_000.0);
        let rejected = rms_at(7_000.0);
        let aliased = rms_at(15_000.0);
        assert!((passed - 0.25 / 2.0_f32.sqrt()).abs() < 0.002, "{passed}");
        assert!(
            rejected < passed * 0.01,
            "7 kHz: {} dB",
            20.0 * (rejected / passed).log10()
        );
        assert!(
            aliased < passed * 0.01,
            "15 kHz: {} dB",
            20.0 * (aliased / passed).log10()
        );
        eprintln!(
            "1 kHz RMS {passed:.5}; 7 kHz {:.1} dB; 15 kHz {:.1} dB relative to 1 kHz",
            20.0 * (rejected / passed).log10(),
            20.0 * (aliased / passed).log10()
        );
    }

    #[test]
    fn odd_callbacks_make_identical_frames_to_one_buffer() {
        let audio = tone(1_000.0, 48_000);
        for input_rate in [8_000, 16_000, 44_100, 48_000] {
            let input = &audio[..input_rate as usize];
            let mut pcm = CapturePcm::new(input_rate, 1);
            let mut whole = Vec::new();
            pcm.process(input, 1.0, |frame| whole.push(frame));

            let mut pcm = CapturePcm::new(input_rate, 1);
            let mut chunked = Vec::new();
            let mut remaining = input;
            for size in [441, 1_024, 160].into_iter().cycle() {
                if remaining.is_empty() {
                    break;
                }
                let (part, rest) = remaining.split_at(size.min(remaining.len()));
                pcm.process(part, 1.0, |frame| chunked.push(frame));
                remaining = rest;
            }

            assert_eq!(chunked, whole, "{input_rate} Hz");
            assert_eq!(chunked.len(), 50, "{input_rate} Hz");
            for (index, frame) in chunked.iter().enumerate() {
                assert_eq!(frame.timestamp_ms, index as u64 * 20);
            }
        }
    }

    #[test]
    fn applies_new_gain_to_a_partly_packetized_frame() {
        let mut pcm = CapturePcm::new(SAMPLE_RATE, 2);
        pcm.process(&[0.25; FRAME_SAMPLES], 1.0, |_| panic!("half a frame"));
        pcm.process(&[0.25; FRAME_SAMPLES], 2.0, |frame| {
            assert_eq!(
                frame.samples[..FRAME_SAMPLES / 2],
                [0.25; FRAME_SAMPLES / 2]
            );
            assert_eq!(frame.samples[FRAME_SAMPLES / 2..], [0.5; FRAME_SAMPLES / 2]);
        });
    }

    /// The first sample of a frame made from `input` repeated, at the speech rate.
    fn heard<T: Sample>(input: &[T], gain: f32) -> f32
    where
        f32: FromSample<T>,
    {
        let channels = u16::try_from(input.len()).unwrap();
        let mut frames = Vec::new();
        CapturePcm::new(SAMPLE_RATE, channels).process(&input.repeat(FRAME_SAMPLES), gain, |frame| frames.push(frame));
        assert_eq!(frames.len(), 1);
        frames[0].samples[0]
    }

    #[test]
    fn every_channel_counts_and_no_input_leaves_the_range() {
        for (input, gain, want) in [
            (&[0.8, 0.0][..], 1.0, 0.4),
            (&[0.0, 0.8], 1.0, 0.4),
            (&[0.4, 0.0, 0.0, 0.4], 2.0, 0.4),
            (&[0.9], 2.0, 1.0),
            (&[-0.9], 2.0, -1.0),
            (&[0.5], 0.0, 0.0),
            (&[f32::NAN], 1.0, 0.0),
            (&[f32::INFINITY], 1.0, 0.0),
        ] {
            assert!((heard(input, gain) - want).abs() < 1e-6, "{input:?} at {gain}");
        }
    }

    /// Microphones that send whole numbers put silence at zero or in the middle of the range.
    #[test]
    fn silence_and_half_volume_sound_the_same_in_every_format() {
        for (name, silence, half) in [
            ("i16", heard(&[0_i16], 1.0), heard(&[i16::MAX / 2 + 1], 1.0)),
            ("i32", heard(&[0_i32], 1.0), heard(&[i32::MAX / 2 + 1], 1.0)),
            ("u8", heard(&[128_u8], 1.0), heard(&[192_u8], 1.0)),
            ("u16", heard(&[1_u16 << 15], 1.0), heard(&[3_u16 << 14], 1.0)),
            ("f64", heard(&[0.0_f64], 1.0), heard(&[0.5_f64], 1.0)),
        ] {
            assert!(silence.abs() < 1e-6, "{name}: {silence}");
            assert!((half - 0.5).abs() < 1e-6, "{name}: {half}");
        }
    }

    #[test]
    #[ignore = "callback microbenchmark; run with --ignored --nocapture"]
    #[expect(clippy::cast_precision_loss, reason = "test range is below 1920")]
    fn stereo_48k_callback_cost() {
        let audio: Vec<f32> = (0..1920)
            .map(|index| (index as f32 * 0.1).sin() * 0.25)
            .collect();
        let (send, receive) = crossbeam_channel::bounded(16);
        let mut pcm = CapturePcm::new(48_000, 2);
        for _ in 0..5 {
            let start = std::time::Instant::now();
            let mut received = 0;
            for _ in 0..10_000 {
                pcm.process(std::hint::black_box(&audio), 1.25, |frame| {
                    send.try_send(frame).unwrap();
                });
                while let Ok(frame) = receive.try_recv() {
                    std::hint::black_box(frame);
                    received += 1;
                }
            }
            let elapsed = start.elapsed();
            assert_eq!(received, 10_000);
            eprintln!("{:?}/callback", elapsed / 10_000);
        }
    }
}
