use cpal::traits::{DeviceTrait, HostTrait};
use cpal::{DefaultStreamConfigError, SupportedStreamConfig};

use crate::error::AudioError;
use crate::types::DeviceInfo;

/// Enumerate all available audio input devices.
/// The default input device is marked with `is_default: true`.
pub fn enumerate_devices() -> Result<Vec<DeviceInfo>, AudioError> {
    let host = cpal::default_host();

    let default_device_name = host
        .default_input_device()
        .and_then(|d| d.name().ok());

    let input_devices = host
        .input_devices()
        .map_err(|e| AudioError::StreamError(format!("Failed to enumerate input devices: {e}")))?;

    listed(
        input_devices.map(|device| {
            let name = device
                .name()
                .unwrap_or_else(|_| "Unknown Device".to_string());
            (name, device.default_input_config())
        }),
        default_device_name.as_deref(),
    )
}

/// The inputs that can be used, from each one's name and what it answered.
fn listed(
    inputs: impl Iterator<Item = (String, Result<SupportedStreamConfig, DefaultStreamConfigError>)>,
    default_name: Option<&str>,
) -> Result<Vec<DeviceInfo>, AudioError> {
    let mut devices = Vec::new();
    let mut failed = None;

    for (name, config) in inputs {
        // One that doesn't answer is left out, and the others can still be used.
        let default_config = match config {
            Ok(config) => config,
            Err(e) => {
                let error = format!("Failed to get default config for device '{name}': {e}");
                log::warn!("[AUDIO] {error}");
                failed = Some(AudioError::StreamError(error));
                continue;
            }
        };

        let is_default = default_name == Some(name.as_str());

        devices.push(DeviceInfo {
            id: name.clone(),
            name: name.clone(),
            sample_rate: default_config.sample_rate().0,
            channels: default_config.channels(),
            is_default,
        });
    }

    if devices.is_empty() {
        return Err(failed.unwrap_or(AudioError::NoInputDevices));
    }

    Ok(devices)
}

#[cfg(test)]
mod tests {
    use super::*;
    use cpal::{SampleFormat, SampleRate, SupportedBufferSize};

    type Input = (String, Result<SupportedStreamConfig, DefaultStreamConfigError>);

    fn works(name: &str) -> Input {
        let (rate, buffer) = (SampleRate(48_000), SupportedBufferSize::Unknown);
        (name.into(), Ok(SupportedStreamConfig::new(2, rate, buffer, SampleFormat::I16)))
    }

    fn fails(name: &str) -> Input {
        (name.into(), Err(DefaultStreamConfigError::DeviceNotAvailable))
    }

    #[test]
    fn a_microphone_that_fails_does_not_hide_the_others() {
        let inputs = [works("Built-in"), fails("Dead USB"), works("Mixer")];
        let devices = listed(inputs.into_iter(), Some("Mixer")).unwrap();
        let shown: Vec<_> = devices.iter().map(|d| (d.name.as_str(), d.is_default)).collect();
        assert_eq!(shown, [("Built-in", false), ("Mixer", true)]);
        assert_eq!((devices[1].sample_rate, devices[1].channels), (48_000, 2));

        let unknown = listed([works("Mixer")].into_iter(), None).unwrap();
        assert!(!unknown[0].is_default, "no default is known");
    }

    #[test]
    fn microphones_that_all_fail_are_not_the_same_as_none() {
        let broken = listed([fails("Dead USB")].into_iter(), None);
        assert!(matches!(broken, Err(AudioError::StreamError(_))));
        let none = listed(std::iter::empty(), None);
        assert!(matches!(none, Err(AudioError::NoInputDevices)));
    }
}
