use super::*;
use crate::command::Policy;
use crate::status::{new_shared_status, push_status};

#[derive(Default)]
struct Log(Mutex<Vec<(String, Source)>>);

impl CommandSink for Log {
    fn emit(&self, event: &str, _: &str, source: Source) -> Result<(), CommandError> {
        self.0.lock().unwrap().push((event.to_string(), source));
        Ok(())
    }
}

fn hub() -> (Arc<Hub>, Arc<Log>, Arc<Mutex<Vec<Notice>>>) {
    let sink = Arc::new(Log::default());
    let notices = Arc::new(Mutex::new(Vec::new()));
    let seen = notices.clone();
    let notify: Notify = Arc::new(move |n| seen.lock().unwrap().push(n));
    (Hub::new("k".repeat(64), sink.clone(), new_shared_status(), notify, None), sink, notices)
}

fn allow(hub: &Hub, policy: Policy) {
    hub.status.send_modify(|s| s.policy = policy);
}

#[test]
fn a_preacher_is_held_to_the_policy_and_the_source_travels() {
    let (hub, sink, _) = hub();
    let blank = RemoteCommand::Blank(None);
    let refused = hub.control(Some(Role::Preacher), &blank, &Asked::default());
    assert_eq!(refused.status, 403);
    assert_eq!(refused.body, json!({ "success": false, "error": "not_allowed" }));
    assert!(sink.0.lock().unwrap().is_empty());

    allow(&hub, Policy { preacher_blank: true, preacher_heard: false });
    assert_eq!(hub.control(Some(Role::Preacher), &blank, &Asked::default()).status, 200);
    assert_eq!(hub.control(Some(Role::Operator), &RemoteCommand::Show(None), &Asked::default()).status, 200);
    assert_eq!(hub.control(None, &RemoteCommand::Hide, &Asked::default()).status, 200);
    let seen = sink.0.lock().unwrap().iter().map(|(_, s)| *s).collect::<Vec<_>>();
    assert_eq!(seen, [Source::Preacher, Source::Operator, Source::Api]);
}

#[test]
fn a_script_without_a_role_has_operator_rights() {
    let (hub, sink, _) = hub();
    assert_eq!(hub.control(None, &RemoteCommand::CueItem("a".into()), &Asked::default()).status, 200);
    assert_eq!(sink.0.lock().unwrap()[0].0, "remote:cue_item");
    assert_eq!(hub.snapshot_for(None).role, Some(Role::Operator));
}

#[test]
fn a_bad_value_is_a_400_and_a_stopped_hub_a_503() {
    let (hub, sink, _) = hub();
    assert_eq!(hub.control(None, &RemoteCommand::Confidence(f32::NAN), &Asked::default()).status, 400);
    hub.shut_down();
    let off = hub.control(None, &RemoteCommand::Next, &Asked::default());
    assert_eq!(off.status, 503);
    assert!(sink.0.lock().unwrap().is_empty());
    assert!(hub.new_code(Role::Operator).is_err());
    assert!(hub.new_code(Role::Preacher).is_err());
}

#[test]
fn a_picture_is_taken_knowing_whether_the_screen_is_blanked_and_which_it_is() {
    let (hub, _, _) = hub();
    for (blanked, screen_rev) in [(false, 4), (true, 5), (false, 6)] {
        push_status(&hub.status, StatusSnapshot { blanked, screen_rev, ..StatusSnapshot::default() });
        assert_eq!(hub.screen_state(), (blanked, screen_rev));
    }
}

#[test]
fn the_picture_is_kept_apart_from_the_status_and_counts_up() {
    let (hub, _, _) = hub();
    let heard = hub.watch_picture();
    assert!(hub.picture().is_none());

    assert!(hub.set_picture(PictureUpdate::Frame(vec![1, 2, 3], 6)));
    let (info, bytes) = hub.picture().unwrap();
    assert_eq!((info.seq, info.state, info.rev), (1, PictureState::Ok, Some(6)), "it keeps the screen it shows");
    assert_eq!(serde_json::to_value(info).unwrap(), serde_json::json!({ "seq": 1, "state": "ok", "rev": 6 }));
    assert_eq!(bytes.as_deref().map(Vec::as_slice), Some(&[1, 2, 3][..]));
    assert!(heard.has_changed().unwrap());
    assert_eq!(hub.snapshot_for(None), hub.status.borrow().for_role(Role::Operator), "the status carries no picture");

    // Closed and failed carry no bytes, and the same one twice is no news.
    assert!(hub.set_picture(PictureUpdate::Closed));
    assert!(!hub.set_picture(PictureUpdate::Closed));
    let (info, bytes) = hub.picture().unwrap();
    assert_eq!((info.seq, info.state, info.rev, bytes.is_none()), (2, PictureState::Closed, None, true));
    assert_eq!(serde_json::to_value(info).unwrap(), serde_json::json!({ "seq": 2, "state": "closed" }));
    assert!(hub.set_picture(PictureUpdate::Failed));

    // Clearing forgets it but the count goes on, so a phone that saw seq 3
    // never takes the next picture for the same one.
    hub.clear_picture();
    assert!(hub.picture().is_none());
    assert_eq!(*hub.watch_picture().borrow(), None);
    hub.set_picture(PictureUpdate::Frame(vec![4], 0));
    assert_eq!(hub.picture().unwrap().0.seq, 4);
}

