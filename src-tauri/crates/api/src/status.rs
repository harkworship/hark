use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::command::{Policy, Role};

/// What kind of thing an item is. Anything the frontend adds later reads as
/// `other` on a phone that doesn't know it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Verse,
    Song,
    Hymn,
    Slide,
    Media,
    Countdown,
    #[default]
    #[serde(other)]
    Other,
}

/// Something on screen, next or in Preview.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Item {
    pub kind: Kind,
    pub title: String,
    pub text: Option<String>,
    /// 0-based.
    pub slide_index: Option<u32>,
    pub slide_count: Option<u32>,
    /// Only on a video on screen, so the operator phone can count its time.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video: Option<Video>,
    /// Only on a song in Preview: its search id ("<hymnal>:<song>"), so Search
    /// marks that one hymn and not every hymn with the same title.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub song_id: Option<String>,
}

/// Where the live clip is, in seconds. The phone counts on from `pos` while
/// `playing`, so the app sends it again only when the time jumps.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Video {
    pub pos: f64,
    pub dur: f64,
    pub playing: bool,
}

/// The newest heard card in the island.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Heard {
    pub id: String,
    pub kind: Kind,
    pub title: String,
    pub text: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RowState {
    OnScreen,
    Preview,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ScheduleRow {
    pub id: String,
    pub kind: Kind,
    pub title: String,
    /// Only on a hymn: its number.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<i64>,
    pub state: Option<RowState>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Schedule {
    pub items: Vec<ScheduleRow>,
    /// The on-screen row, if any.
    pub index: Option<u32>,
}

/// What came of a phone's command: `why` is empty when it ran, or says why
/// Hark refused it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Outcome {
    pub req: String,
    pub why: Option<String>,
}

/// The sermon timer in whole seconds. The phone counts on from `elapsed` while
/// `running` between statuses, and each status puts it right.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SermonTimer {
    pub elapsed: u64,
    pub running: bool,
}

/// How a banner's dot is drawn: amber for a problem, grey for an ask or news.
/// Anything a newer Hark adds reads as `info` on a phone that doesn't know it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Problem,
    #[default]
    #[serde(other)]
    Info,
}

/// The one line the phone shows under its top bar, the island's card in the
/// phone's words.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SermonBanner {
    pub title: String,
    pub detail: Option<String>,
    pub tone: Tone,
}

/// What End does, for the words on the phone's End sheet.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AfterEnd {
    /// Summaries are off, so End only stops the timer.
    #[default]
    Timer,
    /// The summary is written and saved to the folder.
    Save,
    /// The summary is written and saved on the computer.
    Ask,
}

/// For ten minutes after End a press carries the same sermon on.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SermonResume {
    /// How long the sermon ran, in whole minutes.
    pub minutes: u32,
}

/// Sermon on the computer, as the phone's Sermon chip and banner show it. A
/// Hark from before Sermon sends none and the phone shows neither.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Sermon {
    pub on: bool,
    /// Hark hears the sermon: on, listening and the mic is there.
    pub hearing: bool,
    /// Only while on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timer: Option<SermonTimer>,
    /// Only while the ten minutes after End last.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume: Option<SermonResume>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub banner: Option<SermonBanner>,
    pub after_end: AfterEnd,
}

/// Snapshot of the current application state. The frontend pushes the full
/// operator version. `GET /api/v1/status` and the event stream send the
/// version for the caller's role.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
#[expect(clippy::struct_excessive_bools, reason = "the wire shape, each flag one fact about the screen")]
pub struct StatusSnapshot {
    pub service: Option<String>,
    pub blanked: bool,
    /// The operator took the words off and left the background.
    pub cleared: bool,
    /// The logo covers what is on screen.
    pub logo: bool,
    pub on_air: bool,
    /// Hark's main screen window is closed, so the room sees nothing. Every
    /// role gets it, so no phone shows red then.
    pub screen_closed: bool,
    pub live: Option<Item>,
    pub next: Option<Item>,
    pub preview: Option<Item>,
    pub can_show: bool,
    /// Changes whenever Preview holds something else. A phone sends it with Show.
    pub preview_rev: u64,
    /// Changes whenever the screen changes, Blank, Clear and Logo included. A
    /// phone sends it with a press that may bring something back.
    pub screen_rev: u64,
    pub heard: Option<Heard>,
    pub stage_message: Option<String>,
    pub schedule: Option<Schedule>,
    pub policy: Policy,
    // Kept for API users from v1.
    pub active_theme: Option<String>,
    pub live_verse: Option<String>,
    pub queue_length: usize,
    pub confidence_threshold: f32,
    /// What came of the last few phone commands that carried an id.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub outcomes: Vec<Outcome>,
    /// Only an operator gets it, and only from a Hark that has Sermon.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sermon: Option<Sermon>,
    /// Who this copy was made for. Filled on output, ignored on input.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<Role>,
}

