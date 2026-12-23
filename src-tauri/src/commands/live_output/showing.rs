//! Showing a screen's window: a hide always wins, and where the window went is read back.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;

use super::displays::Display;
use super::STAGE_LABEL;

/// Where the last show put a screen window, for a control window that
/// reloads while the screen stays up. The display the show asked for and the
/// one the window reported are kept apart, so a move the system ignored is
/// still known after the reload.
#[derive(Serialize, Clone, PartialEq, Eq, Debug)]
pub struct Shown {
    /// The display the show sent the window to.
    pub(super) display: Display,
    /// It was the screen's choice, not the display a show falls back to.
    pub(super) chosen: bool,
    /// The show read the window's display back. False until the read-back
    /// ends, so a control window that reloads during it isn't warned.
    pub(super) checked: bool,
    /// The read-back is still running. A control window that reloads then
    /// asks again once it ends, rather than take the show as unchecked.
    pub(super) pending: bool,
    /// The display the window reported after the move. None until the
    /// read-back ends, when there was none, or when the system never says.
    pub(super) on: Option<Display>,
}

/// Keep what the read-back gave as where the window is, and whether the show
/// asked for one, while `slot` still holds the show that sent it to `sent`.
pub(super) fn confirm_shown(slot: &mut Option<Shown>, sent: &Display, on: Option<Display>, checked: bool) {
    if let Some(shown) = slot.as_mut().filter(|s| &s.display == sent) {
        shown.on = on;
        shown.checked = checked;
        shown.pending = false;
    }
}

/// Keeps a hide ahead of any show that started before it.
pub(super) struct ShowGuard {
    /// Bumped by every hide.
    pub(super) hides: AtomicU64,
    /// Shows run one at a time, over both screens. An older show can't hide a
    /// newer one, and a show sees where the other screen went before it takes
    /// a display. Only shows wait on it: a hide never does.
    pub(super) shows: &'static Mutex<()>,
    /// Where the window was last shown. A control window that reloads
    /// while the screen stays up reads it to know what to watch.
    pub(super) shown_on: Mutex<Option<Shown>>,
}

impl ShowGuard {
    pub(super) const fn new() -> Self {
        Self {
            hides: AtomicU64::new(0),
            shows: &SHOWS,
            shown_on: Mutex::new(None),
        }
    }
}

static SHOWS: Mutex<()> = Mutex::new(());

static LIVE_GUARD: ShowGuard = ShowGuard::new();

static STAGE_GUARD: ShowGuard = ShowGuard::new();

pub(super) fn guard(label: &str) -> &'static ShowGuard {
    if label == STAGE_LABEL {
        &STAGE_GUARD
    } else {
        &LIVE_GUARD
    }
}

/// Show the window unless a hide came after `asked`, the hide count when the
/// show was asked for. A hide that lands while the window shows is undone
/// right after, so the hide wins either way. True when the window is left
/// showing.
pub(super) fn show_unless_hidden(
    hides: &AtomicU64,
    asked: u64,
    show: impl FnOnce() -> Result<(), String>,
    hide: impl FnOnce(),
) -> Result<bool, String> {
    if hides.load(Ordering::SeqCst) != asked {
        return Ok(false);
    }
    show()?;
    if hides.load(Ordering::SeqCst) != asked {
        hide();
        return Ok(false);
    }
    Ok(true)
}

/// How many times the window's display is read back after a move.
pub(super) const READ_BACK_TRIES: u32 = 10;

/// The wait between read-backs, so about a second in all.
pub(super) const READ_BACK_WAIT: Duration = Duration::from_millis(100);

/// How many times a show reads the window's display back. Only a caller that
/// checks where the window went, as a move back or a pick does, waits for it.
/// A plain Show from a button doesn't look at it, so it reads nothing and
/// returns at once.
pub(super) const fn read_back_tries(confirm: bool) -> u32 {
    if confirm {
        READ_BACK_TRIES
    } else {
        0
    }
}

/// Read the window's display until it reports `target`, at most `tries` times,
/// calling `pause` between reads. On macOS and Linux a move is only queued, so
/// the first read can still give the old display. Returns the last answer:
/// `target` once it lands, or what the window reported last, or None when the
/// system never says (Wayland).
pub(super) fn read_back(
    target: Option<&Display>,
    tries: u32,
    mut read: impl FnMut() -> Option<Display>,
    mut pause: impl FnMut(),
) -> Option<Display> {
    let mut last = None;
    for i in 0..tries {
        if i > 0 {
            pause();
        }
        last = read();
        if target.is_none() || last.as_ref() == target {
            break;
        }
    }
    last
}

/// The window was hidden while its display was read back.
#[derive(Debug, PartialEq)]
pub(super) struct HiddenMeanwhile;

/// Read the window's display back as [`read_back`] does, then look at the
/// hide count again. Esc or Alt+F4 on a screen that shares the operator's
/// display can hide it during the wait. That is an error here, so the show
/// reports the window hidden rather than open.
pub(super) fn read_back_unless_hidden(
    hides: &AtomicU64,
    asked: u64,
    target: Option<&Display>,
    tries: u32,
    read: impl FnMut() -> Option<Display>,
    pause: impl FnMut(),
) -> Result<Option<Display>, HiddenMeanwhile> {
    let on = read_back(target, tries, read, pause);
    if hides.load(Ordering::SeqCst) == asked {
        Ok(on)
    } else {
        Err(HiddenMeanwhile)
    }
}
