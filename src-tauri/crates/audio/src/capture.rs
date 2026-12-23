use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, Stream, StreamConfig};
use crossbeam_channel::Sender;

use crate::pcm::CapturePcm;
use crate::types::{AudioConfig, AudioFrame, Gain};
use crate::AudioError;

/// The stream has to stay on the thread that opened it.
pub struct AudioCapture {
    stream: Stream,
}

impl std::fmt::Debug for AudioCapture {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("AudioCapture")
            .finish_non_exhaustive()
    }
}

impl AudioCapture {
    pub fn stop(self) {
        drop(self.stream);
    }
}

/// Send fixed 20 ms frames to a bounded channel without blocking the callback.
///
/// An explicitly selected input must never fall back to the laptop microphone.
/// The caller monitors `device_lost` and can reopen the input when it returns.
pub fn start(
    config: AudioConfig,
    sender: Sender<AudioFrame>,
    device_lost: Arc<AtomicBool>,
) -> Result<AudioCapture, AudioError> {
    let host = cpal::default_host();
    log::info!("[AUDIO] Requested device_id: {:?}", config.device_id);
    let device = if let Some(id) = config.device_id.filter(|id| !id.is_empty()) {
        let found = host
            .input_devices()
            .map_err(|error| {
                AudioError::StreamError(format!("Failed to enumerate devices: {error}"))
            })?
            .find(|device| {
                let name = device.name().ok();
                if let Some(name) = &name {
                    log::info!("[AUDIO]   Available device: '{name}'");
                }
                name.is_some_and(|name| name == id)
            });
        let Some(device) = found else {
            log::warn!("[AUDIO] Device '{id}' is not available right now");
            return Err(AudioError::DeviceNotFound(id));
        };
        log::info!("[AUDIO] Using requested device: '{id}'");
        device
    } else {
        let device = host
            .default_input_device()
            .ok_or(AudioError::NoInputDevices)?;
        log::info!("[AUDIO] Using default device: '{}'", device.name().unwrap_or_default());
        device
    };

    let supported = device.default_input_config().map_err(|error| {
        AudioError::StreamError(format!("Failed to get default input config: {error}"))
    })?;
    let format = supported.sample_format();
    let stream_config: StreamConfig = supported.into();
    if stream_config.sample_rate.0 == 0 || stream_config.channels == 0 {
        return Err(AudioError::StreamError(
            "Input reported a zero sample rate or channel count".into(),
        ));
    }
    let stream = match format {
        SampleFormat::I8 => build::<i8>(&device, &stream_config, config.gain, sender, device_lost),
        SampleFormat::I16 => build::<i16>(&device, &stream_config, config.gain, sender, device_lost),
        SampleFormat::I32 => build::<i32>(&device, &stream_config, config.gain, sender, device_lost),
        SampleFormat::U8 => build::<u8>(&device, &stream_config, config.gain, sender, device_lost),
        SampleFormat::U16 => build::<u16>(&device, &stream_config, config.gain, sender, device_lost),
        SampleFormat::U32 => build::<u32>(&device, &stream_config, config.gain, sender, device_lost),
        SampleFormat::F32 => build::<f32>(&device, &stream_config, config.gain, sender, device_lost),
        SampleFormat::F64 => build::<f64>(&device, &stream_config, config.gain, sender, device_lost),
        _ => {
            return Err(AudioError::StreamError(format!(
                "Unsupported sample format: {format:?}"
            )))
        }
    }
    .map_err(|error| AudioError::StreamError(format!("Failed to build input stream: {error}")))?;

    stream
        .play()
        .map_err(|error| AudioError::StreamError(format!("Failed to start stream: {error}")))?;
    Ok(AudioCapture { stream })
}

fn build<T: SizedSample>(
    device: &cpal::Device,
    config: &StreamConfig,
    gain: Gain,
    sender: Sender<AudioFrame>,
    device_lost: Arc<AtomicBool>,
) -> Result<Stream, cpal::BuildStreamError>
where
    f32: FromSample<T>,
{
    let mut pcm = CapturePcm::new(config.sample_rate.0, config.channels);
    device.build_input_stream(
        config,
        move |input: &[T], _| {
            pcm.process(input, gain.get(), |frame| {
                let _ = sender.try_send(frame);
            });
        },
        move |error| {
            log::error!("Audio stream error: {error}");
            device_lost.store(true, Ordering::SeqCst);
        },
        None,
    )
}
