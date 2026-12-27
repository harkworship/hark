use std::sync::atomic::AtomicU64;

use serde_json::json;

use super::displays::{is_own_name, match_display, Extent, Point};
use super::showing::{read_back, HiddenMeanwhile, ShowGuard, LANDING_TRIES};
use super::*;
use crate::test_app::{ask, window, Hark};

fn display(name: Option<&str>, x: i32) -> Display {
    Display {
        name: name.map(String::from),
        position: Point { x, y: 0 },
        size: Extent {
            width: 1920,
            height: 1080,
        },
    }
}

/// A pick as the Screens dialog saves it.
fn pick(d: &Display, name_unique: bool) -> Pick {
    Pick {
        display: d.clone(),
        name_unique,
    }
}

#[test]
fn a_pick_is_found_where_it_is_now() {
    let projector = display(Some("Epson"), 1920);
    let list = [display(Some("Built-in"), 0), projector.clone()];
    assert_eq!(match_display(&list, &pick(&projector, false)), Ok(1));
    // The laptop panel went: the projector is first in the list now.
    assert_eq!(match_display(&list[1..], &pick(&projector, false)), Ok(0));
}

#[test]
fn a_gone_display_is_refused() {
    let list = [display(Some("Built-in"), 0), display(Some("Samsung"), 1920)];
    let err = match_display(&list, &pick(&display(Some("Epson"), 1920), true)).unwrap_err();
    assert!(err.contains("isn't connected"), "{err}");
}

#[test]
fn two_matching_displays_are_refused() {
    let twin = display(None, 0);
    let list = [twin.clone(), twin.clone()];
    let err = match_display(&list, &pick(&twin, false)).unwrap_err();
    assert!(err.contains("Two displays"), "{err}");
}

#[test]
fn a_display_with_a_name_of_its_own_is_found_after_it_moves_ports() {
    let laptop = display(Some("Built-in"), 0);
    let picked = display(Some("Epson"), 1920);
    // It came back on another port, further right, in the same mode.
    let moved = display(Some("Epson"), 3840);
    let list = [laptop, display(Some("Samsung"), 1920), moved];
    assert_eq!(match_display(&list, &pick(&picked, true)), Ok(2));
}

#[test]
fn a_moved_display_of_another_size_is_refused() {
    let picked = display(Some("Epson"), 1920);
    let mut moved = display(Some("Epson"), 3840);
    moved.size = Extent {
        width: 1280,
        height: 720,
    };
    let list = [display(Some("Built-in"), 0), moved];
    let err = match_display(&list, &pick(&picked, true)).unwrap_err();
    assert!(err.contains("isn't connected"), "{err}");
}

#[test]
fn a_twin_left_after_the_picked_one_goes_is_refused() {
    // Two projectors of one model were connected at the pick, so its
    // name was not its own. The picked one is unplugged before Show.
    let picked = display(Some("Epson"), 1920);
    let other = display(Some("Epson"), 3840);
    let list = [display(Some("Built-in"), 0), other];
    let err = match_display(&list, &pick(&picked, false)).unwrap_err();
    assert!(err.contains("isn't connected"), "{err}");
    let err = choose_display(&list, Some(1), Some(&pick(&picked, false))).unwrap_err();
    assert!(err.contains("isn't connected"), "{err}");
}

/// The same table as the frontend's, in `screens.test.ts`.
const SLOT_NAMES: [&str; 22] = [
    "HDMI-1",
    "HDMI-A-0",
    "DP-2",
    "DP-1-1",
    "DP-1.2",
    "eDP-1",
    "eDP1",
    "DVI-I-1",
    "VGA-1",
    "LVDS1",
    "DisplayPort-0",
    "Virtual-1",
    "XWAYLAND0",
    "USB-C-0",
    "Composite-1",
    "SVIDEO-1",
    "HEADLESS-1",
    "DUMMY0",
    "Unknown-1",
    "None-1",
    "default",
    "screen",
];

