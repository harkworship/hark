//! The phone remote as Settings turns it on and off, with a real phone and pad asking.

use std::net::{TcpListener, UdpSocket};
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::Manager;

use super::{open_relay, HttpRuntime, RelayState, Role};
use crate::test_app::Hark;

const OFF: &str = "Turn on the phone remote first";

fn start(hark: &Hark, command: &str, port: u16) -> u16 {
    let started = hark.ask(command, json!({ "port": port })).unwrap();
    started["port"].as_u64().unwrap().try_into().unwrap()
}

/// The key `role`'s phones have to send now.
fn key(hark: &Hark, role: Role) -> String {
    let http = hark.app.state::<Mutex<HttpRuntime>>();
    let hub = http.lock().unwrap().hub().expect("the phone server is off");
    hub.key_for(role).clone()
}

/// What a phone at `address` is told. It asks for `path`, or posts `body` to it.
fn phone(address: &str, path: &str, headers: &[(&str, &str)], body: Option<Value>) -> (u16, Value) {
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let url = format!("http://{address}/api/v1/{path}");
    let mut request = match body {
        Some(body) => client.post(url).json(&body),
        None => client.get(url),
    };
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    tauri::async_runtime::block_on(async {
        let answer = request.send().await.unwrap();
        (answer.status().as_u16(), answer.json().await.unwrap_or_default())
    })
}

fn here(port: u16) -> String {
    format!("127.0.0.1:{port}")
}

#[test]
fn each_switch_starts_once_stops_once_and_counts_its_runs() {
    let hark = Hark::new();
    for (start, stop, name) in
        [("start_http", "stop_http", "HTTP API server"), ("start_osc", "stop_osc", "OSC listener")]
    {
        for run in 1..=2 {
            assert_eq!(hark.ask(start, json!({ "port": 0 })).unwrap()["generation"], run, "{name}");
            let again = hark.ask(start, json!({ "port": 0 })).unwrap_err();
            assert_eq!(again, format!("{name} is already running"));
            hark.ask(stop, json!({})).unwrap();
            assert_eq!(hark.ask(stop, json!({})).unwrap_err(), format!("{name} is not running"));
        }
    }
}

#[test]
fn a_port_another_program_holds_is_swapped_for_a_free_one() {
    let hark = Hark::new();
    let program = TcpListener::bind("0.0.0.0:0").unwrap();
    let taken = program.local_addr().unwrap().port();
    let http = start(&hark, "start_http", taken);
    assert_ne!(http, taken);
    assert_eq!(phone(&here(http), "health", &[], None).0, 200);

    let program = UdpSocket::bind("0.0.0.0:0").unwrap();
    let taken = program.local_addr().unwrap().port();
    let osc = start(&hark, "start_osc", taken);
    assert_ne!(osc, taken);
    let next = hark.listen("remote:next");
    press_next_on_a_pad(osc);
    next.next();
}

/// `/hark/next` with no value, as OSC writes it: each part filled up to four bytes.
fn press_next_on_a_pad(port: u16) {
    let pad = UdpSocket::bind("127.0.0.1:0").unwrap();
    pad.send_to(b"/hark/next\0\0,\0\0\0", here(port)).unwrap();
}

/// The page drops a press from a run it has turned off, so it has to know which run and
/// which switch each press came through.
#[test]
fn a_press_reaches_the_page_with_its_switch_its_run_and_who_pressed() {
    let hark = Hark::new();
    let next = hark.listen("remote:next");
    for run in 1..=2 {
        let http = start(&hark, "start_http", 0);
        let osc = start(&hark, "start_osc", 0);
        let (operator, preacher) = (key(&hark, Role::Operator), key(&hark, Role::Preacher));
        for (headers, source) in [
            (vec![("X-Hark-Key", operator.as_str())], "api"),
            (vec![("X-Hark-Key", operator.as_str()), ("X-Hark-Role", "operator")], "operator"),
            (vec![("X-Hark-Key", preacher.as_str())], "preacher"),
        ] {
            let press = Some(json!({ "command": "next" }));
            assert_eq!(phone(&here(http), "control", &headers, press).0, 200, "{source}");
            let heard = json!({ "transport": "http", "generation": run, "data": "{}", "source": source });
            assert_eq!(next.next(), heard);
        }
        press_next_on_a_pad(osc);
        assert_eq!(next.next(), json!({ "transport": "osc", "generation": run, "data": "{}", "source": "pad" }));
        hark.ask("stop_http", json!({})).unwrap();
        hark.ask("stop_osc", json!({})).unwrap();
    }
    assert!(next.so_far().is_empty());
}