#[test]
fn a_picture_over_the_limit_is_a_failure_not_a_send() {
    let (hub, _, _) = hub();
    assert!(hub.set_picture(PictureUpdate::Frame(vec![0; MAX_PICTURE_BYTES + 1], 0)));
    let (info, bytes) = hub.picture().unwrap();
    assert_eq!(info.state, PictureState::Failed);
    assert!(bytes.is_none());
    assert!(hub.set_picture(PictureUpdate::Frame(vec![0; MAX_PICTURE_BYTES], 0)));
}

#[test]
fn stopping_the_hub_drops_the_picture_and_the_operator_count_follows_the_phones() {
    let (hub, _, _) = hub();
    let mut operators = hub.watch_operators();
    // The picture loop sleeps until it's told of a change, so each one has to wake it.
    let mut told = || operators.has_changed().unwrap().then(|| *operators.borrow_and_update());
    let one = hub.open_stream(Role::Operator);
    assert_eq!(told(), Some(1));
    let preacher = hub.open_stream(Role::Preacher);
    assert_eq!(told(), None, "a preacher is not an operator");
    hub.set_relay_clients(ClientCounts { preacher: 0, operator: 2 });
    assert_eq!(told(), Some(3));
    drop(one);
    assert_eq!(told(), Some(2));
    hub.set_picture(PictureUpdate::Frame(vec![1], 0));
    hub.shut_down();
    assert_eq!(told(), Some(0));
    assert!(hub.picture().is_none());
    drop(preacher);
}

#[test]
fn pairing_gives_the_key_and_says_so() {
    let (hub, _, notices) = hub();
    let info = hub.new_code(Role::Operator).unwrap();
    let code = info.code.clone();
    let wrong = hub.pair("000000x", "1.1.1.1", Via::Lan);
    assert_eq!((wrong.status, wrong.body), (401, json!({ "error": "wrong_code" })));
    let ok = hub.pair(&code, "1.1.1.1", Via::Relay);
    assert_eq!((ok.status, ok.body), (200, json!({ "key": "k".repeat(64), "role": "operator" })));
    assert_eq!(
        *notices.lock().unwrap(),
        [Notice::Code(Role::Operator, Some(info)), Notice::Paired(Via::Relay, Role::Operator)]
    );
}

#[test]
fn each_code_gives_only_its_own_role_and_its_own_key() {
    let (hub, _, notices) = hub();
    let operator = hub.new_code(Role::Operator).unwrap();
    let preacher = hub.new_code(Role::Preacher).unwrap();
    assert_ne!(operator.code, preacher.code);
    assert_ne!(hub.key_for(Role::Preacher), hub.key_for(Role::Operator));

    let reply = hub.pair(&preacher.code, "1.1.1.1", Via::Lan);
    assert_eq!(reply.body, json!({ "key": hub.key_for(Role::Preacher), "role": "preacher" }));
    // The other code still works, and gives the other role.
    let reply = hub.pair(&operator.code, "1.1.1.2", Via::Lan);
    assert_eq!(reply.body, json!({ "key": hub.key(), "role": "operator" }));
    let paired: Vec<_> = notices.lock().unwrap().iter().filter(|n| matches!(n, Notice::Paired(..))).cloned().collect();
    assert_eq!(paired, [Notice::Paired(Via::Lan, Role::Preacher), Notice::Paired(Via::Lan, Role::Operator)]);
}

#[test]
fn a_new_code_for_one_role_leaves_the_other_alone() {
    let (hub, _, _) = hub();
    let operator = hub.new_code(Role::Operator).unwrap();
    let first = hub.new_code(Role::Preacher).unwrap();
    let second = hub.new_code(Role::Preacher).unwrap();
    assert_eq!(hub.code(Role::Operator), Some(operator.clone()));
    assert_eq!(hub.code(Role::Preacher), Some(second.clone()));
    assert_eq!(hub.pair(&first.code, "a", Via::Lan).status, 401);
    assert_eq!(hub.pair(&operator.code, "a", Via::Lan).status, 200);
    assert_eq!(hub.pair(&second.code, "a", Via::Lan).status, 200);
}

