//! The computer's displays, and finding the one the operator picked.

use serde::{Deserialize, Serialize};
use tauri::Monitor;

/// A display, in the shape the frontend's `availableMonitors` gives. A pick
/// names its display this way, since an index can point at another display
/// once the list changes.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
pub struct Display {
    pub(super) name: Option<String>,
    pub(super) position: Point,
    pub(super) size: Extent,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub(super) struct Point {
    pub(super) x: i32,
    pub(super) y: i32,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub(super) struct Extent {
    pub(super) width: u32,
    pub(super) height: u32,
}

/// A saved pick: the display, and whether its name was its own when the
/// operator picked it. Only then may the name find it after it moves.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    #[serde(flatten)]
    pub(super) display: Display,
    /// No other display had its name at the pick, and the name is one the
    /// display gives itself. Settings saved before this was kept read false.
    #[serde(default)]
    pub(super) name_unique: bool,
}

/// Whether `name` belongs to the display rather than to the output it is
/// plugged into. On Windows tao 0.34 names a display by its adapter output,
/// `\\.\DISPLAY2`. On Linux it gives the GDK model, which on X11 is the
/// output's name, such as `HDMI-1`, or `screen` when the X server can't
/// say. Any monitor on that output gets those. On Wayland the GDK model and
/// on macOS "Monitor #" and the model number come from the display, so two
/// of the same model share one. The frontend's `isOwnName` uses the same
/// rule.
pub(super) fn is_own_name(name: &str) -> bool {
    let slot = name
        .get(..SLOT_PREFIX.len())
        .is_some_and(|p| p.eq_ignore_ascii_case(SLOT_PREFIX));
    !slot && !name.eq_ignore_ascii_case("screen") && !is_connector(name)
}

/// How Windows names a display output.
const SLOT_PREFIX: &str = r"\\.\DISPLAY";

/// Whether `name` is an X11 output name: words of letters joined by `-`,
/// maybe a `-`, then numbers joined by `.` or `-`, as in `HDMI-1`, `eDP1`,
/// `HDMI-A-0`, `USB-C-0`, `DP-1.2` or `DUMMY0`. Or `default`. A model name
/// such as `DELL U2415` has a space, so it is not one. The frontend's
/// `CONNECTOR` uses the same rule.
fn is_connector(name: &str) -> bool {
    if name.eq_ignore_ascii_case("default") {
        return true;
    }
    let b = name.as_bytes();
    let run =
        |from: usize, is: fn(&u8) -> bool| from + b[from..].iter().take_while(|c| is(c)).count();
    // Words of letters, joined by `-`.
    let mut i = 0;
    loop {
        let end = run(i, u8::is_ascii_alphabetic);
        if end == i {
            return false;
        }
        i = end;
        if b.get(i) == Some(&b'-') && b.get(i + 1).is_some_and(u8::is_ascii_alphabetic) {
            i += 1;
        } else {
            break;
        }
    }
    if b.get(i) == Some(&b'-') {
        i += 1;
    }
    // Numbers, joined by `.` or `-`.
    loop {
        let end = run(i, u8::is_ascii_digit);
        if end == i {
            return false;
        }
        match b.get(end) {
            None => return true,
            Some(b'.' | b'-') => i = end + 1,
            Some(_) => return false,
        }
    }
}

impl From<&Monitor> for Display {
    fn from(m: &Monitor) -> Self {
        Self {
            name: m.name().cloned(),
            position: Point {
                x: m.position().x,
                y: m.position().y,
            },
            size: Extent {
                width: m.size().width,
                height: m.size().height,
            },
        }
    }
}

/// The one display in `list` that `is` picks, or None when no display does.
/// Two that do are refused.
fn only_one(list: &[Display], is: impl Fn(&Display) -> bool) -> Result<Option<usize>, String> {
    let mut found = list
        .iter()
        .enumerate()
        .filter(|(_, d)| is(d))
        .map(|(i, _)| i);
    match (found.next(), found.next()) {
        (Some(_), Some(_)) => {
            Err("Two displays match that choice. Choose the screen again.".into())
        }
        (first, _) => Ok(first),
    }
}

/// Where `want` is in `list`. The display with its name, place and size
/// counts first. Failing that, a pick whose name was its own when it was made
/// is found by that name and its size, so a projector that moved to another
/// port is still found. Its mode stays the same, so a display of another size
/// is not it. A name shared at the pick, or a Windows slot name, never finds
/// a display that moved: another display can have that name now. A display
/// that is gone, or that two displays now match, is refused, so a window
/// never goes to a display that only took the chosen one's place. The
/// frontend's `matchDisplay` uses the same rule.
pub(super) fn match_display(list: &[Display], want: &Pick) -> Result<usize, String> {
    let d = &want.display;
    let by_name = want.name_unique && d.name.as_deref().is_some_and(is_own_name);
    let found = match only_one(list, |o| o == d)? {
        Some(i) => Some(i),
        None if by_name => only_one(list, |o| o.name == d.name && o.size == d.size)?,
        None => None,
    };
    found.ok_or_else(|| "That display isn't connected now. Choose the screen again.".into())
}

/// Which display in `list` a show uses. A named `display` wins over the
/// index and is refused when it is gone or ambiguous, so a list that changed
/// since the pick never sends the window to whatever now sits at that index.
/// Without one, as in settings saved before displays were named, the index
/// is used when it is in the list. None means fall back to the primary.
pub(super) fn choose_display(
    list: &[Display],
    monitor_index: Option<usize>,
    display: Option<&Pick>,
) -> Result<Option<usize>, String> {
    match display {
        Some(want) => match_display(list, want).map(Some),
        None => Ok(monitor_index.filter(|i| *i < list.len())),
    }
}