/// Names a display gives itself, as in the frontend's table.
const OWN_NAMES: [&str; 11] = [
    "Epson Projector",
    "DELL U2415",
    "LG HDR 4K",
    "Built-in Retina Display",
    "Monitor #41001",
    "S24F350",
    "0x08e2",
    "HDMI",
    "DP-",
    "DP-1.",
    "TV One",
];

#[test]
fn x11_output_names_are_not_a_displays_own() {
    for name in SLOT_NAMES {
        assert!(!is_own_name(name), "{name}");
    }
    for name in OWN_NAMES {
        assert!(is_own_name(name), "{name}");
    }
}

#[test]
fn an_x11_output_name_never_finds_a_moved_display() {
    let was = display(Some("HDMI-1"), 1920);
    let now = display(Some("HDMI-1"), 3840);
    assert!(match_display(&[display(Some("eDP-1"), 0), now], &pick(&was, true)).is_err());
}

/// A checked show to `d` whose window was read back on `on`.
fn shown(d: &Display, on: Option<Display>) -> Shown {
    Shown {
        display: d.clone(),
        chosen: true,
        checked: true,
        pending: false,
        on,
    }
}

#[test]
fn a_followed_move_is_kept() {
    let was = display(Some("Epson"), 1920);
    let now = display(Some("Epson"), 3840);
    let mut slot = Some(shown(&was, Some(was.clone())));
    assert!(follow_move(&mut slot, &was, now.clone()));
    assert_eq!(slot, Some(shown(&now, Some(now.clone()))));
}

/// The system put the window on the laptop. The projector moving in the layout
/// doesn't move it off, or a reload would take the laptop for a covered room.
#[test]
fn a_followed_move_leaves_a_window_found_on_another_display_there() {
    let was = display(Some("Epson"), 1920);
    let now = display(Some("Epson"), 3840);
    let laptop = display(Some("Built-in"), 0);
    let mut slot = Some(shown(&was, Some(laptop.clone())));
    assert!(follow_move(&mut slot, &was, now.clone()));
    assert_eq!(slot, Some(shown(&now, Some(laptop))));
}

#[test]
fn a_follow_from_an_older_display_loses_to_a_newer_show() {
    let older = display(Some("Epson"), 1920);
    let newer = shown(&display(Some("Samsung"), 3840), None);
    let mut slot = Some(newer.clone());
    assert!(!follow_move(&mut slot, &older, display(Some("Epson"), 0)));
    assert_eq!(slot, Some(newer));
    let mut none = None;
    assert!(!follow_move(&mut none, &older, display(Some("Epson"), 0)));
    assert_eq!(none, None);
}

#[test]
fn a_failed_read_back_keeps_the_asked_display_apart_from_the_reported_one() {
    // A move back to the projector that the system ignored: the window
    // still reports the laptop.
    let laptop = display(Some("Built-in"), 0);
    let projector = display(Some("Epson"), 1920);
    // While the read-back runs, the show isn't checked yet, and says
    // the check is still to come.
    let mut slot = Some(Shown {
        checked: false,
        pending: true,
        ..shown(&projector, None)
    });
    assert_eq!(serde_json::to_value(&slot).unwrap()["pending"], true);
    confirm_shown(&mut slot, &projector, Some(laptop.clone()), true);
    assert_eq!(slot, Some(shown(&projector, Some(laptop))));
    // The control window reads both, under these names.
    let sent = serde_json::to_value(slot).unwrap();
    assert_eq!(sent["display"]["name"], "Epson");
    assert_eq!(sent["on"]["name"], "Built-in");
    assert_eq!(
        (sent["chosen"].clone(), sent["checked"].clone()),
        (true.into(), true.into())
    );
}