#[test]
fn a_key_says_which_role_it_opens_and_a_hash_does_too() {
    let (hub, _, _) = hub();
    let (preacher, operator) = (hub.key_for(Role::Preacher), hub.key());
    assert_eq!(hub.key_role(preacher.as_bytes()).map(|(r, _)| r), Some(Role::Preacher));
    assert_eq!(hub.key_role(operator.as_bytes()).map(|(r, _)| r), Some(Role::Operator));
    assert!(hub.key_role(b"nope").is_none());
    assert!(hub.key_role(b"").is_none());
    assert_eq!(hub.key_role_of_hash(&sha256_hex(&preacher)), Some(Role::Preacher));
    assert_eq!(hub.key_role_of_hash(&sha256_hex(&operator)), Some(Role::Operator));
    assert_eq!(hub.key_role_of_hash(&preacher), None);
    let hashes = hub.key_hashes();
    assert_eq!((hashes.preacher, hashes.operator), (sha256_hex(&preacher), sha256_hex(&operator)));
}

#[test]
fn too_many_wrong_codes_from_one_address_say_when_to_retry() {
    let (hub, _, _) = hub();
    hub.new_code(Role::Operator).unwrap();
    for _ in 0..5 {
        assert_eq!(hub.pair("not-it", "9.9.9.9", Via::Lan).status, 401);
    }
    let limited = hub.pair("not-it", "9.9.9.9", Via::Lan);
    assert_eq!(limited.status, 429);
    assert_eq!(limited.body["error"], "too_many");
    assert!(limited.body["retry_after"].as_u64().unwrap() >= 60);
}

#[test]
fn twenty_wrong_codes_retire_it_and_the_frontend_hears() {
    let (hub, _, notices) = hub();
    let info = hub.new_code(Role::Operator).unwrap();
    let code = info.code.clone();
    for i in 0..20 {
        hub.pair("not-it", &format!("10.0.0.{i}"), Via::Lan);
    }
    assert_eq!(
        *notices.lock().unwrap(),
        [Notice::Code(Role::Operator, Some(info)), Notice::CodeRetired(Role::Operator)]
    );
    assert!(hub.code(Role::Operator).is_none());
    assert_eq!(hub.pair(&code, "10.5.5.5", Via::Lan).status, 401);
}

#[test]
fn a_retired_code_stays_retired_and_pairs_nobody_with_the_new_key() {
    let (hub, _, _) = hub();
    let code = hub.new_code(Role::Operator).unwrap().code;
    let old = hub.key();
    let new = hub.disconnect_all();
    assert_ne!(old, new);
    let late = hub.pair(&code, "2.2.2.2", Via::Lan);
    assert_eq!(late.status, 401);
    assert!(late.body.get("key").is_none());
    // A code made after the disconnect pairs with the key as it is then.
    let fresh = hub.new_code(Role::Operator).unwrap().code;
    assert_eq!(hub.pair(&fresh, "2.2.2.2", Via::Lan).body, json!({ "key": new, "role": "operator" }));
}

#[test]
fn pairing_and_disconnecting_all_never_hand_out_the_new_key_with_the_old_code() {
    for _ in 0..200 {
        let (hub, _, _) = hub();
        let code = hub.new_code(Role::Preacher).unwrap().code;
        let old = hub.key_for(Role::Preacher);
        let pairing = {
            let hub = hub.clone();
            std::thread::spawn(move || hub.pair(&code, "3.3.3.3", Via::Relay))
        };
        hub.disconnect_all();
        let new = hub.key_for(Role::Preacher);
        let reply = pairing.join().unwrap();
        match reply.status {
            200 => assert_eq!(reply.body, json!({ "key": old, "role": "preacher" })),
            _ => assert_ne!(reply.body["key"], json!(new)),
        }
    }
}

#[test]
fn a_new_code_replaces_the_old_one() {
    let (hub, _, _) = hub();
    let first = hub.new_code(Role::Operator).unwrap();
    let second = hub.new_code(Role::Operator).unwrap();
    assert_ne!(first.code, second.code);
    assert_eq!(hub.pair(&first.code, "a", Via::Lan).status, 401);
    assert_eq!(hub.pair(&second.code, "a", Via::Lan).status, 200);
}

