use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde::Serialize;

/// How long a code works.
pub const CODE_LIFE: Duration = Duration::from_mins(5);
/// Wrong codes from one address before it is locked out.
const ADDRESS_FAILS: u32 = 5;
/// How long an address stays locked out.
const LOCKOUT: Duration = Duration::from_secs(60);
/// Wrong codes against one code before it is retired.
const CODE_FAILS: u32 = 20;
/// Addresses remembered at once. A flood past this forgets the quiet ones.
const MAX_ADDRESSES: usize = 256;

/// A code a phone can type, and when it stops working (unix ms).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeInfo {
    pub code: String,
    pub expires_at: u64,
}

/// What one try at pairing came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Attempt {
    Paired,
    /// Wrong, or the code has run out, which looks the same to the phone.
    /// `retired` is set when this miss used up the code's tries.
    Wrong { retired: bool },
    TooMany { retry_after: u64 },
}

struct Active {
    info: CodeInfo,
    expires: Instant,
    failures: u32,
}

#[derive(Default)]
struct Address {
    fails: u32,
    locked_until: Option<Instant>,
}

/// The current code and the pairing limits. Pure state with the clock passed
/// in, so the rules can be tested without waiting.
#[derive(Default)]
pub struct CodeStore {
    active: Option<Active>,
    last: Option<String>,
    addresses: HashMap<String, Address>,
}

impl CodeStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Make a new code from the system's random source, replacing any current one.
    pub fn issue(&mut self, now: Instant, unix_ms: u64) -> CodeInfo {
        self.issue_from(now, unix_ms, random_code)
    }

    /// Like `issue`, with the digits from `generate`. A code equal to the
    /// previous one is never used.
    pub fn issue_from(
        &mut self,
        now: Instant,
        unix_ms: u64,
        mut generate: impl FnMut() -> String,
    ) -> CodeInfo {
        let mut code = generate();
        for _ in 0..16 {
            if self.last.as_deref() != Some(code.as_str()) {
                break;
            }
            code = generate();
        }
        if self.last.as_deref() == Some(code.as_str()) {
            code = next_after(&code);
        }
        let info = CodeInfo {
            code: code.clone(),
            expires_at: unix_ms + u64::try_from(CODE_LIFE.as_millis()).unwrap_or(0),
        };
        self.last = Some(code);
        self.active = Some(Active { info: info.clone(), expires: now + CODE_LIFE, failures: 0 });
        info
    }

    /// Use a code someone else chose, such as the relay. Tries start again at
    /// zero. It lasts until `expires_unix_ms`, never longer than a local code.
    pub fn install(&mut self, code: String, now: Instant, unix_ms: u64, expires_unix_ms: u64) -> CodeInfo {
        let life = Duration::from_millis(expires_unix_ms.saturating_sub(unix_ms)).min(CODE_LIFE);
        let info = CodeInfo { code: code.clone(), expires_at: unix_ms + u64::try_from(life.as_millis()).unwrap_or(0) };
        self.last = Some(code);
        self.active = Some(Active { info: info.clone(), expires: now + life, failures: 0 });
        info
    }

    /// Drop the code. Returns whether there was one.
    pub fn retire(&mut self) -> bool {
        self.active.take().is_some()
    }

    /// The code, while it still works.
    pub fn current(&self, now: Instant) -> Option<&CodeInfo> {
        self.active.as_ref().filter(|a| now < a.expires).map(|a| &a.info)
    }

    /// One try with `given` from `address`.
    pub fn attempt(&mut self, now: Instant, address: &str, given: &str) -> Attempt {
        if self.addresses.len() >= MAX_ADDRESSES && !self.addresses.contains_key(address) {
            self.addresses.retain(|_, a| a.locked_until.is_some_and(|until| until > now));
            if self.addresses.len() >= MAX_ADDRESSES {
                self.addresses.clear();
            }
        }
        let entry = self.addresses.entry(address.to_string()).or_default();
        if let Some(until) = entry.locked_until {
            if now < until {
                return Attempt::TooMany { retry_after: (until - now).as_secs() + 1 };
            }
            *entry = Address::default();
        }

        let hit = self.active.as_ref().is_some_and(|a| now < a.expires && same_digits(&a.info.code, given));
        if hit {
            self.addresses.remove(address);
            return Attempt::Paired;
        }

        entry.fails += 1;
        if entry.fails >= ADDRESS_FAILS {
            entry.fails = 0;
            entry.locked_until = Some(now + LOCKOUT);
        }
        let mut retired = false;
        if let Some(active) = self.active.as_mut().filter(|a| now < a.expires) {
            active.failures += 1;
            if active.failures >= CODE_FAILS {
                self.active = None;
                retired = true;
            }
        }
        Attempt::Wrong { retired }
    }
}

/// Compare in time that doesn't depend on where the digits differ.
fn same_digits(code: &str, given: &str) -> bool {
    code.len() == given.len()
        && code.bytes().zip(given.bytes()).fold(0u8, |diff, (a, b)| diff | (a ^ b)) == 0
}

/// Six digits from the system's random source, leading zeros kept.
fn random_code() -> String {
    let bytes = *uuid::Uuid::new_v4().as_bytes();
    let n = u64::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7]]);
    format!("{:06}", n % 1_000_000)
}