#[test]
fn a_read_back_for_an_older_show_is_not_kept() {
    let older = display(Some("Epson"), 1920);
    let newer = shown(&display(Some("Samsung"), 3840), None);
    let mut slot = Some(newer.clone());
    confirm_shown(&mut slot, &older, Some(older.clone()), true);
    assert_eq!(slot, Some(newer));
}

#[test]
fn a_windows_slot_name_never_finds_a_moved_display() {
    // Another monitor took the slot after the picked one was unplugged.
    let picked = display(Some(r"\\.\DISPLAY2"), 1920);
    let other = display(Some(r"\\.\DISPLAY2"), 3840);
    let list = [display(Some(r"\\.\DISPLAY1"), 0), other];
    let err = match_display(&list, &pick(&picked, true)).unwrap_err();
    assert!(err.contains("isn't connected"), "{err}");
    assert!(!is_own_name(r"\\.\display2"));
    assert!(is_own_name("Monitor #41001"));
}

#[test]
fn a_moved_display_is_refused_when_two_share_its_name() {
    let list = [
        display(Some("Built-in"), 0),
        display(Some("Epson"), 3840),
        display(Some("Epson"), 5760),
    ];
    let err = match_display(&list, &pick(&display(Some("Epson"), 1920), true)).unwrap_err();
    assert!(err.contains("Two displays"), "{err}");
}

#[test]
fn the_exact_display_wins_over_another_with_its_name() {
    let picked = display(Some("Epson"), 1920);
    let list = [display(Some("Epson"), 3840), picked.clone()];
    assert_eq!(match_display(&list, &pick(&picked, false)), Ok(1));
}

#[test]
fn a_nameless_display_that_moved_is_refused() {
    let list = [display(Some("Built-in"), 0), display(None, 3840)];
    let err = match_display(&list, &pick(&display(None, 1920), true)).unwrap_err();
    assert!(err.contains("isn't connected"), "{err}");
}

#[test]
fn a_pick_reads_the_flag_the_frontend_saves() {
    let saved = serde_json::json!({
        "name": "Epson",
        "position": { "x": 1920, "y": 0 },
        "size": { "width": 1920, "height": 1080 },
        "nameUnique": true,
    });
    let p: Pick = serde_json::from_value(saved).unwrap();
    assert!(p.name_unique);
    assert_eq!(p.display, display(Some("Epson"), 1920));
    // Settings saved before the flag was kept.
    let old: Pick = serde_json::to_value(display(Some("Epson"), 1920))
        .and_then(serde_json::from_value)
        .unwrap();
    assert!(!old.name_unique);
}

#[test]
fn a_named_display_wins_over_its_old_index() {
    let laptop = display(Some("Built-in"), 0);
    let projector = display(Some("Epson"), 1920);
    let tv = display(Some("Samsung"), 3840);
    // Picked at index 1. The TV came in ahead of it since.
    let list = [laptop, tv, projector.clone()];
    assert_eq!(
        choose_display(&list, Some(1), Some(&pick(&projector, true))),
        Ok(Some(2))
    );
}

#[test]
fn a_named_display_that_is_gone_is_refused_not_replaced_by_its_index() {
    let list = [display(Some("Built-in"), 0), display(Some("Samsung"), 1920)];
    let gone = pick(&display(Some("Epson"), 1920), true);
    let err = choose_display(&list, Some(1), Some(&gone)).unwrap_err();
    assert!(err.contains("isn't connected"), "{err}");
}

#[test]
fn settings_with_only_an_index_still_use_it() {
    let list = [display(Some("Built-in"), 0), display(Some("Epson"), 1920)];
    assert_eq!(choose_display(&list, Some(1), None), Ok(Some(1)));
    assert_eq!(choose_display(&list, Some(5), None), Ok(None));
}

#[test]
fn a_show_reads_what_the_frontend_sends() {
    let args = ShowArgs::deserialize(serde_json::json!({ "monitorIndex": 1, "confirm": true })).unwrap();
    assert_eq!((args.monitor_index, args.confirm), (Some(1), Some(true)));
}

