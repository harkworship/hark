//! The names people know their displays by. On Windows, tao names a display
//! by its output, such as `\\.\DISPLAY2`, which says nothing at the desk.
//! Windows keeps the monitor's own name, such as `HP M27fw`, in the display
//! configuration. Other platforms already name displays by model, so this
//! lists nothing there.

use serde::Serialize;

/// The name to show for the display tao calls `name`.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct DisplayLabel {
    pub name: String,
    pub label: String,
}

/// The monitor names for the displays that are on now. Async, so the display
/// calls stay off the main thread while a display is plugged in.
#[tauri::command]
pub async fn display_labels() -> Vec<DisplayLabel> {
    #[cfg(windows)]
    {
        let mut labels = windows_labels();
        number_twins(&mut labels);
        labels
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[cfg(any(windows, test))]
fn from_wide(s: &[u16]) -> String {
    let end = s.iter().position(|&c| c == 0).unwrap_or(s.len());
    String::from_utf16_lossy(&s[..end]).trim().to_string()
}

/// A laptop's own panel has no useful model name, so it gets a plain one.
#[cfg(any(windows, test))]
fn label_for(built_in: bool, monitor: &str) -> Option<String> {
    if built_in {
        Some("Built-in screen".to_string())
    } else if monitor.is_empty() {
        None
    } else {
        Some(monitor.to_string())
    }
}

/// Two displays of the same model would read the same, so each of those gets
/// the number Windows gives it, like "Samsung TV (Display 3)".
#[cfg(any(windows, test))]
fn number_twins(labels: &mut [DisplayLabel]) {
    let twins: Vec<bool> = labels
        .iter()
        .map(|l| labels.iter().filter(|o| o.label == l.label).count() > 1)
        .collect();
    for (l, twin) in labels.iter_mut().zip(twins) {
        let number = l.name.trim_start_matches(r"\\.\DISPLAY");
        if twin && number != l.name {
            l.label = format!("{} (Display {number})", l.label);
        }
    }
}

/// The size a display query states for its packet, which Windows checks.
#[cfg(windows)]
#[expect(clippy::cast_possible_truncation, reason = "each packet is a few hundred bytes")]
const fn packet_size<T>() -> u32 {
    size_of::<T>() as u32
}

#[cfg(windows)]
fn windows_labels() -> Vec<DisplayLabel> {
    use windows::Win32::Devices::Display::{
        DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig,
        DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
        DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED,
        DISPLAYCONFIG_PATH_INFO, DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_TARGET_DEVICE_NAME,
        QDC_ONLY_ACTIVE_PATHS,
    };
    use windows::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS};

    // A display plugged in between the two calls changes how many paths
    // there are, and the query then asks for bigger buffers. Ask again.
    let mut tries = 0;
    let (mut paths, paths_len) = loop {
        let mut paths_len = 0u32;
        let mut modes_len = 0u32;
        // SAFETY: both pointers are to live u32s.
        let asked = unsafe {
            GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &raw mut paths_len, &raw mut modes_len)
        };
        if asked != ERROR_SUCCESS {
            return Vec::new();
        }
        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); paths_len as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); modes_len as usize];
        // SAFETY: the buffers hold as many entries as the lengths say, and
        // Windows writes back how many it filled.
        let read = unsafe {
            QueryDisplayConfig(
                QDC_ONLY_ACTIVE_PATHS,
                &raw mut paths_len,
                paths.as_mut_ptr(),
                &raw mut modes_len,
                modes.as_mut_ptr(),
                None,
            )
        };
        tries += 1;
        if read == ERROR_SUCCESS {
            break (paths, paths_len);
        }
        if read != ERROR_INSUFFICIENT_BUFFER || tries == 3 {
            return Vec::new();
        }
    };
    paths.truncate(paths_len as usize);

    let mut labels = Vec::new();
    for path in &paths {
        let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
        source.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
        source.header.size = packet_size::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>();
        source.header.adapterId = path.sourceInfo.adapterId;
        source.header.id = path.sourceInfo.id;
        let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
        target.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
        target.header.size = packet_size::<DISPLAYCONFIG_TARGET_DEVICE_NAME>();
        target.header.adapterId = path.targetInfo.adapterId;
        target.header.id = path.targetInfo.id;
        // SAFETY: each header starts a packet of the size it states.
        let ok = unsafe {
            DisplayConfigGetDeviceInfo(&raw mut source.header) == 0
                && DisplayConfigGetDeviceInfo(&raw mut target.header) == 0
        };
        if !ok {
            continue;
        }
        let tech = target.outputTechnology;
        let built_in = tech == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL
            || tech == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED
            || tech == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED;
        let name = from_wide(&source.viewGdiDeviceName);
        if let (false, Some(label)) =
            (name.is_empty(), label_for(built_in, &from_wide(&target.monitorFriendlyDeviceName)))
        {
            // Mirrored displays share a source. The first name stands.
            if !labels.iter().any(|l: &DisplayLabel| l.name == name) {
                labels.push(DisplayLabel { name, label });
            }
        }
    }
    labels
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wide_name_stops_at_its_nul() {
        let mut w: Vec<u16> = "HP M27fw".encode_utf16().collect();
        w.extend([0, 65, 66]);
        assert_eq!(from_wide(&w), "HP M27fw");
    }

    #[test]
    fn two_of_the_same_model_get_their_numbers() {
        let label = |name: &str, label: &str| DisplayLabel { name: name.into(), label: label.into() };
        let mut labels = vec![
            label(r"\\.\DISPLAY1", "Built-in screen"),
            label(r"\\.\DISPLAY2", "Samsung TV"),
            label(r"\\.\DISPLAY3", "Samsung TV"),
        ];
        number_twins(&mut labels);
        let shown: Vec<&str> = labels.iter().map(|l| l.label.as_str()).collect();
        assert_eq!(shown, ["Built-in screen", "Samsung TV (Display 2)", "Samsung TV (Display 3)"]);
    }

    #[test]
    fn the_laptop_panel_is_the_built_in_screen() {
        assert_eq!(label_for(true, "").as_deref(), Some("Built-in screen"));
        assert_eq!(label_for(false, "EPSON PJ").as_deref(), Some("EPSON PJ"));
        assert_eq!(label_for(false, ""), None);
    }
}
