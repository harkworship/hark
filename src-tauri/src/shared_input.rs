//! Lets the sound background hear an input that listening already has open.
//!
//! Some inputs open only once at a time. If the sound background held one,
//! listening could not start on it. So listening and the mic check always open
//! their own input and lend its frames, and the sound background opens one
//! only while nobody lends it.

use std::sync::{Condvar, Mutex};
use std::time::Duration;

use hark_audio::AudioFrame;

use crate::state::lock_or_recover;

/// How long a lender waits for the sound background to let go of the input.
/// It lets go within a frame, about 20 ms.
const LET_GO_WAIT: Duration = Duration::from_secs(1);

pub static INPUT: SharedInput = SharedInput::new();

pub struct SharedInput {
    now: Mutex<Now>,
    let_go: Condvar,
}

struct Now {
    next: u64,
    loan: Option<(u64, Option<String>)>,
    seat: Option<Seated>,
}

struct Seated {
    id: u64,
    device: Option<String>,
    frames: crossbeam_channel::Sender<AudioFrame>,
    /// It has opened the input itself.
    open: bool,
}

impl Now {
    fn id(&mut self) -> u64 {
        self.next += 1;
        self.next
    }

    fn holds_open(&self, device: Option<&String>) -> bool {
        self.seat
            .as_ref()
            .is_some_and(|s| s.open && s.device.as_ref() == device)
    }
}

impl SharedInput {
    const fn new() -> Self {
        Self {
            now: Mutex::new(Now {
                next: 0,
                loan: None,
                seat: None,
            }),
            let_go: Condvar::new(),
        }
    }

    /// Lend `device`'s frames until the loan is dropped. Call this before
    /// opening the input: it returns once the sound background has let go of it.
    pub fn lend(&self, device: Option<&String>) -> Loan<'_> {
        let mut now = lock_or_recover(&self.now);
        let id = now.id();
        now.loan = Some((id, device.cloned()));
        let (now, _) = self
            .let_go
            .wait_timeout_while(now, LET_GO_WAIT, |now| now.holds_open(device))
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        drop(now);
        Loan { input: self, id }
    }

    /// Hear `device`, through a loan or by opening it. A new seat takes the
    /// place of the one before.
    pub fn sit(
        &self,
        device: Option<String>,
        frames: crossbeam_channel::Sender<AudioFrame>,
    ) -> Seat<'_> {
        let mut now = lock_or_recover(&self.now);
        let id = now.id();
        now.seat = Some(Seated {
            id,
            device,
            frames,
            open: false,
        });
        Seat { input: self, id }
    }
}

/// An open input whose frames the sound background may have.
pub struct Loan<'a> {
    input: &'a SharedInput,
    id: u64,
}

impl Loan<'_> {
    pub fn offer(&self, frame: &AudioFrame) {
        let now = lock_or_recover(&self.input.now);
        let (Some((id, device)), Some(seat)) = (&now.loan, &now.seat) else {
            return;
        };
        if *id == self.id && *device == seat.device {
            // Full means the background is behind. It wants only the newest sound.
            let _ = seat.frames.try_send(frame.clone());
        }
    }
}

impl Drop for Loan<'_> {
    fn drop(&mut self) {
        let mut now = lock_or_recover(&self.input.now);
        if now.loan.as_ref().is_some_and(|(id, _)| *id == self.id) {
            now.loan = None;
        }
    }
}

/// The sound background's place at the input.
pub struct Seat<'a> {
    input: &'a SharedInput,
    id: u64,
}

impl Seat<'_> {
    /// Whether the input's frames come through a loan.
    pub fn lent(&self) -> bool {
        let now = lock_or_recover(&self.input.now);
        match (&now.loan, &now.seat) {
            (Some((_, device)), Some(seat)) => seat.id == self.id && *device == seat.device,
            _ => false,
        }
    }

    /// Claim the input to open it here. False while it is lent, or once a
    /// newer seat has taken over.
    pub fn claim(&self) -> bool {
        let mut now = lock_or_recover(&self.input.now);
        let lent = now.loan.as_ref().map(|(_, device)| device.clone());
        match &mut now.seat {
            Some(seat) if seat.id == self.id && lent.as_ref() != Some(&seat.device) => {
                seat.open = true;
                true
            }
            _ => false,
        }
    }

    /// The input opened here is closed again.
    pub fn let_go(&self) {
        let mut now = lock_or_recover(&self.input.now);
        if let Some(seat) = now.seat.as_mut().filter(|seat| seat.id == self.id) {
            seat.open = false;
        }
        drop(now);
        self.input.let_go.notify_all();
    }
}

impl Drop for Seat<'_> {
    fn drop(&mut self) {
        let mut now = lock_or_recover(&self.input.now);
        if now.seat.as_ref().is_some_and(|seat| seat.id == self.id) {
            now.seat = None;
        }
        drop(now);
        self.input.let_go.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::SharedInput;
    use hark_audio::{AudioFrame, FRAME_SAMPLES};

    fn frame() -> AudioFrame {
        AudioFrame {
            samples: [0.1; FRAME_SAMPLES],
            timestamp_ms: 0,
        }
    }

    fn mixer() -> String {
        "mixer".to_owned()
    }

    #[test]
    fn a_lent_input_is_heard_and_never_opened_twice() {
        let input = SharedInput::new();
        let (tx, rx) = crossbeam_channel::bounded(4);
        let seat = input.sit(Some(mixer()), tx);
        let loan = input.lend(Some(&mixer()));
        assert!(seat.lent());
        assert!(!seat.claim());
        loan.offer(&frame());
        assert_eq!(rx.try_iter().count(), 1);

        drop(loan);
        assert!(!seat.lent());
        assert!(seat.claim());
    }

    #[test]
    fn another_input_is_neither_heard_nor_waited_for() {
        let input = SharedInput::new();
        let (tx, rx) = crossbeam_channel::bounded(4);
        let seat = input.sit(Some(mixer()), tx);
        assert!(seat.claim());
        let loan = input.lend(None);
        loan.offer(&frame());
        assert!(!seat.lent());
        assert_eq!(rx.try_iter().count(), 0);
    }

    #[test]
    fn a_lender_waits_until_the_input_is_let_go() {
        let input = SharedInput::new();
        let (tx, _rx) = crossbeam_channel::bounded(4);
        let seat = input.sit(Some(mixer()), tx);
        assert!(seat.claim());
        let closed = std::sync::atomic::AtomicBool::new(false);
        std::thread::scope(|scope| {
            let lender = scope.spawn(|| {
                let _loan = input.lend(Some(&mixer()));
                closed.load(std::sync::atomic::Ordering::SeqCst)
            });
            while !seat.lent() {
                std::thread::yield_now();
            }
            closed.store(true, std::sync::atomic::Ordering::SeqCst);
            seat.let_go();
            assert!(
                lender.join().unwrap(),
                "it opened before the input was free"
            );
        });
    }

    #[test]
    fn an_old_loan_or_seat_ending_leaves_the_new_one() {
        let input = SharedInput::new();
        let (tx, rx) = crossbeam_channel::bounded(4);
        let old_seat = input.sit(Some(mixer()), tx.clone());
        let seat = input.sit(Some(mixer()), tx);
        let old_loan = input.lend(Some(&mixer()));
        let loan = input.lend(Some(&mixer()));
        drop(old_seat);
        old_loan.offer(&frame());
        drop(old_loan);
        assert!(seat.lent());
        loan.offer(&frame());
        assert_eq!(rx.try_iter().count(), 1);
    }
}
