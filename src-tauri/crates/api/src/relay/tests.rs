use super::*;
use crate::command::{CommandSink, Source};
use crate::hub::{sha256_hex, Notice, Notify, PictureUpdate};
use crate::search::{Found, Hit, HitKind, SearchError, SearchKind, SearchProvider, Searcher};
use crate::status::new_shared_status;
use std::sync::Mutex;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::WebSocketStream;

#[test]
fn the_relay_base_comes_from_the_environment_or_the_built_in_address() {
    assert!(relay_base().starts_with("http"), "{}", relay_base());
    assert_eq!(base_from(None), "https://remote-hark.jtechinnovations.tech");
    assert_eq!(
        base_from(Some("  ")),
        "https://remote-hark.jtechinnovations.tech"
    );
    assert_eq!(
        base_from(Some("http://127.0.0.1:8787/")),
        "http://127.0.0.1:8787"
    );
}

#[test]
fn the_host_address_is_a_websocket_with_the_host_id() {
    assert_eq!(
        host_url("https://remote-hark.jtechinnovations.tech", "abc").unwrap(),
        "wss://remote-hark.jtechinnovations.tech/host?host=abc"
    );
    assert_eq!(
        host_url("http://127.0.0.1:8787", "abc").unwrap(),
        "ws://127.0.0.1:8787/host?host=abc"
    );
    assert!(host_url("ftp://x", "abc").is_err());
    assert_eq!(
        relay_link("https://r.app", "H", "K", Role::Preacher),
        "https://r.app/#host=H&key=K&role=preacher"
    );
}

#[test]
fn the_wait_between_tries_grows_and_stops_at_thirty_seconds() {
    let waits: Vec<u64> = (0..8).map(|n| backoff(n).as_secs()).collect();
    assert_eq!(waits, [1, 2, 5, 10, 30, 30, 30, 30]);
}

#[test]
fn messages_to_the_relay_have_the_contracts_shape() {
    let hello = encode(&Out::Hello {
        host: "H",
        token: "T",
        key_hash: "KH",
        preacher_key_hash: "PH",
    })
    .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&hello).unwrap(),
        json!({ "type": "hello", "host": "H", "token": "T", "key_hash": "KH", "preacher_key_hash": "PH" })
    );
    assert_eq!(
        serde_json::from_str::<Value>(
            &encode(&Out::NewCode {
                id: 7,
                role: Role::Preacher
            })
            .unwrap()
        )
        .unwrap(),
        json!({ "type": "new_code", "id": 7, "role": "preacher" })
    );
    assert_eq!(
        serde_json::from_str::<Value>(&encode(&Out::Bye).unwrap()).unwrap(),
        json!({ "type": "bye" })
    );
    assert_eq!(
        serde_json::from_str::<Value>(&encode(&Out::Ping).unwrap()).unwrap(),
        json!({ "type": "ping" })
    );
    assert_eq!(
        serde_json::from_str::<Value>(
            &encode(&Out::Code {
                role: Role::Operator,
                code: None
            })
            .unwrap()
        )
        .unwrap(),
        json!({ "type": "code", "role": "operator", "code": null })
    );
    assert_eq!(
        serde_json::from_str::<Value>(
            &encode(&Out::Key {
                key_hash: "x",
                preacher_key_hash: "y"
            })
            .unwrap()
        )
        .unwrap(),
        json!({ "type": "key", "key_hash": "x", "preacher_key_hash": "y" })
    );
    let body = json!({ "key": "K" });
    assert_eq!(
        serde_json::from_str::<Value>(
            &encode(&Out::Reply {
                id: 4,
                status: 200,
                body: &body
            })
            .unwrap()
        )
        .unwrap(),
        json!({ "type": "reply", "id": 4, "status": 200, "body": { "key": "K" } })
    );
}

#[test]
fn a_status_message_carries_both_roles_already_filtered() {
    let mut snapshot = StatusSnapshot {
        on_air: true,
        ..StatusSnapshot::default()
    };
    snapshot.preview = Some(crate::status::Item {
        title: "Psalm 23".into(),
        ..Default::default()
    });
    let wire: Value = serde_json::from_str(&status_message(&snapshot).unwrap()).unwrap();
    assert_eq!(wire["type"], "status");
    assert_eq!(wire["preacher"]["role"], "preacher");
    assert_eq!(wire["preacher"]["preview"], Value::Null);
    assert_eq!(wire["operator"]["role"], "operator");
    assert_eq!(wire["operator"]["preview"]["title"], "Psalm 23");
}