#[test]
fn open_streams_count_by_role_and_report_changes() {
    let (hub, _, notices) = hub();
    let a = hub.open_stream(Role::Preacher);
    let b = hub.open_stream(Role::Operator);
    let c = hub.open_stream(Role::Operator);
    assert_eq!(hub.clients(), ClientCounts { preacher: 1, operator: 2 });
    hub.set_relay_clients(ClientCounts { preacher: 2, operator: 0 });
    assert_eq!(hub.clients(), ClientCounts { preacher: 3, operator: 2 });
    drop(a);
    drop(b);
    assert_eq!(hub.clients(), ClientCounts { preacher: 2, operator: 1 });
    // Setting the same relay count again says nothing.
    let before = notices.lock().unwrap().len();
    hub.set_relay_clients(ClientCounts { preacher: 2, operator: 0 });
    assert_eq!(notices.lock().unwrap().len(), before);
    drop(c);
    assert_eq!(notices.lock().unwrap().last(), Some(&Notice::Clients(ClientCounts { preacher: 2, operator: 0 })));
}

#[test]
fn disconnect_all_changes_both_keys_retires_both_codes_and_zeroes_the_count() {
    let (hub, _, notices) = hub();
    let old = hub.key();
    let old_preacher = hub.key_for(Role::Preacher);
    hub.new_code(Role::Operator).unwrap();
    hub.new_code(Role::Preacher).unwrap();
    let guard = hub.open_stream(Role::Operator);
    let mut key_rx = hub.watch_key();
    notices.lock().unwrap().clear();

    let new = hub.disconnect_all();
    assert_ne!(new, old);
    assert_eq!(hub.key(), new);
    assert_eq!(new.len(), 64);
    assert_ne!(hub.key_for(Role::Preacher), old_preacher);
    assert_ne!(hub.key_for(Role::Preacher), new);
    assert!(key_rx.has_changed().unwrap());
    key_rx.borrow_and_update();
    assert!(hub.code(Role::Operator).is_none() && hub.code(Role::Preacher).is_none());
    assert_eq!(hub.clients(), ClientCounts::default());
    assert_eq!(
        *notices.lock().unwrap(),
        [
            Notice::Code(Role::Preacher, None),
            Notice::Code(Role::Operator, None),
            Notice::Clients(ClientCounts::default())
        ]
    );

    // The ended stream's guard drops late and must not undercount a new phone.
    let fresh = hub.open_stream(Role::Operator);
    drop(guard);
    assert_eq!(hub.clients(), ClientCounts { preacher: 0, operator: 1 });
    drop(fresh);
    assert_eq!(hub.clients(), ClientCounts::default());
}

#[test]
fn shutting_down_clears_both_codes_and_the_count_once() {
    let (hub, _, notices) = hub();
    hub.new_code(Role::Operator).unwrap();
    hub.new_code(Role::Preacher).unwrap();
    let _guard = hub.open_stream(Role::Preacher);
    notices.lock().unwrap().clear();
    hub.shut_down();
    hub.shut_down();
    assert!(hub.is_stopped());
    assert_eq!(
        *notices.lock().unwrap(),
        [
            Notice::Code(Role::Preacher, None),
            Notice::Code(Role::Operator, None),
            Notice::Clients(ClientCounts::default())
        ]
    );
}

#[test]
fn a_code_past_its_time_is_not_offered_any_more() {
    let (hub, _, _) = hub();
    for (expires_at, offered) in [(u64::MAX, true), (5, false)] {
        let info = CodeInfo { code: "000123".into(), expires_at };
        hub.code.send_modify(|codes| *codes.get_mut(Role::Operator) = Some(info));
        assert_eq!(hub.code(Role::Operator).is_some(), offered, "{expires_at}");
    }
}

#[test]
fn notices_become_the_contracts_events() {
    let counts = Notice::Clients(ClientCounts { preacher: 1, operator: 2 });
    assert_eq!(counts.event(), ("remote:clients", json!({ "preacher": 1, "operator": 2 })));
    let code = Notice::Code(Role::Preacher, Some(CodeInfo { code: "000123".into(), expires_at: 5 }));
    assert_eq!(
        code.event(),
        ("remote:code", json!({ "role": "preacher", "code": { "code": "000123", "expiresAt": 5 } }))
    );
    assert_eq!(
        Notice::Code(Role::Operator, None).event(),
        ("remote:code", json!({ "role": "operator", "code": null }))
    );
    assert_eq!(
        Notice::Relay { run: 2, state: RelayState::Failed { error: "x".into() } }.event(),
        ("remote:relay", json!({ "state": "failed", "error": "x", "run": 2 }))
    );
    assert_eq!(Notice::Relay { run: 1, state: RelayState::Off }.event().1, json!({ "state": "off", "run": 1 }));
    assert_eq!(
        Notice::Relay { run: 1, state: RelayState::Connecting }.event().1,
        json!({ "state": "connecting", "run": 1 })
    );
    assert_eq!(
        Notice::Relay { run: 3, state: RelayState::Connected { url: "u".into() } }.event().1,
        json!({ "state": "connected", "url": "u", "run": 3 })
    );
    assert_eq!(
        Notice::CodeRetired(Role::Preacher).event(),
        ("remote:code_retired", json!({ "role": "preacher" }))
    );
    assert_eq!(
        Notice::Paired(Via::Lan, Role::Operator).event(),
        ("remote:paired", json!({ "source": "lan", "role": "operator" }))
    );
    assert_eq!(
        Notice::Paired(Via::Relay, Role::Preacher).event(),
        ("remote:paired", json!({ "source": "relay", "role": "preacher" }))
    );
}