#[test]
fn a_show_asked_before_a_hide_does_not_show() {
    let hides = AtomicU64::new(0);
    let asked = hides.load(Ordering::SeqCst);
    hides.fetch_add(1, Ordering::SeqCst);
    let mut showed = false;
    let left = show_unless_hidden(
        &hides,
        asked,
        || {
            showed = true;
            Ok(())
        },
        || {},
    );
    assert_eq!(left, Ok(false));
    assert!(!showed);
}

/// Each refuses a display the other covers, and it can only see that once the other is up.
#[test]
fn a_show_waits_for_a_show_on_the_other_screen() {
    let _showing = lock_or_recover(guard(LIVE_LABEL).shows);
    assert!(guard(STAGE_LABEL).shows.try_lock().is_err());
}

#[test]
fn hiding_a_screen_stops_a_show_already_asked_for() {
    let app = crate::test_app::hark();
    crate::test_app::window(&app, STAGE_LABEL);
    let hides = &guard(STAGE_LABEL).hides;
    let asked = hides.load(Ordering::SeqCst);
    hide_screen(app.handle(), STAGE_LABEL).unwrap();
    let mut showed = false;
    let left = show_unless_hidden(
        hides,
        asked,
        || {
            showed = true;
            Ok(())
        },
        || {},
    );
    assert_eq!(left, Ok(false));
    assert!(!showed);
}

/// The show's task may only get to run after a hide that was sent later.
#[test]
fn a_hide_that_runs_before_an_older_show_does_still_wins() {
    let app = crate::test_app::hark();
    crate::test_app::window(&app, LIVE_LABEL);
    let show = show_off_loop(app.handle().clone(), LIVE_LABEL, ShowArgs::default());
    hide_screen(app.handle(), LIVE_LABEL).unwrap();
    assert!(tauri::async_runtime::block_on(show).unwrap().hidden);
}

#[test]
fn the_main_window_can_show_either_screen() {
    let app = crate::test_app::hark();
    let main = crate::test_app::window(&app, MAIN_LABEL);
    for (command, label) in [("show_live_output", LIVE_LABEL), ("show_stage_display", STAGE_LABEL)] {
        let gone = serde_json::json!({ "monitorIndex": null, "display": display(Some("Epson"), 0) });
        let why = crate::test_app::ask(&main, command, gone.clone()).unwrap_err();
        assert!(why.to_string().contains("window not found"), "{why}");

        crate::test_app::window(&app, label);
        let why = crate::test_app::ask(&main, command, gone).unwrap_err();
        assert!(why.to_string().contains("isn't connected"), "{why}");
        let shown = crate::test_app::ask(&main, command, serde_json::json!({ "confirm": true }));
        assert_eq!(shown.unwrap()["chosen"], false);
    }
}

#[test]
fn a_hide_during_the_show_wins() {
    let hides = AtomicU64::new(0);
    let visible = std::cell::Cell::new(false);
    let left = show_unless_hidden(
        &hides,
        0,
        || {
            visible.set(true);
            // The hide comes in while the window is being shown.
            hides.fetch_add(1, Ordering::SeqCst);
            Ok(())
        },
        || visible.set(false),
    );
    assert_eq!(left, Ok(false));
    assert!(!visible.get());
}

#[test]
fn a_show_with_no_hide_shows() {
    let hides = AtomicU64::new(3);
    let mut showed = false;
    let left = show_unless_hidden(
        &hides,
        3,
        || {
            showed = true;
            Ok(())
        },
        || {},
    );
    assert_eq!(left, Ok(true));
    assert!(showed);
}