#[test]
fn messages_from_the_relay_parse() {
    assert_eq!(parse_in(r#"{"type":"ready"}"#), Some(In::Ready));
    assert_eq!(
        parse_in(r#"{"type":"code","id":2,"code":"000123","ttl_ms":300000}"#),
        Some(In::Code {
            id: Some(2),
            role: None,
            code: Some("000123".into()),
            ttl_ms: Some(300_000)
        })
    );
    assert_eq!(
        parse_in(r#"{"type":"code","id":2,"role":"preacher","code":"000124","ttl_ms":5}"#),
        Some(In::Code {
            id: Some(2),
            role: Some(Role::Preacher),
            code: Some("000124".into()),
            ttl_ms: Some(5)
        })
    );
    assert_eq!(
        parse_in(r#"{"type":"code","id":2,"code":null}"#),
        Some(In::Code {
            id: Some(2),
            role: None,
            code: None,
            ttl_ms: None
        })
    );
    // The old message is gone, so a relay that still sends it is ignored.
    assert_eq!(parse_in(r#"{"type":"code_taken"}"#), Some(In::Unknown));
    assert_eq!(
        parse_in(r#"{"type":"pair","id":3,"code":"000123","client":"1.2.3.4"}"#),
        Some(In::Pair {
            id: 3,
            code: "000123".into(),
            client: "1.2.3.4".into()
        })
    );
    assert_eq!(
        parse_in(r#"{"type":"control","id":5,"role":"preacher","body":{"command":"next"}}"#),
        Some(In::Control {
            id: 5,
            role: Some(Role::Preacher),
            body: json!({ "command": "next" }),
            key_hash: None
        })
    );
    assert_eq!(
        parse_in(
            r#"{"type":"control","id":6,"role":null,"body":{"command":"hide"},"key_hash":"ab"}"#
        ),
        Some(In::Control {
            id: 6,
            role: None,
            body: json!({ "command": "hide" }),
            key_hash: Some("ab".into())
        })
    );
    assert_eq!(
        parse_in(r#"{"type":"clients","preacher":1,"operator":2}"#),
        Some(In::Clients {
            preacher: 1,
            operator: 2
        })
    );
    assert_eq!(
        parse_in(
            r#"{"type":"search","id":8,"role":"operator","kind":"songs","q":"100","key_hash":"ab"}"#
        ),
        Some(In::Search {
            id: 8,
            role: Some(Role::Operator),
            kind: "songs".into(),
            q: "100".into(),
            key_hash: Some("ab".into())
        })
    );
    // A search with nothing but an id still parses, and is then refused as a bad kind.
    assert_eq!(
        parse_in(r#"{"type":"search","id":9,"role":null}"#),
        Some(In::Search {
            id: 9,
            role: None,
            kind: String::new(),
            q: String::new(),
            key_hash: None
        })
    );
    assert_eq!(parse_in(r#"{"type":"from_the_future"}"#), Some(In::Unknown));
    assert_eq!(parse_in("not json"), None);
    assert_eq!(parse_in(r#"{"type":"pair","id":"x"}"#), None);
}

// --- With a relay on this computer ---

#[derive(Default)]
struct Count(Mutex<Vec<(String, Source)>>);

impl CommandSink for Count {
    fn emit(&self, event: &str, _: &str, source: Source) -> Result<(), CommandError> {
        self.0.lock().unwrap().push((event.to_string(), source));
        Ok(())
    }
}

type Notices = Arc<Mutex<Vec<Notice>>>;

fn hub() -> (Arc<Hub>, Arc<Count>, Notices) {
    let sink = Arc::new(Count::default());
    let notices: Notices = Arc::default();
    let seen = notices.clone();
    let notify: Notify = Arc::new(move |n| seen.lock().unwrap().push(n));
    (
        Hub::new(
            "k".repeat(64),
            sink.clone(),
            new_shared_status(),
            notify,
            None,
        ),
        sink,
        notices,
    )
}

async fn relay_listener() -> (TcpListener, String) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    (listener, base)
}

type Ws = WebSocketStream<tokio::net::TcpStream>;

async fn accept(listener: &TcpListener) -> Ws {
    let (tcp, _) = listener.accept().await.unwrap();
    tokio_tungstenite::accept_async(tcp).await.unwrap()
}

async fn next_json(ws: &mut Ws) -> Value {
    loop {
        let message = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("a message in time")
            .expect("open")
            .expect("no error");
        if let Message::Text(text) = message {
            return serde_json::from_str(text.as_str()).unwrap();
        }
    }
}

/// The next message of any kind, binary included.
async fn next_any(ws: &mut Ws) -> Message {
    loop {
        let message = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("a message in time")
            .expect("open")
            .expect("no error");
        if matches!(message, Message::Text(_) | Message::Binary(_)) {
            return message;
        }
    }
}

/// The seq and JPEG in a picture message.
fn picture_in(message: &Message) -> (u64, Vec<u8>) {
    let Message::Binary(bytes) = message else {
        panic!("not a picture: {message:?}")
    };
    (
        u64::from_be_bytes(bytes[..8].try_into().unwrap()),
        bytes[16..].to_vec(),
    )
}

/// The next message that passes `want`, skipping the rest.
async fn next_until(ws: &mut Ws, want: impl Fn(&Value) -> bool) -> Value {
    loop {
        let message = next_json(ws).await;
        if want(&message) {
            return message;
        }
    }
}

async fn say(ws: &mut Ws, value: Value) {
    ws.send(Message::Text(value.to_string().into()))
        .await
        .unwrap();
}

/// Wait for Hark to close the link, after which it reads nothing more from it.
async fn ended(ws: &mut Ws) {
    let rest = async { while ws.next().await.is_some_and(|m| m.is_ok()) {} };
    tokio::time::timeout(Duration::from_secs(5), rest).await.expect("the link closes");
}

async fn until(what: &str, mut ok: impl FnMut() -> bool) {
    for _ in 0..200 {
        if ok() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("timed out waiting for {what}");
}

/// Connect, say hello, get ready. Returns the server side of the link.
async fn connected(listener: &TcpListener, hub: &Hub) -> Ws {
    let mut ws = accept(listener).await;
    let hello = next_json(&mut ws).await;
    assert_eq!(hello["type"], "hello");
    assert_eq!(hello["host"], hub.host());
    assert_eq!(hello["token"], hub.token());
    assert_eq!(hello["key_hash"], sha256_hex(&hub.key()));
    assert_eq!(
        hello["preacher_key_hash"],
        sha256_hex(&hub.key_for(Role::Preacher))
    );
    assert_ne!(hello["key_hash"], hello["preacher_key_hash"]);
    say(&mut ws, json!({ "type": "ready" })).await;
    ws
}

/// A running link past its hello, its first status and the code it asks the relay for.
async fn linked(hub: &Arc<Hub>) -> (RelayHandle, Ws, String) {
    hub.new_code(Role::Operator).unwrap();
    let (listener, base) = relay_listener().await;
    let link = start_relay(Arc::clone(hub), &base).unwrap();
    assert!(link.is_active());

    let mut ws = connected(&listener, hub).await;
    let status = next_json(&mut ws).await;
    assert_eq!(status["type"], "status");
    assert_eq!(status["preacher"]["role"], "preacher");
    // Hark has a local code, so it asks the relay for one and takes the answer.
    let ask = next_json(&mut ws).await;
    assert_eq!(ask["type"], "new_code");
    assert_eq!(ask["role"], "operator");
    say(
        &mut ws,
        json!({ "type": "code", "id": ask["id"], "code": "424242", "ttl_ms": 300_000 }),
    )
    .await;
    until("the relay's code", || {
        hub.code(Role::Operator).is_some_and(|c| c.code == "424242")
    })
    .await;
    (link, ws, base)
}

#[tokio::test]
async fn the_link_says_hello_and_sends_status_and_codes() {
    let (hub, _, notices) = hub();
    let (mut link, mut ws, base) = linked(&hub).await;
    assert!(notices
        .lock()
        .unwrap()
        .iter()
        .any(|n| matches!(n, Notice::Code(Role::Operator, Some(c)) if c.code == "424242")));
    until("connected", || {
        matches!(hub.relay_state(), RelayState::Connected { .. })
    })
    .await;
    let RelayState::Connected { url } = hub.relay_state() else {
        unreachable!()
    };
    assert_eq!(
        url,
        format!(
            "{base}/#host={}&key={}&role=operator",
            hub.host(),
            hub.key()
        )
    );

    // A status change goes out for both roles.
    hub.status.send_modify(|s| s.blanked = true);
    let changed = next_json(&mut ws).await;
    assert_eq!(changed["operator"]["blanked"], true);

    // Phones on the relay count with the LAN's.
    say(
        &mut ws,
        json!({ "type": "clients", "preacher": 1, "operator": 2 }),
    )
    .await;
    until("the relay's phones", || {
        hub.clients()
            == ClientCounts {
                preacher: 1,
                operator: 2,
            }
    })
    .await;

    link.stop().await;
    assert!(!link.is_active());
    assert_eq!(hub.relay_state(), RelayState::Off);
    assert_eq!(hub.clients(), ClientCounts::default());
}

#[tokio::test]
async fn the_link_answers_pairing() {
    let (hub, _, notices) = hub();
    let (_link, mut ws, _) = linked(&hub).await;
    let code = hub.code(Role::Operator).unwrap();

    say(
        &mut ws,
        json!({ "type": "pair", "id": 1, "code": "x", "client": "5.5.5.5" }),
    )
    .await;
    let reply = next_json(&mut ws).await;
    assert_eq!(
        (
            reply["type"].clone(),
            reply["id"].clone(),
            reply["status"].clone()
        ),
        (json!("reply"), json!(1), json!(401))
    );
    assert_eq!(reply["body"], json!({ "error": "wrong_code" }));
    say(
        &mut ws,
        json!({ "type": "pair", "id": 2, "code": code.code, "client": "5.5.5.5" }),
    )
    .await;
    let reply = next_json(&mut ws).await;
    assert_eq!(reply["status"], 200);
    assert_eq!(reply["body"]["key"], hub.key());
    assert_eq!(reply["body"]["role"], "operator");
    assert!(notices
        .lock()
        .unwrap()
        .contains(&Notice::Paired(Via::Relay, Role::Operator)));
}

#[tokio::test]
async fn the_link_answers_control_as_the_lan_does() {
    let (hub, sink, _) = hub();
    let (_link, mut ws, _) = linked(&hub).await;

    // The preacher's policy applies here as on the LAN.
    say(&mut ws, json!({ "type": "control", "id": 3, "role": "preacher", "body": { "command": "blank" } , "key_hash": sha256_hex(&hub.key()) })).await;
    let reply = next_json(&mut ws).await;
    assert_eq!(reply["status"], 403);
    assert_eq!(
        reply["body"],
        json!({ "success": false, "error": "not_allowed" })
    );
    say(&mut ws, json!({ "type": "control", "id": 4, "role": "preacher", "body": { "command": "next" } , "key_hash": sha256_hex(&hub.key()) })).await;
    assert_eq!(next_json(&mut ws).await["status"], 200);
    say(&mut ws, json!({ "type": "control", "id": 5, "role": null, "body": { "command": "opacity" } , "key_hash": sha256_hex(&hub.key()) })).await;
    assert_eq!(next_json(&mut ws).await["status"], 422);
    assert_eq!(
        *sink.0.lock().unwrap(),
        [("remote:next".to_string(), Source::Preacher)]
    );

    // A command signed with a key Disconnect all has since replaced is refused,
    // and so is one with no key at all.
    let old = sha256_hex(&hub.key());
    hub.disconnect_all();
    say(&mut ws, json!({ "type": "control", "id": 6, "role": "preacher", "body": { "command": "next" }, "key_hash": old })).await;
    let reply = next_until(&mut ws, |m| m["type"] == "reply").await;
    assert_eq!(
        (reply["status"].clone(), reply["body"].clone()),
        (json!(401), json!({ "error": "wrong_key" }))
    );
    say(
        &mut ws,
        json!({ "type": "control", "id": 7, "role": "preacher", "body": { "command": "next" } }),
    )
    .await;
    assert_eq!(
        next_until(&mut ws, |m| m["type"] == "reply").await["status"],
        401
    );
    assert_eq!(sink.0.lock().unwrap().len(), 1, "an old key's command ran");
}

/// Answer the `new_code` for `role` that a connected link sends after ready, if it has a code.
async fn give_code(ws: &mut Ws, role: Role, code: &str) {
    let ask = next_json(ws).await;
    assert_eq!(ask["type"], "new_code");
    assert_eq!(ask["role"], role.as_str());
    say(ws, json!({ "type": "code", "id": ask["id"], "role": role.as_str(), "code": code, "ttl_ms": 300_000 })).await;
}

#[tokio::test]
async fn a_code_asked_for_comes_from_the_relay_and_never_from_hark() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let ask = link.code_ask();
    let mut ws = connected(&listener, &hub).await;
    assert_eq!(next_json(&mut ws).await["type"], "status");
    until("connected", || {
        matches!(hub.relay_state(), RelayState::Connected { .. })
    })
    .await;

    let asked = tokio::spawn(async move { ask.ask(Role::Operator).await });
    give_code(&mut ws, Role::Operator, "000987").await;
    let info = asked.await.unwrap().unwrap();
    assert_eq!(info.code, "000987");
    assert_eq!(hub.code(Role::Operator).unwrap().code, "000987");
    // Installing it doesn't make Hark ask again.
    assert!(
        tokio::time::timeout(Duration::from_millis(300), next_json(&mut ws))
            .await
            .is_err()
    );

    // A code made on this computer is swapped for one from the relay.
    let local = hub.new_code(Role::Operator).unwrap();
    give_code(&mut ws, Role::Operator, "555555").await;
    until("swap", || {
        hub.code(Role::Operator).is_some_and(|c| c.code == "555555")
    })
    .await;
    assert_ne!(local.code, "555555");

    // Retiring it tells the relay to forget it.
    hub.retire_code(Role::Operator);
    assert_eq!(
        next_json(&mut ws).await,
        json!({ "type": "code", "role": "operator", "code": null })
    );
    link.stop().await;
}

/// Answers one search, but only once the test lets it, so a lookup can be
/// held in flight while the link does other things.
struct Held {
    release: Mutex<std::sync::mpsc::Receiver<()>>,
    asked: Mutex<Vec<(SearchKind, String)>>,
}

impl SearchProvider for Held {
    fn search(&self, kind: SearchKind, query: &str) -> Result<Found, SearchError> {
        self.asked.lock().unwrap().push((kind, query.to_string()));
        if query == "slow" {
            self.release.lock().unwrap().recv().unwrap();
        }
        Ok(Found {
            results: vec![Hit {
                id: "sda:100".into(),
                kind: HitKind::Hymn,
                title: query.to_string(),
                detail: "SDA Hymnal 100".into(),
                text: None,
            }],
            ..Found::default()
        })
    }
}

#[tokio::test]
async fn a_search_over_the_link_is_answered_for_an_operator_and_refused_for_a_preacher() {
    let (release, wait) = std::sync::mpsc::channel();
    let provider = Arc::new(Held {
        release: Mutex::new(wait),
        asked: Mutex::default(),
    });
    let sink = Arc::new(Count::default());
    let hub = Hub::new(
        "k".repeat(64),
        sink.clone(),
        new_shared_status(),
        Arc::new(|_| {}),
        Some(Searcher(provider.clone())),
    );
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = connected(&listener, &hub).await;
    assert_eq!(next_json(&mut ws).await["type"], "status");
    until("connected", || {
        matches!(hub.relay_state(), RelayState::Connected { .. })
    })
    .await;
    let key_hash = sha256_hex(&hub.key());

    // The relay passes the role it knows; a preacher is refused before any lookup.
    say(&mut ws, json!({ "type": "search", "id": 1, "role": "preacher", "kind": "songs", "q": "100", "key_hash": key_hash })).await;
    let reply = next_until(&mut ws, |m| m["type"] == "reply").await;
    assert_eq!(
        (reply["id"].clone(), reply["status"].clone()),
        (json!(1), json!(403))
    );
    assert_eq!(
        reply["body"],
        json!({ "success": false, "error": "not_allowed" })
    );
    // Nor does a preacher's key look anything up by calling itself an operator.
    let preacher = sha256_hex(&hub.key_for(Role::Preacher));
    say(&mut ws, json!({ "type": "search", "id": 7, "role": "operator", "kind": "songs", "q": "100", "key_hash": preacher })).await;
    assert_eq!(next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 7).await["status"], 403);
    assert!(provider.asked.lock().unwrap().is_empty());

    // A key Disconnect all has replaced, or none at all, is refused too.
    say(&mut ws, json!({ "type": "search", "id": 2, "role": "operator", "kind": "songs", "q": "100", "key_hash": "old" })).await;
    let reply = next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 2).await;
    assert_eq!(
        (reply["status"].clone(), reply["body"].clone()),
        (json!(401), json!({ "error": "wrong_key" }))
    );
    say(
        &mut ws,
        json!({ "type": "search", "id": 3, "role": "operator", "kind": "songs", "q": "100" }),
    )
    .await;
    assert_eq!(
        next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 3).await["status"],
        401
    );
    assert!(provider.asked.lock().unwrap().is_empty());

    // An operator gets results.
    say(&mut ws, json!({ "type": "search", "id": 4, "role": "operator", "kind": "songs", "q": "100", "key_hash": key_hash })).await;
    let reply = next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 4).await;
    assert_eq!(reply["status"], 200);
    assert_eq!(reply["body"]["results"][0]["id"], "sda:100");
    assert_eq!(reply["body"]["kind"], "songs");

    // A lookup that is still running doesn't hold up the link: a command
    // sent after it is answered first, then the lookup's reply arrives.
    say(&mut ws, json!({ "type": "search", "id": 5, "role": "operator", "kind": "songs", "q": "slow", "key_hash": key_hash })).await;
    say(&mut ws, json!({ "type": "control", "id": 6, "role": "operator", "body": { "command": "next" }, "key_hash": key_hash })).await;
    let first = next_until(&mut ws, |m| m["type"] == "reply").await;
    assert_eq!(
        (first["id"].clone(), first["status"].clone()),
        (json!(6), json!(200))
    );
    release.send(()).unwrap();
    let second = next_until(&mut ws, |m| m["type"] == "reply").await;
    assert_eq!(
        (second["id"].clone(), second["status"].clone()),
        (json!(5), json!(200))
    );

    link.stop().await;
}

#[test]
fn a_picture_goes_as_one_binary_message_and_a_missing_one_as_text() {
    let ok = PictureInfo {
        seq: 258,
        state: PictureState::Ok,
        rev: Some(3),
    };
    let frame = picture_message(ok, Some(&[0xFF, 0xD8, 1])).unwrap();
    assert_eq!(picture_in(&frame), (258, vec![0xFF, 0xD8, 1]));
    let Message::Binary(bytes) = &frame else {
        unreachable!()
    };
    assert_eq!(
        &bytes[..16],
        &[0, 0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 0, 0, 0, 3],
        "seq, then the screen it shows"
    );
    let closed = picture_message(
        PictureInfo {
            seq: 9,
            state: PictureState::Closed,
            rev: None,
        },
        None,
    )
    .unwrap();
    let Message::Text(text) = closed else {
        panic!("closed is text")
    };
    assert_eq!(
        serde_json::from_str::<Value>(text.as_str()).unwrap(),
        json!({ "type": "picture", "seq": 9, "state": "closed" })
    );
    assert!(picture_message(
        PictureInfo {
            seq: 1,
            state: PictureState::Ok,
            rev: Some(0)
        },
        None
    )
    .is_none());
}

#[tokio::test]
async fn pictures_go_to_the_relay_only_while_an_operator_phone_is_on_it() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = connected(&listener, &hub).await;
    assert_eq!(next_json(&mut ws).await["type"], "status");
    until("connected", || {
        matches!(hub.relay_state(), RelayState::Connected { .. })
    })
    .await;

    // Nobody on the relay: the picture stays in Hark. The status after it
    // is the next thing on the wire, so the picture was not sent.
    hub.set_picture(PictureUpdate::Frame(vec![1, 1, 1], 0));
    hub.status.send_modify(|s| s.blanked = true);
    assert_eq!(next_json(&mut ws).await["type"], "status");

    // A preacher alone does not get one either.
    say(
        &mut ws,
        json!({ "type": "clients", "preacher": 1, "operator": 0 }),
    )
    .await;
    until("the preacher", || hub.clients().preacher == 1).await;
    hub.status.send_modify(|s| s.blanked = false);
    assert_eq!(next_json(&mut ws).await["type"], "status");

    // An operator joins and gets the picture Hark already has.
    say(
        &mut ws,
        json!({ "type": "clients", "preacher": 1, "operator": 1 }),
    )
    .await;
    assert_eq!(picture_in(&next_any(&mut ws).await), (1, vec![1, 1, 1]));

    // A new picture goes out once, and a state with no picture as text.
    hub.set_picture(PictureUpdate::Frame(vec![2, 2], 0));
    assert_eq!(picture_in(&next_any(&mut ws).await), (2, vec![2, 2]));
    hub.set_picture(PictureUpdate::Closed);
    let Message::Text(text) = next_any(&mut ws).await else {
        panic!("closed is text")
    };
    assert_eq!(
        serde_json::from_str::<Value>(text.as_str()).unwrap(),
        json!({ "type": "picture", "seq": 3, "state": "closed" })
    );

    // The operator leaves. Later pictures stay home, and when one comes
    // back the next picture is sent again even if it was seen before.
    say(
        &mut ws,
        json!({ "type": "clients", "preacher": 1, "operator": 0 }),
    )
    .await;
    until("the operator to leave", || hub.clients().operator == 0).await;
    hub.set_picture(PictureUpdate::Frame(vec![4], 0));
    hub.status.send_modify(|s| s.blanked = true);
    assert_eq!(next_json(&mut ws).await["type"], "status");
    say(
        &mut ws,
        json!({ "type": "clients", "preacher": 1, "operator": 2 }),
    )
    .await;
    assert_eq!(picture_in(&next_any(&mut ws).await), (4, vec![4]));

    // One that leaves and comes back to the same picture gets it again.
    for operator in [0, 1] {
        say(&mut ws, json!({ "type": "clients", "preacher": 0, "operator": operator })).await;
        until("the count", || hub.clients().operator == operator).await;
    }
    assert_eq!(picture_in(&next_any(&mut ws).await), (4, vec![4]));

    // A second one joining does not send it twice.
    say(&mut ws, json!({ "type": "clients", "preacher": 0, "operator": 2 })).await;
    until("the second operator", || hub.clients().operator == 2).await;
    hub.status.send_modify(|s| s.blanked = false);
    let next = next_any(&mut ws).await;
    assert!(matches!(&next, Message::Text(text) if text.contains("\"status\"")), "{next:?}");
    link.stop().await;
}

#[tokio::test]
async fn a_relay_that_cannot_make_a_code_gives_a_plain_error() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let ask = link.code_ask();
    let mut ws = connected(&listener, &hub).await;
    next_json(&mut ws).await;
    until("connected", || {
        matches!(hub.relay_state(), RelayState::Connected { .. })
    })
    .await;
    let asked = tokio::spawn(async move { ask.ask(Role::Operator).await });
    let request = next_json(&mut ws).await;
    say(
        &mut ws,
        json!({ "type": "code", "id": request["id"], "code": null }),
    )
    .await;
    let error = asked.await.unwrap().unwrap_err().to_string();
    assert!(error.contains("didn't give a code"), "{error}");
    assert!(hub.code(Role::Operator).is_none());
    link.stop().await;
}

#[tokio::test]
async fn starting_the_relay_again_uses_a_new_host_id_and_token() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut first = start_relay(hub.clone(), &base).unwrap();
    let mut ws = accept(&listener).await;
    let one = next_json(&mut ws).await;
    first.stop().await;
    let mut second = start_relay(hub.clone(), &base).unwrap();
    let mut ws2 = accept(&listener).await;
    let two = next_json(&mut ws2).await;
    assert_ne!(one["host"], two["host"]);
    assert_ne!(one["token"], two["token"]);
    assert_eq!(two["host"], hub.host());
    second.stop().await;
}

#[tokio::test]
async fn disconnect_all_sends_both_new_keys_and_drops_both_codes() {
    let (hub, _, _) = hub();
    hub.new_code(Role::Operator).unwrap();
    hub.new_code(Role::Preacher).unwrap();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = connected(&listener, &hub).await;
    next_json(&mut ws).await;
    for _ in 0..2 {
        let ask = next_json(&mut ws).await;
        let code = if ask["role"] == "preacher" {
            "111222"
        } else {
            "333444"
        };
        say(&mut ws, json!({ "type": "code", "id": ask["id"], "role": ask["role"], "code": code, "ttl_ms": 300_000 })).await;
    }
    until("codes", || {
        hub.code(Role::Operator).is_some() && hub.code(Role::Preacher).is_some()
    })
    .await;

    let new = hub.disconnect_all();
    let mut seen = Vec::new();
    while seen.iter().filter(|m: &&Value| m["type"] == "code").count() < 2
        || !seen.iter().any(|m| m["type"] == "key")
    {
        seen.push(next_json(&mut ws).await);
    }
    let key = seen.iter().find(|m| m["type"] == "key").unwrap();
    assert_eq!(key["key_hash"], sha256_hex(&new));
    assert_eq!(
        key["preacher_key_hash"],
        sha256_hex(&hub.key_for(Role::Preacher))
    );
    assert_ne!(key["key_hash"], key["preacher_key_hash"]);
    let mut roles: Vec<_> = seen
        .iter()
        .filter(|m| m["type"] == "code")
        .map(|m| (m["role"].clone(), m["code"].clone()))
        .collect();
    roles.sort_by_key(|(role, _)| role.to_string());
    assert_eq!(
        roles,
        [
            (json!("operator"), Value::Null),
            (json!("preacher"), Value::Null)
        ]
    );
    link.stop().await;
}

#[tokio::test]
async fn each_role_gets_its_own_relay_code_and_pairs_with_its_own_key() {
    let (hub, _, notices) = hub();
    hub.new_code(Role::Preacher).unwrap();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = connected(&listener, &hub).await;
    assert_eq!(next_json(&mut ws).await["type"], "status");
    // Only the preacher has a code, so only that one is asked for.
    give_code(&mut ws, Role::Preacher, "246810").await;
    until("the preacher's relay code", || {
        hub.code(Role::Preacher).is_some_and(|c| c.code == "246810")
    })
    .await;
    assert!(hub.code(Role::Operator).is_none());

    say(
        &mut ws,
        json!({ "type": "pair", "id": 1, "code": "246810", "client": "6.6.6.6" }),
    )
    .await;
    let reply = next_until(&mut ws, |m| m["type"] == "reply").await;
    assert_eq!(reply["body"]["role"], "preacher");
    assert_eq!(reply["body"]["key"], hub.key_for(Role::Preacher));
    assert_ne!(reply["body"]["key"], hub.key());
    assert!(notices
        .lock()
        .unwrap()
        .contains(&Notice::Paired(Via::Relay, Role::Preacher)));

    // Asking for the operator's code leaves the preacher's alone.
    let ask = link.code_ask();
    let asked = tokio::spawn(async move { ask.ask(Role::Operator).await });
    give_code(&mut ws, Role::Operator, "135790").await;
    assert_eq!(asked.await.unwrap().unwrap().code, "135790");
    assert_eq!(hub.code(Role::Preacher).unwrap().code, "246810");
    say(
        &mut ws,
        json!({ "type": "pair", "id": 2, "code": "135790", "client": "6.6.6.7" }),
    )
    .await;
    let reply = next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 2).await;
    assert_eq!(
        (reply["body"]["role"].clone(), reply["body"]["key"].clone()),
        (json!("operator"), json!(hub.key()))
    );
    link.stop().await;
}

#[tokio::test]
async fn a_relay_that_does_not_name_the_role_cannot_make_a_preacher_code() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = connected(&listener, &hub).await;
    next_json(&mut ws).await;
    let ask = link.code_ask();
    let asked = tokio::spawn(async move { ask.ask(Role::Preacher).await });
    let request = next_json(&mut ws).await;
    assert_eq!(request["role"], "preacher");
    // An older relay has one code per host and says nothing of roles.
    say(
        &mut ws,
        json!({ "type": "code", "id": request["id"], "code": "777777", "ttl_ms": 300_000 }),
    )
    .await;
    assert!(asked.await.unwrap().is_err());
    assert!(hub.code(Role::Preacher).is_none() && hub.code(Role::Operator).is_none());
    link.stop().await;
}

#[tokio::test]
async fn a_command_takes_its_role_from_the_key_not_from_what_the_relay_says() {
    let (hub, sink, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = connected(&listener, &hub).await;
    next_json(&mut ws).await;
    let preacher = sha256_hex(&hub.key_for(Role::Preacher));
    let operator = sha256_hex(&hub.key());

    // The preacher key is a preacher whatever role comes with it.
    for (id, role) in [(1, json!("operator")), (2, json!(null))] {
        say(&mut ws, json!({ "type": "control", "id": id, "role": role, "body": { "command": "blank" }, "key_hash": preacher })).await;
        let reply = next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == id).await;
        assert_eq!(
            (reply["status"].clone(), reply["body"]["error"].clone()),
            (json!(403), json!("not_allowed"))
        );
    }
    say(&mut ws, json!({ "type": "control", "id": 3, "role": "operator", "body": { "command": "next" }, "key_hash": preacher })).await;
    assert_eq!(
        next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 3).await["status"],
        200
    );
    assert_eq!(
        *sink.0.lock().unwrap(),
        [("remote:next".to_string(), Source::Preacher)]
    );

    // The operator key keeps the role it was sent with, and none is a script.
    say(&mut ws, json!({ "type": "control", "id": 4, "role": "operator", "body": { "command": "blank" }, "key_hash": operator })).await;
    assert_eq!(
        next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 4).await["status"],
        200
    );
    say(&mut ws, json!({ "type": "control", "id": 5, "role": null, "body": { "command": "next" }, "key_hash": operator })).await;
    assert_eq!(
        next_until(&mut ws, |m| m["type"] == "reply" && m["id"] == 5).await["status"],
        200
    );
    let sources: Vec<_> = sink.0.lock().unwrap().iter().map(|(_, s)| *s).collect();
    assert_eq!(sources, [Source::Preacher, Source::Operator, Source::Api]);
    link.stop().await;
}

#[tokio::test]
async fn a_lost_link_is_retried_and_reported() {
    let (hub, _, notices) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let ws = connected(&listener, &hub).await;
    until("connected", || {
        matches!(hub.relay_state(), RelayState::Connected { .. })
    })
    .await;
    let host = hub.host();
    drop(ws);
    until("failed", || {
        matches!(hub.relay_state(), RelayState::Failed { .. })
    })
    .await;
    // It comes back by itself, after the first wait of about a second.
    let mut ws = tokio::time::timeout(Duration::from_secs(5), connected(&listener, &hub))
        .await
        .expect("a retry");
    // Under the same id, so the phones' links still work.
    assert_eq!(hub.host(), host);
    assert_eq!(next_json(&mut ws).await["type"], "status");
    until("connected again", || {
        matches!(hub.relay_state(), RelayState::Connected { .. })
    })
    .await;
    let states: Vec<String> = notices
        .lock()
        .unwrap()
        .iter()
        .filter_map(|n| match n {
            Notice::Relay { .. } => Some(n.event().1["state"].as_str().unwrap().to_string()),
            _ => None,
        })
        .collect();
    assert_eq!(
        states[..4],
        ["connecting", "connected", "failed", "connected"]
    );
    link.stop().await;
}

/// However many drops a service has had, the first try after each comes soon.
#[tokio::test]
async fn a_link_that_worked_starts_the_waits_again() {
    let first_only = Timing {
        retry_after: |tries| Duration::from_secs(if tries == 0 { 0 } else { 3600 }),
        ..TIMING
    };
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_with(hub.clone(), &base, first_only).unwrap();
    for _ in 0..3 {
        let mut ws = tokio::time::timeout(Duration::from_secs(5), connected(&listener, &hub))
            .await
            .expect("a retry");
        // The link is up once it sends its status. Then it drops.
        assert_eq!(next_json(&mut ws).await["type"], "status");
    }
    link.stop().await;
}

/// Disconnect all, pressed after the hello has left with the old keys.
#[tokio::test]
async fn keys_changed_while_the_link_comes_up_are_sent() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = accept(&listener).await;
    let hello = next_json(&mut ws).await;
    let new = sha256_hex(&hub.disconnect_all());
    assert_ne!(hello["key_hash"], new);
    say(&mut ws, json!({ "type": "ready" })).await;

    let key = next_until(&mut ws, |m| m["type"] == "key").await;
    assert_eq!(key["key_hash"], new);
    assert_eq!(key["preacher_key_hash"], sha256_hex(&hub.key_for(Role::Preacher)));
    link.stop().await;
}

const AT_ONCE: Timing = Timing {
    retry_after: |_| Duration::from_millis(1),
    ..TIMING
};

#[tokio::test]
async fn a_host_id_the_relay_has_ended_is_replaced() {
    // Ended for good, and in use with another token.
    for code in [4005, 4001] {
        let (hub, _, _) = hub();
        let (listener, base) = relay_listener().await;
        let mut link = start_with(hub.clone(), &base, AT_ONCE).unwrap();
        let mut refused = Vec::new();
        for _ in 0..2 {
            let mut ws = accept(&listener).await;
            let hello = next_json(&mut ws).await;
            refused.push((hello["host"].clone(), hello["token"].clone()));
            let frame = CloseFrame { code: code.into(), reason: "".into() };
            ws.close(Some(frame)).await.unwrap();
        }
        assert_ne!(refused[0].0, refused[1].0);
        assert_ne!(refused[0].1, refused[1].1);
        let _ws = connected(&listener, &hub).await;
        until("connected", || {
            matches!(hub.relay_state(), RelayState::Connected { .. })
        })
        .await;
        let RelayState::Connected { url } = hub.relay_state() else {
            unreachable!()
        };
        // The address and QR code go with the new id.
        assert!(refused.iter().all(|(host, _)| *host != hub.host()));
        assert!(url.contains(&format!("#host={}&", hub.host())), "{url}");
        link.stop().await;
    }
}

/// A relay that restarts, or puts the link down for any other reason, still knows the id.
/// A new one would make every phone in the building scan the code again.
#[tokio::test]
async fn a_link_closed_for_any_other_reason_keeps_its_host_id() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_with(hub.clone(), &base, AT_ONCE).unwrap();
    let host = hub.host();
    for code in [1001, 1011, 4002, 4004, 4006] {
        let mut ws = connected(&listener, &hub).await;
        ws.close(Some(CloseFrame { code: code.into(), reason: "".into() })).await.unwrap();
    }
    let _ws = connected(&listener, &hub).await;
    assert_eq!(hub.host(), host);
    link.stop().await;
}

#[tokio::test]
async fn a_link_that_goes_silent_is_dropped_reported_and_retried() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let timing = Timing {
        ping_every: Duration::from_millis(100),
        silent_after: Duration::from_millis(500),
        ..TIMING
    };
    let mut link = start_with(hub.clone(), &base, timing).unwrap();
    // The fake relay is never read again, so nothing comes back, not even a pong.
    let _silent = connected(&listener, &hub).await;
    until("connected", || {
        matches!(hub.relay_state(), RelayState::Connected { .. })
    })
    .await;
    until("failed", || {
        matches!(hub.relay_state(), RelayState::Failed { .. })
    })
    .await;
    let RelayState::Failed { error } = hub.relay_state() else {
        unreachable!()
    };
    assert!(error.contains("closed the link"), "{error}");
    let mut again = tokio::time::timeout(Duration::from_secs(5), connected(&listener, &hub))
        .await
        .expect("a retry");
    // The pings go out as text, which the relay can see and answer.
    assert_eq!(next_json(&mut again).await["type"], "status");
    let mut ping = next_json(&mut again).await;
    while ping["type"] != "ping" {
        ping = next_json(&mut again).await;
    }
    say(&mut again, json!({ "type": "pong" })).await;
    link.stop().await;
}