#[test]
fn codes_and_the_link_from_anywhere_need_the_phone_server() {
    let hark = Hark::new();
    for (command, body) in [
        ("start_relay", json!({})),
        ("new_remote_code", json!({ "role": "operator" })),
        ("remote_disconnect_all", json!({})),
    ] {
        assert_eq!(hark.ask(command, body).unwrap_err(), OFF, "{command}");
    }
    hark.ask("stop_relay", json!({})).unwrap();
    let address = hark.ask("get_remote_address", json!({})).unwrap();
    for link in ["phoneUrl", "relayUrl", "qrSvg", "preacher"] {
        assert_eq!(address[link], Value::Null, "{link}");
    }
}

/// The relay here is a port of this computer that never answers.
#[test]
fn the_link_from_anywhere_ends_with_its_switch_and_with_the_remote() {
    let relay = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", relay.local_addr().unwrap());
    let hark = Hark::new();
    start(&hark, "start_http", 0);
    let http = hark.app.state::<Mutex<HttpRuntime>>();
    let hub = http.lock().unwrap().hub().unwrap();
    for switch in ["stop_relay", "stop_http"] {
        let link = tauri::async_runtime::block_on(async { open_relay(hub.clone(), &base) }).unwrap();
        http.lock().unwrap().relay = Some(link);
        assert_eq!(hub.relay_state(), RelayState::Connecting);
        hark.ask(switch, json!({})).unwrap();
        assert_eq!(hub.relay_state(), RelayState::Off, "{switch}");
    }
}

/// The address Settings shows has to work from another device, so not only on this computer.
#[test]
fn the_link_settings_shows_opens_from_the_network() {
    let hark = Hark::new();
    let port = start(&hark, "start_http", 0);
    let address = hark.ask("get_remote_address", json!({})).unwrap();
    // A computer on no network has no address to show.
    let Some(ip) = address["ip"].as_str() else { return };
    let link = address["phoneUrl"].as_str().unwrap();
    assert!(link.starts_with(&format!("http://{ip}:{port}/")), "{link}");
    assert_eq!(phone(&format!("{ip}:{port}"), "health", &[], None).0, 200);
}

#[test]
fn each_code_signs_in_its_own_role_until_every_phone_is_signed_out() {
    let hark = Hark::new();
    let address = here(start(&hark, "start_http", 0));
    let code = |role: Role| {
        let made = hark.ask("new_remote_code", json!({ "role": role })).unwrap();
        made["code"].as_str().unwrap().to_owned()
    };
    let pair = |code: &str| phone(&address, "pair", &[], Some(json!({ "code": code })));
    let codes = [Role::Preacher, Role::Operator].map(|role| (role, code(role)));
    for (role, code) in &codes {
        assert_eq!(pair(code), (200, json!({ "key": key(&hark, *role), "role": role })));
    }

    let old = [Role::Preacher, Role::Operator].map(|role| (role, key(&hark, role), code(role)));
    hark.ask("remote_disconnect_all", json!({})).unwrap();
    for (role, old_key, old_code) in old {
        let status = |key: &str| phone(&address, "status", &[("X-Hark-Key", key)], None).0;
        assert_eq!(status(&old_key), 401, "{role:?}");
        assert_eq!(status(&key(&hark, role)), 200, "{role:?}");
        assert_eq!(pair(&old_code).0, 401, "{role:?}");
    }
}

#[test]
fn a_phone_reads_what_the_page_last_sent_even_from_before_the_server_started() {
    let hark = Hark::new();
    let send = |live: Value| hark.ask("update_remote_status", json!({ "status": live })).unwrap();
    send(json!({ "on_air": true, "live_verse": "John 3:16" }));
    let address = here(start(&hark, "start_http", 0));
    let key = key(&hark, Role::Operator);
    let read = || phone(&address, "status", &[("X-Hark-Key", &key)], None).1;
    let status = read();
    assert_eq!((&status["on_air"], &status["live_verse"]), (&json!(true), &json!("John 3:16")));
    // Each send is the whole screen, so what it leaves out is gone.
    send(json!({ "on_air": true }));
    assert_eq!(read()["live_verse"], Value::Null);
}