#[test]
fn the_read_back_waits_for_a_queued_move() {
    let old = display(Some("Built-in"), 0);
    let new = display(Some("Epson"), 1920);
    let mut answers = vec![Some(old.clone()), Some(new.clone())].into_iter();
    let mut waits = 0;
    let on = read_back(Some(&new), 10, || answers.next().flatten(), || waits += 1);
    assert_eq!(on, Some(new));
    assert_eq!(waits, 1);
}

#[test]
fn the_read_back_gives_up_with_the_last_answer() {
    let old = display(Some("Built-in"), 0);
    let new = display(Some("Epson"), 1920);
    let mut reads = 0;
    let on = read_back(
        Some(&new),
        3,
        || {
            reads += 1;
            Some(old.clone())
        },
        || {},
    );
    assert_eq!(on, Some(old));
    assert_eq!(reads, 3);
}

/// A screen just shown on `sent` by a plain Show, and what is known once it was
/// read back. `read` gets the number of the look and the guard.
fn landed(sent: &Display, read: impl Fn(u32, &ShowGuard) -> Option<Display>) -> (Shown, u32) {
    let guard = ShowGuard::new();
    *lock_or_recover(&guard.shown_on) = Some(Shown {
        checked: false,
        pending: true,
        ..shown(sent, None)
    });
    let mut looks = 0;
    look_where_it_landed(
        &guard,
        0,
        sent,
        || {
            looks += 1;
            read(looks, &guard)
        },
        || {},
    );
    let known = lock_or_recover(&guard.shown_on).clone().unwrap();
    (known, looks)
}

#[test]
fn a_plain_show_that_lands_late_is_where_it_was_sent() {
    let old = display(Some("Built-in"), 0);
    let new = display(Some("Epson"), 1920);
    let known = landed(&new, |look, _| Some(if look < 5 { old.clone() } else { new.clone() }));
    assert_eq!(known, (shown(&new, Some(new.clone())), 5));
}

#[test]
fn a_plain_show_the_desktop_put_elsewhere_is_found_out() {
    let old = display(Some("Built-in"), 0);
    let new = display(Some("Epson"), 1920);
    let known = landed(&new, |_, _| Some(old.clone()));
    assert_eq!(known, (shown(&new, Some(old)), LANDING_TRIES));
}

#[test]
fn a_plain_show_that_never_says_counts_as_unchecked() {
    let new = display(Some("Epson"), 1920);
    let unchecked = Shown {
        checked: false,
        ..shown(&new, None)
    };
    assert_eq!(landed(&new, |_, _| None).0, unchecked);
}

/// The operator presses Show, Esc and Show again. The first show ends its
/// read-back after the second began, and the second still has to find out
/// that the desktop left the screen over the operator's own.
#[test]
fn a_show_that_was_hidden_says_nothing_about_the_next_one() {
    let old = display(Some("Built-in"), 0);
    let new = display(Some("Epson"), 1920);
    let (next, _) = landed(&new, |look, guard| {
        if look == 2 {
            guard.hides.fetch_add(1, Ordering::SeqCst);
        }
        Some(old.clone())
    });
    let still_looking = Shown {
        checked: false,
        pending: true,
        ..shown(&new, None)
    };
    assert_eq!(next, still_looking);
}

#[test]
fn a_hide_during_the_read_back_reports_the_window_hidden() {
    let old = display(Some("Built-in"), 0);
    let new = display(Some("Epson"), 1920);
    let hides = AtomicU64::new(4);
    let mut reads = 0;
    // Esc on the screen hides it while the read-back waits.
    let on = read_back_unless_hidden(
        &hides,
        4,
        Some(&new),
        3,
        || {
            reads += 1;
            if reads == 2 {
                hides.fetch_add(1, Ordering::SeqCst);
            }
            Some(old.clone())
        },
        || {},
    );
    assert_eq!(on, Err(HiddenMeanwhile));
}

#[test]
fn a_read_back_with_no_hide_gives_the_display() {
    let new = display(Some("Epson"), 1920);
    let hides = AtomicU64::new(4);
    let on = read_back_unless_hidden(&hides, 4, Some(&new), 3, || Some(new.clone()), || {});
    assert_eq!(on, Ok(Some(new)));
}