#[tokio::test]
async fn a_link_that_keeps_answering_is_not_dropped() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let timing = Timing {
        ping_every: Duration::from_millis(100),
        silent_after: Duration::from_millis(500),
        ..TIMING
    };
    let mut link = start_with(hub.clone(), &base, timing).unwrap();
    let mut ws = connected(&listener, &hub).await;
    for _ in 0..12 {
        let message = next_json(&mut ws).await;
        if message["type"] == "ping" {
            say(&mut ws, json!({ "type": "pong" })).await;
        }
    }
    assert!(matches!(hub.relay_state(), RelayState::Connected { .. }));
    link.stop().await;
}

#[tokio::test]
async fn stopping_on_purpose_says_bye_before_it_closes() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = connected(&listener, &hub).await;
    next_json(&mut ws).await;
    link.stop().await;
    assert_eq!(next_json(&mut ws).await, json!({ "type": "bye" }));
}

#[tokio::test]
async fn a_lost_link_does_not_say_bye() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = connected(&listener, &hub).await;
    next_json(&mut ws).await;
    // The relay hangs up. Hark may only be reconnecting, so it keeps the room.
    ws.close(None).await.unwrap();
    until("failed", || {
        matches!(hub.relay_state(), RelayState::Failed { .. })
    })
    .await;
    link.stop().await;
}

