use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::command::{ByRole, Role};

/// How long a code works.
pub const CODE_LIFE: Duration = Duration::from_secs(5 * 60);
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
    /// The code was this role's.
    Paired(Role),
    /// Wrong, or the code has run out, which looks the same to the phone.
    /// `retired` names the codes whose tries this miss used up.
    Wrong { retired: ByRole<bool> },
    TooMany { retry_after: u64 },
}

struct Active {
    info: CodeInfo,
    expires: Instant,
    failures: u32,
}

#[derive(Default)]
struct Slot {
    active: Option<Active>,
    last: Option<String>,
}

#[derive(Default)]
struct Address {
    fails: u32,
    locked_until: Option<Instant>,
}

/// The two codes, one for each role, and the pairing limits they share. Pure
/// state with the clock passed in, so the rules can be tested without waiting.
#[derive(Default)]
pub struct CodeStore {
    slots: ByRole<Slot>,
    addresses: HashMap<String, Address>,
}

impl CodeStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Make a new code for `role` from the system's random source, replacing
    /// that role's current one.
    pub fn issue(&mut self, role: Role, now: Instant, unix_ms: u64) -> CodeInfo {
        self.issue_from(role, now, unix_ms, random_code)
    }

    /// Like `issue`, with the digits from `generate`. A code equal to the
    /// role's previous one, or to the other role's working one, is never used.
    pub fn issue_from(
        &mut self,
        role: Role,
        now: Instant,
        unix_ms: u64,
        mut generate: impl FnMut() -> String,
    ) -> CodeInfo {
        let mut code = generate();
        for _ in 0..16 {
            if !self.taken(role, &code, now) {
                break;
            }
            code = generate();
        }
        while self.taken(role, &code, now) {
            code = next_after(&code);
        }
        let info = CodeInfo {
            code: code.clone(),
            expires_at: unix_ms + u64::try_from(CODE_LIFE.as_millis()).unwrap_or(0),
        };
        let slot = self.slots.get_mut(role);
        slot.last = Some(code);
        slot.active = Some(Active { info: info.clone(), expires: now + CODE_LIFE, failures: 0 });
        info
    }

    fn taken(&self, role: Role, code: &str, now: Instant) -> bool {
        let other = self.slots.get(role.other()).active.as_ref().filter(|a| now < a.expires);
        self.slots.get(role).last.as_deref() == Some(code) || other.is_some_and(|a| a.info.code == code)
    }

    /// Use a code someone else chose, such as the relay. Tries start again at
    /// zero. It lasts until `expires_unix_ms`, never longer than a local code.
    pub fn install(&mut self, role: Role, code: String, now: Instant, unix_ms: u64, expires_unix_ms: u64) -> CodeInfo {
        let life = Duration::from_millis(expires_unix_ms.saturating_sub(unix_ms)).min(CODE_LIFE);
        let info = CodeInfo { code: code.clone(), expires_at: unix_ms + u64::try_from(life.as_millis()).unwrap_or(0) };
        let slot = self.slots.get_mut(role);
        slot.last = Some(code);
        slot.active = Some(Active { info: info.clone(), expires: now + life, failures: 0 });
        info
    }

    /// Drop `role`'s code. Returns whether there was one.
    pub fn retire(&mut self, role: Role) -> bool {
        self.slots.get_mut(role).active.take().is_some()
    }

    /// `role`'s code, while it still works.
    pub fn current(&self, role: Role, now: Instant) -> Option<&CodeInfo> {
        self.slots.get(role).active.as_ref().filter(|a| now < a.expires).map(|a| &a.info)
    }

    /// One try with `given` from `address`. A wrong try counts against the
    /// address and against both codes.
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

        // Both codes are always compared, so the time taken doesn't say which one is live.
        let matches = |slot: &Slot| {
            slot.active.as_ref().is_some_and(|a| now < a.expires && same_digits(&a.info.code, given))
        };
        let (preacher, operator) = (matches(&self.slots.preacher), matches(&self.slots.operator));
        let paired = if preacher {
            Some(Role::Preacher)
        } else if operator {
            Some(Role::Operator)
        } else {
            None
        };
        if let Some(role) = paired {
            self.addresses.remove(address);
            return Attempt::Paired(role);
        }

        entry.fails += 1;
        if entry.fails >= ADDRESS_FAILS {
            entry.fails = 0;
            entry.locked_until = Some(now + LOCKOUT);
        }
        let mut retired = ByRole::default();
        for role in Role::BOTH {
            let slot = self.slots.get_mut(role);
            if let Some(active) = slot.active.as_mut().filter(|a| now < a.expires) {
                active.failures += 1;
                if active.failures >= CODE_FAILS {
                    slot.active = None;
                    *retired.get_mut(role) = true;
                }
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
    const OP: Role = Role::Operator;
    const PR: Role = Role::Preacher;

    fn store_with(code: &str, now: Instant) -> CodeStore {
        let mut store = CodeStore::new();
        store.issue_from(OP, now, 1_000, || code.to_string());
        store
    }

    fn wrong() -> Attempt {
        Attempt::Wrong { retired: ByRole::default() }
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
        let info = store.issue_from(OP, now, 0, || answers.next().unwrap().to_string());
        assert_eq!(info.code, "654321");
        // A generator stuck on the old value still gets a different one.
        let info = store.issue_from(OP, now, 0, || "654321".to_string());
        assert_eq!(info.code, "654322");
        // Even a retired code can't come straight back.
        store.retire(OP);
        let info = store.issue_from(OP, now, 0, || "654322".to_string());
        assert_eq!(info.code, "654323");
    }

    #[test]
    fn a_code_works_for_many_phones_until_it_expires() {
        let now = Instant::now();
        let mut store = store_with("000123", now);
        assert_eq!(store.attempt(now, "10.0.0.1", "000123"), Attempt::Paired(OP));
        assert_eq!(store.attempt(now + T0, "10.0.0.2", "000123"), Attempt::Paired(OP));
        let almost = now + CODE_LIFE.checked_sub(T0).unwrap();
        assert_eq!(store.attempt(almost, "10.0.0.3", "000123"), Attempt::Paired(OP));
        assert_eq!(store.attempt(now + CODE_LIFE, "10.0.0.4", "000123"), wrong());
        assert!(store.current(OP, now + CODE_LIFE).is_none());
        assert!(store.current(OP, almost).is_some());
    }

    #[test]
    fn an_installed_code_works_resets_misses_and_is_capped_at_a_codes_life() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        for _ in 0..3 {
            store.attempt(now, "a", "000000");
        }
        let info = store.install(OP, "222222".into(), now, 1_000, 1_000 + 60_000);
        assert_eq!(info.expires_at, 61_000);
        assert_eq!(store.attempt(now, "b", "222222"), Attempt::Paired(OP));
        assert_eq!(store.attempt(now, "b", "111111"), wrong());
        let long = store.install(OP, "333333".into(), now, 1_000, 1_000 + 3_600_000);
        assert_eq!(long.expires_at, 1_000 + 300_000);
        assert!(store.current(OP, now + CODE_LIFE).is_none());
        // One already over when it comes never works.
        store.install(OP, "444444".into(), now, 1_000, 500);
        assert_eq!(store.attempt(now, "c", "444444"), wrong());
    }

    #[test]
    fn an_installed_code_is_for_its_own_role_and_never_comes_straight_back() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        store.install(PR, "222222".into(), now, 0, 60_000);
        assert_eq!(store.attempt(now, "a", "222222"), Attempt::Paired(PR));
        assert_eq!(store.attempt(now, "a", "111111"), Attempt::Paired(OP));
        store.retire(PR);
        assert_eq!(store.issue_from(PR, now, 0, || "222222".into()).code, "222223");
    }

    #[test]
    fn expiry_time_is_in_unix_ms() {
        let mut store = CodeStore::new();
        let info = store.issue(PR, Instant::now(), 1_700_000_000_000);
        assert_eq!(info.expires_at, 1_700_000_300_000);
    }

    #[test]
    fn wrong_and_expired_look_the_same_and_no_code_is_wrong() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        let miss = store.attempt(now, "a", "222222");
        let expired = store.attempt(now + CODE_LIFE + T0, "b", "111111");
        assert_eq!(miss, expired);
        let mut none = CodeStore::new();
        assert_eq!(none.attempt(now, "a", "111111"), miss);
        // A short or long guess is just wrong.
        assert_eq!(store.attempt(now, "c", "11111"), miss);
        assert_eq!(store.attempt(now, "c", "1111111"), miss);
    }

    #[test]
    fn five_wrong_codes_lock_an_address_for_a_minute() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        for _ in 0..5 {
            assert_eq!(store.attempt(now, "a", "000000"), wrong());
        }
        // Even the right code waits out the lockout.
        assert_eq!(store.attempt(now + T0, "a", "111111"), Attempt::TooMany { retry_after: 60 });
        assert_eq!(store.attempt(now, "a", "111111"), Attempt::TooMany { retry_after: 61 });
        // Another address is not affected.
        assert_eq!(store.attempt(now + T0, "b", "111111"), Attempt::Paired(OP));
        // The wait is over, so another slip is only one miss, and the right code works.
        assert_eq!(store.attempt(now + LOCKOUT, "a", "000000"), wrong());
        assert_eq!(store.attempt(now + LOCKOUT, "a", "111111"), Attempt::Paired(OP));
    }

    #[test]
    fn a_good_code_clears_an_addresss_misses() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        for _ in 0..4 {
            store.attempt(now, "a", "000000");
        }
        assert_eq!(store.attempt(now, "a", "111111"), Attempt::Paired(OP));
        for _ in 0..4 {
            assert_eq!(store.attempt(now, "a", "000000"), wrong());
        }
    }

    #[test]
    fn twenty_wrong_codes_retire_the_code() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        let mut last = Attempt::Paired(OP);
        for i in 0..20 {
            last = store.attempt(now, &format!("10.0.0.{i}"), "000000");
        }
        assert_eq!(last, Attempt::Wrong { retired: ByRole { preacher: false, operator: true } });
        assert!(store.current(OP, now).is_none());
        // The right code no longer works, and a retire has nothing left to drop.
        assert_eq!(store.attempt(now, "10.9.9.9", "111111"), wrong());
        assert!(!store.retire(OP));
    }

    #[test]
    fn a_new_code_starts_with_a_clean_count() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        for i in 0..19 {
            store.attempt(now, &format!("10.0.0.{i}"), "000000");
        }
        store.issue_from(OP, now, 0, || "222222".to_string());
        assert_eq!(store.attempt(now, "10.1.1.1", "000000"), wrong());
        assert_eq!(store.attempt(now, "10.1.1.2", "222222"), Attempt::Paired(OP));
    }

    #[test]
    fn a_flood_of_addresses_cannot_grow_the_table_without_end() {
        let now = Instant::now();
        let mut store = store_with("111111", now);
        // Retire after 20 would end this early, so use no code at all.
        store.retire(OP);
        for i in 0..2000 {
            store.attempt(now, &format!("flood-{i}"), "000000");
        }
        assert!(store.addresses.len() <= MAX_ADDRESSES);
    }

    #[test]
    fn a_flood_of_addresses_does_not_let_a_locked_one_back_in() {
        let now = Instant::now();
        let mut store = CodeStore::new();
        for _ in 0..5 {
            store.attempt(now, "guesser", "000000");
        }
        for i in 0..=MAX_ADDRESSES {
            store.attempt(now, &format!("flood-{i}"), "000000");
        }
        store.issue_from(OP, now, 0, || "111111".into());
        assert_eq!(store.attempt(now, "guesser", "111111"), Attempt::TooMany { retry_after: 61 });
    }

    #[test]
    fn each_code_pairs_only_its_own_role_and_the_other_stays_valid() {
        let now = Instant::now();
        let mut store = CodeStore::new();
        store.issue_from(PR, now, 0, || "111111".into());
        store.issue_from(OP, now, 0, || "222222".into());
        assert_eq!(store.attempt(now, "a", "111111"), Attempt::Paired(PR));
        assert_eq!(store.attempt(now, "a", "222222"), Attempt::Paired(OP));
        // A new code for one role leaves the other's alone.
        store.issue_from(PR, now, 0, || "333333".into());
        assert_eq!(store.attempt(now, "a", "111111"), wrong());
        assert_eq!(store.attempt(now, "b", "222222"), Attempt::Paired(OP));
        assert_eq!(store.attempt(now, "b", "333333"), Attempt::Paired(PR));
        assert!(store.retire(PR));
        assert!(store.current(PR, now).is_none());
        assert_eq!(store.current(OP, now).map(|c| c.code.as_str()), Some("222222"));
    }

    #[test]
    fn the_two_roles_never_share_a_code() {
        let now = Instant::now();
        let mut store = CodeStore::new();
        store.issue_from(OP, now, 0, || "444444".into());
        let info = store.issue_from(PR, now, 0, || "444444".into());
        assert_eq!(info.code, "444445");
        assert_eq!(store.attempt(now, "a", "444444"), Attempt::Paired(OP));
    }

    #[test]
    fn wrong_tries_from_one_address_count_across_both_codes() {
        let now = Instant::now();
        let mut store = CodeStore::new();
        store.issue_from(PR, now, 0, || "111111".into());
        store.issue_from(OP, now, 0, || "222222".into());
        for _ in 0..5 {
            assert_eq!(store.attempt(now, "a", "000000"), wrong());
        }
        // Both right codes wait out the same lockout.
        assert_eq!(store.attempt(now + T0, "a", "111111"), Attempt::TooMany { retry_after: 60 });
        assert_eq!(store.attempt(now + T0, "a", "222222"), Attempt::TooMany { retry_after: 60 });
    }

    #[test]
    fn twenty_wrong_tries_retire_both_codes_and_say_so() {
        let now = Instant::now();
        let mut store = CodeStore::new();
        store.issue_from(PR, now, 0, || "111111".into());
        store.issue_from(OP, now, 0, || "222222".into());
        let mut last = Attempt::Paired(OP);
        for i in 0..20 {
            last = store.attempt(now, &format!("10.0.0.{i}"), "000000");
        }
        assert_eq!(last, Attempt::Wrong { retired: ByRole { preacher: true, operator: true } });
        assert!(store.current(PR, now).is_none() && store.current(OP, now).is_none());
    }

    #[test]
    fn wrong_tries_retire_only_a_code_that_still_works() {
        let now = Instant::now();
        let mut store = CodeStore::new();
        store.issue_from(OP, now, 0, || "222222".into());
        let later = now + CODE_LIFE;
        store.issue_from(PR, later, 0, || "111111".into());
        let mut last = Attempt::Paired(PR);
        for i in 0..20 {
            last = store.attempt(later, &format!("10.0.0.{i}"), "000000");
        }
        assert_eq!(last, Attempt::Wrong { retired: ByRole { preacher: true, operator: false } });
    }
}