fn next_after(code: &str) -> String {
    let n: u32 = code.parse().unwrap_or(0);
    format!("{:06}", (n + 1) % 1_000_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: Duration = Duration::from_secs(1);

    fn store_with(code: &str, now: Instant) -> CodeStore {
        let mut store = CodeStore::new();
        store.issue_from(now, 1_000, || code.to_string());
        store
    }

    #[test]
    fn a_code_is_six_digits_and_keeps_leading_zeros() {
        for _ in 0..200 {
            let code = random_code();
            assert_eq!(code.len(), 6);
            assert!(code.bytes().all(|b| b.is_ascii_digit()));
        }
        assert_eq!(format!("{:06}", 42), "000042");
        assert_eq!(next_after("999999"), "000000");
    }

    #[test]
    fn a_new_code_is_never_the_previous_one() {
        let now = Instant::now();
        let mut store = store_with("123456", now);
        let mut answers = ["123456", "123456", "654321"].into_iter();
        let info = store.issue_from(now, 0, || answers.next().unwrap().to_string());
        assert_eq!(info.code, "654321");
        // A generator stuck on the old value still gets a different one.
        let info = store.issue_from(now, 0, || "654321".to_string());
        assert_eq!(info.code, "654322");
        // Even a retired code can't come straight back.
        store.retire();
        let info = store.issue_from(now, 0, || "654322".to_string());
        assert_eq!(info.code, "654323");
    }

    #[test]
    fn a_code_works_for_many_phones_until_it_expires() {
        let now = Instant::now();
        let mut store = store_with("000123", now);
        assert_eq!(store.attempt(now, "10.0.0.1", "000123"), Attempt::Paired);
        assert_eq!(store.attempt(now + T0, "10.0.0.2", "000123"), Attempt::Paired);
        let almost = now + CODE_LIFE.checked_sub(T0).unwrap();
        assert_eq!(store.attempt(almost, "10.0.0.3", "000123"), Attempt::Paired);
        assert_eq!(store.attempt(now + CODE_LIFE, "10.0.0.4", "000123"), Attempt::Wrong { retired: false });
        assert!(store.current(now + CODE_LIFE).is_none());
        assert!(store.current(almost).is_some());
    }

    #[test]
    fn an_installed_code_works_resets_misses_and_is_capped_at_a_codes_life() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        for _ in 0..3 {
            store.attempt(now, "a", "000000");
        }
        let info = store.install("222222".into(), now, 1_000, 1_000 + 60_000);
        assert_eq!(info.expires_at, 61_000);
        assert_eq!(store.attempt(now, "b", "222222"), Attempt::Paired);
        assert_eq!(store.attempt(now, "b", "111111"), Attempt::Wrong { retired: false });
        let long = store.install("333333".into(), now, 1_000, 1_000 + 3_600_000);
        assert_eq!(long.expires_at, 1_000 + 300_000);
        assert!(store.current(now + CODE_LIFE).is_none());
    }

    #[test]
    fn expiry_time_is_in_unix_ms() {
        let mut store = CodeStore::new();
        let info = store.issue(Instant::now(), 1_700_000_000_000);
        assert_eq!(info.expires_at, 1_700_000_300_000);
    }

    #[test]
    fn wrong_and_expired_look_the_same_and_no_code_is_wrong() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        let wrong = store.attempt(now, "a", "222222");
        let expired = store.attempt(now + CODE_LIFE + T0, "b", "111111");
        assert_eq!(wrong, expired);
        let mut none = CodeStore::new();
        assert_eq!(none.attempt(now, "a", "111111"), wrong);
        // A short or long guess is just wrong.
        assert_eq!(store.attempt(now, "c", "11111"), wrong);
        assert_eq!(store.attempt(now, "c", "1111111"), wrong);
    }

    #[test]
    fn five_wrong_codes_lock_an_address_for_a_minute() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        for _ in 0..5 {
            assert_eq!(store.attempt(now, "a", "000000"), Attempt::Wrong { retired: false });
        }
        // Even the right code waits out the lockout.
        assert_eq!(store.attempt(now + T0, "a", "111111"), Attempt::TooMany { retry_after: 60 });
        assert_eq!(store.attempt(now, "a", "111111"), Attempt::TooMany { retry_after: 61 });
        // Another address is not affected.
        assert_eq!(store.attempt(now + T0, "b", "111111"), Attempt::Paired);
        assert_eq!(store.attempt(now + LOCKOUT, "a", "111111"), Attempt::Paired);
    }

    #[test]
    fn a_good_code_clears_an_addresss_misses() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        for _ in 0..4 {
            store.attempt(now, "a", "000000");
        }
        assert_eq!(store.attempt(now, "a", "111111"), Attempt::Paired);
        for _ in 0..4 {
            assert_eq!(store.attempt(now, "a", "000000"), Attempt::Wrong { retired: false });
        }
    }

    #[test]
    fn twenty_wrong_codes_retire_the_code() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        let mut last = Attempt::Paired;
        for i in 0..20 {
            last = store.attempt(now, &format!("10.0.0.{i}"), "000000");
        }
        assert_eq!(last, Attempt::Wrong { retired: true });
        assert!(store.current(now).is_none());
        // The right code no longer works, and a retire has nothing left to drop.
        assert_eq!(store.attempt(now, "10.9.9.9", "111111"), Attempt::Wrong { retired: false });
        assert!(!store.retire());
    }

    #[test]
    fn a_new_code_starts_with_a_clean_count() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        for i in 0..19 {
            store.attempt(now, &format!("10.0.0.{i}"), "000000");
        }
        store.issue_from(now, 0, || "222222".to_string());
        assert_eq!(store.attempt(now, "10.1.1.1", "000000"), Attempt::Wrong { retired: false });
        assert_eq!(store.attempt(now, "10.1.1.2", "222222"), Attempt::Paired);
    }

    #[test]
    fn a_flood_of_addresses_cannot_grow_the_table_without_end() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        // Retire after 20 would end this early, so use no code at all.
        store.retire();
        for i in 0..2000 {
            store.attempt(now, &format!("flood-{i}"), "000000");
        }
        assert!(store.addresses.len() <= MAX_ADDRESSES);
    }
}