#[test]
fn a_relay_run_older_than_the_newest_is_ignored() {
    let (hub, _, notices) = hub();
    hub.set_relay_state(2, RelayState::Connecting);
    hub.set_relay_state(1, RelayState::Off);
    assert_eq!(hub.relay_state(), RelayState::Connecting);
    hub.set_relay_state(2, RelayState::Connecting);
    hub.set_relay_state(3, RelayState::Connecting);
    let runs: Vec<u64> = notices
        .lock()
        .unwrap()
        .iter()
        .filter_map(|n| match n {
            Notice::Relay { run, .. } => Some(*run),
            _ => None,
        })
        .collect();
    assert_eq!(runs, [2, 3]);
}

#[test]
fn keys_are_new_long_and_hashed_as_the_relay_expects() {
    let (a, b) = (new_key(), new_key());
    assert_ne!(a, b);
    assert_eq!(a.len(), 64);
    assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    assert_eq!(
        sha256_hex("abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}

/// How long a test waits before it calls something stuck, so a fault fails instead of hanging.
const STUCK: std::time::Duration = std::time::Duration::from_secs(30);

/// Holds each lookup until the test lets it go.
struct Parked {
    started: tokio::sync::mpsc::UnboundedSender<()>,
    release: Mutex<std::sync::mpsc::Receiver<()>>,
}

impl crate::search::SearchProvider for Parked {
    fn search(
        &self,
        _: SearchKind,
        _: &str,
    ) -> Result<crate::search::Found, crate::search::SearchError> {
        self.started.send(()).unwrap();
        self.release.lock().unwrap().recv_timeout(STUCK).unwrap();
        Ok(crate::search::Found::default())
    }
}

#[tokio::test]
async fn only_a_few_lookups_run_at_once_and_the_rest_are_told_to_wait() {
    let (started, mut running) = tokio::sync::mpsc::unbounded_channel();
    let (release, wait) = std::sync::mpsc::channel();
    let provider = Arc::new(Parked { started, release: Mutex::new(wait) });
    let sink = Arc::new(Log::default());
    let hub = Hub::new(
        "k".repeat(64),
        sink,
        new_shared_status(),
        Arc::new(|_| {}),
        Some(Searcher(provider)),
    );
    let mut held = Vec::new();
    for n in 0..SEARCHES_AT_ONCE {
        let hub = hub.clone();
        held.push(tokio::spawn(async move { hub.search(Some(Role::Operator), "songs", &format!("q{n}")).await }));
        tokio::time::timeout(STUCK, running.recv()).await.expect("a lookup never started").unwrap();
    }
    let refused = hub.search(Some(Role::Operator), "songs", "one more").await;
    assert_eq!((refused.status, refused.body), (429, json!({ "error": "busy" })));
    // Typing a blank query, or the wrong kind, never takes a place.
    assert_eq!(hub.search(Some(Role::Operator), "songs", "  ").await.status, 200);
    assert_eq!(hub.search(Some(Role::Operator), "hymns", "x").await.status, 400);

    for _ in 0..SEARCHES_AT_ONCE {
        release.send(()).unwrap();
    }
    for h in held {
        assert_eq!(h.await.unwrap().status, 200);
    }
    // A place is free again.
    release.send(()).unwrap();
    assert_eq!(hub.search(Some(Role::Operator), "songs", "again").await.status, 200);
}

#[test]
fn an_empty_key_lets_nobody_in() {
    assert!(!same_secret(b"", b""));
    assert!(!same_secret(b"abc", b""));
    assert!(!same_secret(b"abd", b"abc"));
    assert!(!same_secret(b"ab", b"abc"));
    assert!(same_secret(b"abc", b"abc"));
}