#[tokio::test]
async fn every_run_has_its_own_number_and_a_stopped_run_cannot_undo_the_next() {
    let (hub, _, notices) = hub();
    let (listener, base) = relay_listener().await;
    let mut first = start_relay(hub.clone(), &base).unwrap();
    let _ws = connected(&listener, &hub).await;
    let mut second = start_relay(hub.clone(), &base).unwrap();
    assert!(second.run > first.run);
    // The old run finishes after the new one began.
    first.stop().await;
    assert_eq!(hub.relay_state(), RelayState::Connecting);
    let offs = notices
        .lock()
        .unwrap()
        .iter()
        .filter(|n| matches!(n, Notice::Relay { run, state: RelayState::Off } if *run == first.run))
        .count();
    assert!(offs <= 1);
    second.stop().await;
    assert_eq!(hub.relay_state(), RelayState::Off);
}

#[tokio::test]
async fn a_relay_that_answers_with_an_http_error_says_it_turned_hark_away() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    tokio::spawn(async move {
        loop {
            let (mut tcp, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 1024];
            let _ = tokio::io::AsyncReadExt::read(&mut tcp, &mut buf).await;
            let _ = tokio::io::AsyncWriteExt::write_all(
                &mut tcp,
                b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n",
            )
            .await;
        }
    });
    let mut link = start_relay(hub.clone(), &base).unwrap();
    until("failed", || {
        matches!(hub.relay_state(), RelayState::Failed { .. })
    })
    .await;
    let RelayState::Failed { error } = hub.relay_state() else {
        unreachable!()
    };
    assert!(error.contains("turned Hark away"), "{error}");
    link.stop().await;
}

