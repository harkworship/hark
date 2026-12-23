//! Where to cut a batch of speech: at a quiet moment, not in the middle of a word.

use std::collections::VecDeque;

use hark_audio::meter::compute_level;
use hark_audio::{AudioFrame, FRAME_MS};

use super::REST_FRAMES;

/// How far before the 5 s mark a REST batch may end, to land in a pause.
const CUT_SLACK_FRAMES: usize = (1_000 / FRAME_MS) as usize;

/// A pause is judged over this many frames (80 ms), since one quiet frame can be the gap
/// inside a word, like the stop in "doctor".
const CUT_WINDOW_FRAMES: usize = 4;

/// How many of the held frames the next REST batch takes: up to 5 s, ending in the middle
/// of the quietest 80 ms of the last second, so a word on the boundary is not split. On
/// ties the latest wins, so steady audio still gives whole 5 s batches.
pub(super) fn quiet_cut(frames: &VecDeque<AudioFrame>) -> usize {
    let half = CUT_WINDOW_FRAMES / 2;
    let energy: Vec<f32> = frames
        .iter()
        .take(REST_FRAMES + half)
        .map(|frame| frame.samples.iter().map(|sample| sample * sample).sum())
        .collect();
    let last = REST_FRAMES.min(energy.len());
    let mut best = last;
    let mut quietest = f32::MAX;
    for cut in (last.saturating_sub(CUT_SLACK_FRAMES) + 1).max(1)..=last {
        // Near the end of what is held, the window is what exists.
        let window = &energy[cut.saturating_sub(half)..(cut + half).min(energy.len())];
        #[expect(clippy::cast_precision_loss, reason = "a window is a few frames")]
        let level = window.iter().sum::<f32>() / window.len() as f32;
        if level <= quietest {
            quietest = level;
            best = cut;
        }
    }
    best
}

/// The lowest level ever counted as lost speech, about -60 dBFS. Deepgram hears the audio
/// ungated, so a far or quiet voice, well under Whisper's 0.01 gate, is still speech to
/// it. A muted or unplugged mic sits below this.
pub(super) const LOST_FLOOR: f32 = 0.001;

/// Any frame this loud is counted. Room tone and mixer hum stay under 0.01.
const LOUD: f32 = 0.015;

/// The level a quiet frame must pass to count as speech: 1.5 times the quiet level of the
/// same hold (its 10th percentile), so room tone alone is not counted, but a voice
/// over it is.
pub(super) fn speech_floor(frames: &VecDeque<AudioFrame>) -> f32 {
    let mut levels: Vec<f32> =
        frames.iter().map(|frame| compute_level(&frame.samples).rms).collect();
    levels.sort_by(f32::total_cmp);
    levels.get(levels.len() / 10).map_or(LOST_FLOOR, |quiet| (quiet * 1.5).max(LOST_FLOOR))
}

/// How many of `frames` carry speech. What is held also has silence and room tone, and the
/// operator does not need telling that those were not transcribed.
pub(super) fn voiced<'a>(frames: impl Iterator<Item = &'a AudioFrame>, floor: f32) -> usize {
    frames
        .filter(|frame| {
            let level = compute_level(&frame.samples).rms;
            level >= floor || level >= LOUD
        })
        .count()
}