#[test]
fn the_read_back_keeps_none_when_the_system_never_says() {
    let new = display(Some("Epson"), 1920);
    assert_eq!(read_back(Some(&new), 3, || None, || {}), None);
}

/// What each screen shows is kept apart, and a screen that opens late asks for its own.
#[test]
fn each_screen_gets_what_was_sent_to_it() {
    let hark = Hark::new();
    let (verse, next) = (json!({ "verse": "John 3:16" }), json!({ "message": "Two minutes" }));
    let (live, stage) = (hark.listen(LIVE_CHANGED_EVENT), hark.listen(STAGE_CHANGED_EVENT));
    let (live_screen, stage_screen) = (window(&hark.app, LIVE_LABEL), window(&hark.app, STAGE_LABEL));
    assert_eq!(ask(&live_screen, "get_live_output", json!({})).unwrap(), Value::Null);
    assert_eq!(ask(&stage_screen, "get_stage_data", json!({})).unwrap(), Value::Null);

    hark.ask("set_live_output", json!({ "payload": verse })).unwrap();
    assert_eq!((live.so_far(), stage.so_far()), (vec![verse.clone()], vec![]));
    hark.ask("set_stage_data", json!({ "payload": next })).unwrap();
    assert_eq!((live.so_far(), stage.so_far()), (vec![], vec![next.clone()]));
    for screen in [&live_screen, &stage_screen] {
        assert_eq!(ask(screen, "get_live_output", json!({})).unwrap(), verse);
        assert_eq!(ask(screen, "get_stage_data", json!({})).unwrap(), next);
    }
}

/// The room can ask what alert is up but can't put one up, and null takes it down.
#[test]
fn an_alert_reaches_the_room_and_comes_down() {
    let hark = Hark::new();
    let alert = json!({ "id": "a1", "words": "Lunch is ready in the hall" });
    let heard = hark.listen(ALERT_CHANGED_EVENT);
    let room = window(&hark.app, LIVE_LABEL);
    assert_eq!(ask(&room, "get_alert", json!({})).unwrap(), Value::Null);
    assert!(ask(&room, "set_alert", json!({ "alert": alert })).is_err());

    hark.ask("set_alert", json!({ "alert": alert })).unwrap();
    assert_eq!(ask(&room, "get_alert", json!({})).unwrap(), alert);
    hark.ask("set_alert", json!({ "alert": null })).unwrap();
    assert_eq!(ask(&room, "get_alert", json!({})).unwrap(), Value::Null);
    assert_eq!(heard.so_far(), [alert, Value::Null]);
}

/// Only the main window has the button, and a room window that is gone is said rather than ignored.
#[test]
fn only_the_main_window_restarts_the_rooms_page() {
    let hark = Hark::new();
    let gone = hark.ask("restart_live_output", json!({})).unwrap_err();
    assert!(gone.to_string().contains("window is gone"), "{gone}");
    let room = window(&hark.app, LIVE_LABEL);
    assert_eq!(hark.ask("restart_live_output", json!({})), Ok(Value::Null));
    assert!(ask(&room, "restart_live_output", json!({})).is_err());
}

/// The main window marks a screen off when it hears this, so the name has to be the right one.
#[test]
fn a_hidden_screen_is_announced_by_its_own_name() {
    let hark = Hark::new();
    let hidden = hark.listen(HIDDEN_EVENT);
    for (command, label, name) in [
        ("hide_live_output", LIVE_LABEL, "live"),
        ("hide_stage_display", STAGE_LABEL, "stage"),
    ] {
        window(&hark.app, label);
        let before = guard(label).hides.load(Ordering::SeqCst);
        hark.ask(command, json!({})).unwrap();
        assert_eq!(hidden.so_far(), [name]);
        assert!(guard(label).hides.load(Ordering::SeqCst) > before, "{command} stops a show of its own screen");
    }
}