#[tokio::test]
async fn a_relay_that_is_not_there_fails_in_words_and_keeps_trying() {
    let (hub, _, _) = hub();
    let (listener, base) = relay_listener().await;
    drop(listener);
    let mut link = start_relay(hub.clone(), &base).unwrap();
    until("failed", || {
        matches!(hub.relay_state(), RelayState::Failed { .. })
    })
    .await;
    let RelayState::Failed { error } = hub.relay_state() else {
        unreachable!()
    };
    assert!(error.contains("couldn't reach the relay"), "{error}");
    assert!(link.is_active());
    link.stop().await;
    assert_eq!(hub.relay_state(), RelayState::Off);
}

#[tokio::test]
async fn no_command_runs_once_stop_has_returned() {
    let (hub, sink, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = connected(&listener, &hub).await;
    next_json(&mut ws).await;

    // A command is already on its way when stop is called.
    say(&mut ws, json!({ "type": "control", "id": 1, "role": null, "body": { "command": "next" } , "key_hash": sha256_hex(&hub.key()) })).await;
    link.stop().await;
    let ran = sink.0.lock().unwrap().len();
    assert!(ran <= 1);
    let _ = ws
        .send(Message::Text(json!({ "type": "control", "id": 2, "role": null, "body": { "command": "show" } , "key_hash": sha256_hex(&hub.key()) }).to_string().into()))
        .await;
    ended(&mut ws).await;
    assert_eq!(
        sink.0.lock().unwrap().len(),
        ran,
        "a command ran after stop"
    );
}

#[tokio::test]
async fn stopping_the_phone_server_ends_the_link_too() {
    let (hub, sink, _) = hub();
    let (listener, base) = relay_listener().await;
    let mut link = start_relay(hub.clone(), &base).unwrap();
    let mut ws = connected(&listener, &hub).await;
    next_json(&mut ws).await;
    hub.shut_down();
    until("the link to end", || hub.relay_state() == RelayState::Off).await;
    let _ = ws
        .send(Message::Text(json!({ "type": "control", "id": 2, "role": null, "body": { "command": "show" } , "key_hash": sha256_hex(&hub.key()) }).to_string().into()))
        .await;
    ended(&mut ws).await;
    assert!(sink.0.lock().unwrap().is_empty());
    link.stop().await;
    assert!(
        start_relay(hub, &base).is_err(),
        "a stopped server can't open a link"
    );
}

#[tokio::test]
async fn a_bad_relay_address_is_refused_at_once() {
    let (hub, _, _) = hub();
    assert!(start_relay(hub, "ftp://relay").is_err());
}