impl StatusSnapshot {
    /// The copy `role` may see. A preacher gets no schedule, no Preview and
    /// no Sermon, and sees the heard card only when the policy lets them show it.
    #[must_use]
    pub fn for_role(&self, role: Role) -> Self {
        let mut copy = self.clone();
        copy.role = Some(role);
        if role == Role::Preacher {
            copy.schedule = None;
            copy.preview = None;
            copy.sermon = None;
            if !copy.policy.preacher_heard {
                copy.heard = None;
            }
        }
        copy
    }
}

/// The snapshot the frontend last pushed. Streams and the relay wake on a
/// change and read it themselves.
pub type SharedStatus = Arc<watch::Sender<StatusSnapshot>>;

/// Create a new shared status snapshot with default values.
pub fn new_shared_status() -> SharedStatus {
    Arc::new(watch::channel(StatusSnapshot::default()).0)
}

/// Replace the snapshot. Streams wake only when it differs from the last one.
pub fn push_status(status: &SharedStatus, mut snapshot: StatusSnapshot) {
    snapshot.role = None;
    status.send_if_modified(|current| {
        let changed = *current != snapshot;
        if changed {
            *current = snapshot;
        }
        changed
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn full() -> StatusSnapshot {
        let item = |title: &str| Item { kind: Kind::Verse, title: title.into(), ..Item::default() };
        StatusSnapshot {
            service: Some("Sunday Service".into()),
            on_air: true,
            live: Some(item("John 3:16")),
            next: Some(item("John 3:17")),
            preview: Some(item("Psalm 23")),
            can_show: true,
            preview_rev: 4,
            heard: Some(Heard { id: "h1".into(), kind: Kind::Hymn, title: "Hymn 12".into(), text: None }),
            stage_message: Some("Two minutes".into()),
            schedule: Some(Schedule {
                items: vec![ScheduleRow {
                    id: "a".into(),
                    kind: Kind::Song,
                    title: "Opening".into(),
                    number: Some(108),
                    state: Some(RowState::OnScreen),
                }],
                index: Some(0),
            }),
            ..StatusSnapshot::default()
        }
    }

    #[test]
    fn a_preacher_sees_no_schedule_preview_or_heard_card() {
        let seen = full().for_role(Role::Preacher);
        assert_eq!(seen.role, Some(Role::Preacher));
        assert!(seen.schedule.is_none());
        assert!(seen.preview.is_none());
        assert!(seen.heard.is_none());
        assert_eq!(seen.live.unwrap().title, "John 3:16");
        assert_eq!(seen.next.unwrap().title, "John 3:17");
        assert_eq!(seen.stage_message.as_deref(), Some("Two minutes"));
    }

    fn sermon() -> Sermon {
        Sermon {
            on: true,
            hearing: true,
            timer: Some(SermonTimer { elapsed: 2050, running: true }),
            resume: None,
            banner: Some(SermonBanner {
                title: "Sermon summary isn't updating".into(),
                detail: Some("The timer keeps running.".into()),
                tone: Tone::Problem,
            }),
            after_end: AfterEnd::Save,
        }
    }

    #[test]
    fn only_an_operator_gets_the_sermon_block() {
        let snapshot = StatusSnapshot { sermon: Some(sermon()), ..full() };
        assert!(snapshot.for_role(Role::Preacher).sermon.is_none());
        assert_eq!(snapshot.for_role(Role::Operator).sermon, Some(sermon()));
    }

    #[test]
    fn the_sermon_block_has_the_shape_the_phone_reads() {
        let snapshot = StatusSnapshot { sermon: Some(sermon()), ..full() };
        let wire = serde_json::to_value(snapshot.for_role(Role::Operator)).unwrap();
        assert_eq!(
            wire["sermon"],
            json!({
                "on": true,
                "hearing": true,
                "timer": {"elapsed": 2050, "running": true},
                "banner": {"title": "Sermon summary isn't updating", "detail": "The timer keeps running.", "tone": "problem"},
                "after_end": "save"
            })
        );
        let resting = Sermon { resume: Some(SermonResume { minutes: 34 }), ..Sermon::default() };
        let wire = serde_json::to_value(resting).unwrap();
        assert_eq!(wire, json!({"on": false, "hearing": false, "resume": {"minutes": 34}, "after_end": "timer"}));
    }

    #[test]
    fn a_hark_without_sermon_sends_none_and_an_unknown_tone_reads_as_info() {
        // The status a Hark from before Sermon pushes has no block, and none goes out.
        let old: StatusSnapshot = serde_json::from_str(r#"{"on_air":true}"#).unwrap();
        assert!(old.sermon.is_none());
        let wire = serde_json::to_value(old.for_role(Role::Operator)).unwrap();
        assert!(wire.get("sermon").is_none());
        // A block with fields this build doesn't know still reads.
        let newer: StatusSnapshot = serde_json::from_str(
            r#"{"sermon":{"on":true,"hearing":false,"banner":{"title":"x","tone":"urgent","icon":"bell"},"extra":1}}"#,
        )
        .unwrap();
        let block = newer.sermon.unwrap();
        assert!(block.on && !block.hearing && block.timer.is_none());
        assert_eq!(block.banner.unwrap().tone, Tone::Info);
    }

    #[test]
    fn a_new_sermon_block_wakes_phones_once() {
        let status = new_shared_status();
        let mut rx = status.subscribe();
        push_status(&status, full());
        rx.borrow_and_update();
        push_status(&status, StatusSnapshot { sermon: Some(sermon()), ..full() });
        assert!(rx.has_changed().unwrap());
        rx.borrow_and_update();
        push_status(&status, StatusSnapshot { sermon: Some(sermon()), ..full() });
        assert!(!rx.has_changed().unwrap());
    }

    #[test]
    fn a_preacher_is_told_when_the_main_screen_is_closed() {
        let mut snapshot = full();
        snapshot.screen_closed = true;
        let wire = serde_json::to_value(snapshot.for_role(Role::Preacher)).unwrap();
        assert_eq!(wire["screen_closed"], true);
        assert_eq!(wire["on_air"], true);
    }

    #[test]
    fn a_preacher_sees_the_heard_card_when_the_policy_allows_showing_it() {
        let mut snapshot = full();
        snapshot.policy.preacher_heard = true;
        let seen = snapshot.for_role(Role::Preacher);
        assert_eq!(seen.heard.unwrap().id, "h1");
        assert!(seen.schedule.is_none() && seen.preview.is_none());
    }

    #[test]
    fn an_operator_sees_everything_and_is_told_their_role() {
        let seen = full().for_role(Role::Operator);
        assert_eq!(seen.role, Some(Role::Operator));
        assert_eq!(seen.schedule, full().schedule);
        assert_eq!(seen.preview, full().preview);
        assert_eq!(seen.heard, full().heard);
    }

    #[test]
    fn the_wire_shape_follows_the_contract() {
        let wire = serde_json::to_value(full().for_role(Role::Operator)).unwrap();
        assert_eq!(wire["role"], "operator");
        assert_eq!(wire["live"]["kind"], "verse");
        assert_eq!(wire["live"]["slide_index"], json!(null));
        assert_eq!(wire["schedule"]["items"][0]["state"], "on_screen");
        assert_eq!(wire["schedule"]["items"][0]["number"], 108);
        assert_eq!(wire["schedule"]["index"], 0);
        assert_eq!(wire["policy"], json!({"preacher_heard": false, "preacher_blank": false}));
        assert_eq!(wire["heard"]["kind"], "hymn");
        for v1 in ["on_air", "active_theme", "live_verse", "queue_length", "confidence_threshold"] {
            assert!(wire.get(v1).is_some(), "{v1} missing");
        }
        // The pushed copy carries no role.
        assert!(serde_json::to_value(full()).unwrap().get("role").is_none());
    }

    #[test]
    fn a_v1_push_and_an_unknown_kind_still_read() {
        let old: StatusSnapshot =
            serde_json::from_str(r#"{"on_air":true,"queue_length":3,"confidence_threshold":0.9}"#).unwrap();
        assert!(old.on_air && old.queue_length == 3);
        assert!(old.live.is_none() && !old.policy.preacher_blank);
        // A push from before screen_closed existed reads as open.
        assert!(!old.screen_closed);
        assert!(!old.cleared && !old.logo);
        let odd: Item = serde_json::from_str(r#"{"kind":"poem","title":"x"}"#).unwrap();
        assert_eq!(odd.kind, Kind::Other);
    }

    #[test]
    fn a_video_on_screen_carries_its_time_and_other_items_carry_none() {
        let pushed = r#"{"live":{"kind":"media","title":"Choir anthem","video":{"pos":134.2,"dur":270,"playing":true}}}"#;
        let snap: StatusSnapshot = serde_json::from_str(pushed).unwrap();
        let wire = serde_json::to_value(snap.for_role(Role::Operator)).unwrap();
        assert_eq!(wire["live"]["video"], json!({"pos": 134.2, "dur": 270.0, "playing": true}));
        let verse = serde_json::to_value(full().for_role(Role::Operator)).unwrap();
        assert!(verse["live"].get("video").is_none());
    }

    #[test]
    fn a_song_in_preview_keeps_its_search_id() {
        let pushed = r#"{"preview":{"kind":"hymn","title":"Amazing Grace","song_id":"sda:108"}}"#;
        let snap: StatusSnapshot = serde_json::from_str(pushed).unwrap();
        let wire = serde_json::to_value(snap.for_role(Role::Operator)).unwrap();
        assert_eq!(wire["preview"]["song_id"], "sda:108");
        let verse = serde_json::to_value(full().for_role(Role::Operator)).unwrap();
        assert!(verse["live"].get("song_id").is_none());
    }

    #[test]
    fn both_roles_hear_what_came_of_their_commands() {
        let pushed = r#"{"outcomes":[{"req":"a1","why":null},{"req":"b2","why":"Screen is blanked"}]}"#;
        let snap: StatusSnapshot = serde_json::from_str(pushed).unwrap();
        for role in Role::BOTH {
            let wire = serde_json::to_value(snap.for_role(role)).unwrap();
            assert_eq!(wire["outcomes"], json!([{"req":"a1","why":null},{"req":"b2","why":"Screen is blanked"}]));
        }
        let none = serde_json::to_value(full().for_role(Role::Operator)).unwrap();
        assert!(none.get("outcomes").is_none());
    }

    /// The phone page compares these words, so a renamed one shows as nothing there.
    #[test]
    fn every_kind_and_state_has_the_word_the_phone_reads() {
        fn both_ways<T>(words: &[(T, &str)])
        where
            T: Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug,
        {
            for (value, word) in words {
                assert_eq!(serde_json::to_value(value).unwrap(), *word);
                assert_eq!(serde_json::from_value::<T>(json!(word)).unwrap(), *value);
            }
        }
        both_ways(&[
            (Kind::Verse, "verse"),
            (Kind::Song, "song"),
            (Kind::Hymn, "hymn"),
            (Kind::Slide, "slide"),
            (Kind::Media, "media"),
            (Kind::Countdown, "countdown"),
            (Kind::Other, "other"),
        ]);
        both_ways(&[(RowState::OnScreen, "on_screen"), (RowState::Preview, "preview")]);
        both_ways(&[(Tone::Problem, "problem"), (Tone::Info, "info")]);
        both_ways(&[(AfterEnd::Timer, "timer"), (AfterEnd::Save, "save"), (AfterEnd::Ask, "ask")]);
    }

    #[test]
    fn pushing_the_same_snapshot_does_not_wake_anyone() {
        let status = new_shared_status();
        let mut rx = status.subscribe();
        push_status(&status, full());
        assert!(rx.has_changed().unwrap());
        rx.borrow_and_update();
        push_status(&status, full());
        assert!(!rx.has_changed().unwrap());
        let mut other = full();
        other.blanked = true;
        push_status(&status, other);
        assert!(rx.has_changed().unwrap());
    }
}
