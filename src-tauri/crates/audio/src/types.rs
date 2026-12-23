use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub is_default: bool,
}

#[derive(Debug, Clone)]
pub struct AudioConfig {
    pub device_id: Option<String>,
    pub gain: Gain,
}

/// Mic boost shared between the settings and a running capture. Changing it
/// takes effect on the next audio callback, so a capture never restarts for it.
/// 1.0 leaves the signal as it is. Values are clamped to 0.0..=2.0.
#[derive(Debug, Clone)]
pub struct Gain(Arc<AtomicU32>);

impl Gain {
    pub fn new(value: f32) -> Self {
        Self(Arc::new(AtomicU32::new(Self::clamp(value).to_bits())))
    }

    pub fn get(&self) -> f32 {
        f32::from_bits(self.0.load(Ordering::Relaxed))
    }

    pub fn set(&self, value: f32) {
        self.0.store(Self::clamp(value).to_bits(), Ordering::Relaxed);
    }

    fn clamp(value: f32) -> f32 {
        if value.is_finite() {
            value.clamp(0.0, 2.0)
        } else {
            1.0
        }
    }
}

impl Default for Gain {
    fn default() -> Self {
        Self::new(1.0)
    }
}

pub const SAMPLE_RATE: u32 = 16_000;
pub const FRAME_MS: u64 = 20;
pub const FRAME_SAMPLES: usize = (SAMPLE_RATE as u64 * FRAME_MS / 1_000) as usize;

#[derive(Debug, Clone, PartialEq)]
pub struct AudioFrame {
    pub samples: [f32; FRAME_SAMPLES],
    /// Audio time since this capture opened, not wall-clock time.
    pub timestamp_ms: u64,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct AudioLevel {
    pub rms: f32,
    pub peak: f32,
}

#[cfg(test)]
mod tests {
    use super::Gain;

    #[test]
    fn gain_is_shared_between_clones_and_clamped() {
        let gain = Gain::new(1.0);
        let capture_side = gain.clone();
        gain.set(1.5);
        assert!((capture_side.get() - 1.5).abs() < f32::EPSILON);
        gain.set(9.0);
        assert!((capture_side.get() - 2.0).abs() < f32::EPSILON);
        gain.set(-1.0);
        assert!(capture_side.get().abs() < f32::EPSILON);
        for broken in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            gain.set(broken);
            assert!((capture_side.get() - 1.0).abs() < f32::EPSILON, "{broken}");
        }
    }
}