#[test]
fn a_screen_is_open_only_once_its_own_window_is() {
    let hark = Hark::new();
    let open = || ["live_output_is_open", "stage_display_is_open"].map(|which| hark.ask(which, json!({})).unwrap());
    assert_eq!(open(), [false, false]);
    window(&hark.app, STAGE_LABEL);
    assert_eq!(open(), [false, true]);
    window(&hark.app, LIVE_LABEL);
    assert_eq!(open(), [true, true]);
}

#[test]
fn each_screen_follows_its_own_display() {
    let hark = Hark::new();
    // No other test shows a screen meanwhile.
    let _showing = lock_or_recover(guard(LIVE_LABEL).shows);
    let on = || {
        ["live_output_shown_on", "stage_display_shown_on"]
            .map(|which| hark.ask(which, json!({})).unwrap()["display"]["position"]["x"].clone())
    };
    let follow = |command: &str, name: &str, from: i32, to: i32| {
        let [from, to] = [from, to].map(|x| display(Some(name), x));
        hark.ask(command, json!({ "from": from, "to": to })).unwrap();
    };
    let slots = [LIVE_LABEL, STAGE_LABEL].map(|label| &guard(label).shown_on);
    *lock_or_recover(slots[0]) = Some(shown(&display(Some("Epson"), 1920), None));
    *lock_or_recover(slots[1]) = Some(shown(&display(Some("Samsung"), 3840), None));
    assert_eq!(on(), [Value::Null, Value::Null], "a hidden screen is on no display");

    window(&hark.app, LIVE_LABEL);
    window(&hark.app, STAGE_LABEL);
    assert_eq!(on(), [1920, 3840]);
    follow("live_output_follow", "Epson", 1920, 0);
    assert_eq!(on(), [0, 3840]);
    follow("stage_display_follow", "Samsung", 3840, 1920);
    assert_eq!(on(), [0, 1920]);
    for slot in slots {
        *lock_or_recover(slot) = None;
    }
}

#[test]
fn a_screen_refused_the_others_display_says_which_one_has_it() {
    let one = share_refusal(LIVE_LABEL, 1);
    assert!(one.contains("Connect another display"), "{one}");
    assert_eq!(share_refusal(STAGE_LABEL, 1), one);
    let live = share_refusal(LIVE_LABEL, 2);
    assert!(live.starts_with("Stage is already on that display."), "{live}");
    let stage = share_refusal(STAGE_LABEL, 2);
    assert!(stage.starts_with("Main is already on that display."), "{stage}");
}

/// Shown anyway it would go to the main display, which can be the operator's own.
#[test]
fn a_show_that_can_not_be_read_shows_nothing() {
    let hark = Hark::new();
    window(&hark.app, LIVE_LABEL);
    let shown = hark.ask("show_live_output", json!({ "display": { "name": "Epson" } }));
    assert!(shown.is_err(), "{shown:?}");
}

#[test]
fn only_a_screen_apart_from_the_operators_display_gives_the_keys_back() {
    assert!(apart(Some((0, 0)), Some((1920, 0))));
    assert!(!apart(Some((0, 0)), Some((0, 0))));
    // One that can't be told may cover the operator's display, and Esc must hide it there.
    assert!(!apart(Some((0, 0)), None));
    assert!(!apart(None, Some((1920, 0))));
}

/// A desktop that hands them back to the screen each time must not be asked for ever.
#[cfg(target_os = "linux")]
#[test]
fn the_keys_are_asked_for_a_few_times_until_the_main_window_has_them() {
    let rounds = super::wayland::Rounds(0.into());
    assert_eq!([(); 5].map(|()| rounds.another()), [true, true, true, false, false]);
    rounds.start_over();
    assert!(rounds.another());
}
