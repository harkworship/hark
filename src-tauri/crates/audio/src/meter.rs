use crate::types::AudioLevel;

/// Compute the RMS and peak level from a slice of f32 samples.
/// Both values are normalized to the range 0.0..=1.0.
pub fn compute_level(samples: &[f32]) -> AudioLevel {
    if samples.is_empty() {
        return AudioLevel { rms: 0.0, peak: 0.0 };
    }

    let mut sum_sq = 0.0_f32;
    let mut peak = 0.0_f32;

    for &sample in samples {
        sum_sq += sample * sample;
        peak = peak.max(sample.abs());
    }

    #[expect(clippy::cast_precision_loss, reason = "only short audio frames are metered")]
    let rms = (sum_sq / samples.len() as f32).sqrt();

    AudioLevel {
        rms: rms.clamp(0.0, 1.0),
        peak: peak.clamp(0.0, 1.0),
    }
}

#[cfg(test)]
mod tests {
    use super::compute_level;

    #[test]
    fn the_meter_reads_loudness_and_the_loudest_moment_either_way() {
        for (samples, rms, peak) in [
            (&[][..], 0.0, 0.0),
            (&[0.0; 4], 0.0, 0.0),
            (&[0.5, -0.5, 0.5, -0.5], 0.5, 0.5),
            (&[0.0, 0.0, 0.0, -0.8], 0.4, 0.8),
            (&[3.0, -3.0], 1.0, 1.0),
        ] {
            let level = compute_level(samples);
            assert!((level.rms - rms).abs() < 1e-6, "{samples:?}: {level:?}");
            assert!((level.peak - peak).abs() < 1e-6, "{samples:?}: {level:?}");
        }
    }
}
