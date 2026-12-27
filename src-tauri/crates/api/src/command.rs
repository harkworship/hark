use serde::{Deserialize, Serialize};

use crate::error::CommandError;

/// Command type shared by the remote control protocols, OSC and HTTP.
///
/// OSC messages and HTTP JSON requests both parse into this enum, and each
/// becomes one frontend event through [`RemoteCommand::event`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "command", content = "value", rename_all = "snake_case")]
pub enum RemoteCommand {
    Next,
    Prev,
    /// Carries the revision of the Preview a phone saw. Stream Deck and OSC
    /// have none.
    Show(Option<u64>),
    Hide,
    Theme(String),
    Confidence(f32),
    OnAir(bool),
    /// Missing or null toggles Blank, true blanks, false unblanks.
    Blank(Option<bool>),
    /// The words come off and the background stays. Missing or null toggles.
    Clear(Option<bool>),
    /// The church's logo over whatever is on screen. Missing or null toggles.
    Logo(Option<bool>),
    /// A schedule item id to put in Preview.
    CueItem(String),
    /// A heard card id to put in Preview.
    PreviewHeard(String),
    /// A heard card id to put on screen.
    ShowHeard(String),
    /// A song from Search, as `<hymnal>:<id>`, to put in Preview.
    CueSong(String),
    /// A verse from Search, as `<translation>:<book>:<chapter>:<verse>`, to
    /// put in Preview.
    CueVerse(String),
    /// Sermon on. Inside the ten minutes after End it carries the same sermon
    /// on, so a phone's press never starts a new one. Does nothing while on.
    SermonStart,
    /// Sermon off, as the island's button ends it. Does nothing while off.
    SermonEnd,
    /// Carries the sermon that just ended on. Refused once the ten minutes
    /// are over.
    SermonResume,
}

/// The id a phone sent with a command, when it is a short plain one. Anything
/// else is dropped rather than refused, so scripts that send none still work.
pub fn request_id(body: &serde_json::Value) -> Option<String> {
    let id = body.get("req")?.as_str()?;
    let plain = (1..=24).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric());
    plain.then(|| id.to_string())
}

/// What a phone sends beside a command: an id, so the status can say what came
/// of it, and the revision of the screen it showed, so a press that comes late
/// can't bring back something the booth hid meanwhile. Scripts send neither.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Asked {
    pub req: Option<String>,
    pub screen_rev: Option<u64>,
}

impl Asked {
    pub fn of(body: &serde_json::Value) -> Self {
        Self { req: request_id(body), screen_rev: body.get("screen_rev").and_then(serde_json::Value::as_u64) }
    }
}

/// Where a command came from, for the command log and the frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Preacher,
    Operator,
    /// HTTP with a key and no role header, such as a script.
    Api,
    /// OSC.
    Pad,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Preacher => "preacher",
            Self::Operator => "operator",
            Self::Api => "api",
            Self::Pad => "pad",
        }
    }
}

/// What a phone may do. Each role has its own key, so a phone's role is the
/// one its key opens. An operator key may ask for a lower role, never the reverse.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Preacher,
    Operator,
}

impl Role {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "preacher" => Some(Self::Preacher),
            "operator" => Some(Self::Operator),
            _ => None,
        }
    }

    /// The other role.
    #[must_use]
    pub fn other(self) -> Self {
        match self {
            Self::Preacher => Self::Operator,
            Self::Operator => Self::Preacher,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Preacher => "preacher",
            Self::Operator => "operator",
        }
    }

    pub fn source(self) -> Source {
        match self {
            Self::Preacher => Source::Preacher,
            Self::Operator => Source::Operator,
        }
    }
}

/// One value for each role.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ByRole<T> {
    pub preacher: T,
    pub operator: T,
}

impl<T> ByRole<T> {
    pub fn get(&self, role: Role) -> &T {
        match role {
            Role::Preacher => &self.preacher,
            Role::Operator => &self.operator,
        }
    }

    pub fn get_mut(&mut self, role: Role) -> &mut T {
        match role {
            Role::Preacher => &mut self.preacher,
            Role::Operator => &mut self.operator,
        }
    }
}

impl Role {
    pub const BOTH: [Self; 2] = [Self::Preacher, Self::Operator];
}

/// What a preacher phone may do beyond Next and Previous. The operator sets
/// it and the frontend pushes it with every snapshot.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Policy {
    pub preacher_heard: bool,
    pub preacher_blank: bool,
}

/// Whether `role` may send `command` under `policy`. Operators may send all.
pub fn allowed(role: Role, policy: Policy, command: &RemoteCommand) -> bool {
    match role {
        Role::Operator => true,
        Role::Preacher => match command {
            RemoteCommand::Next | RemoteCommand::Prev => true,
            RemoteCommand::ShowHeard(_) => policy.preacher_heard,
            RemoteCommand::Blank(_) => policy.preacher_blank,
            _ => false,
        },
    }
}

impl RemoteCommand {
    /// The frontend event this command becomes, and its JSON payload.
    ///
    /// # Errors
    ///
    /// A confidence that isn't a finite number. Others are clamped to 0..=1,
    /// since OSC clamps in `coerce_f32_normalized` but HTTP sends the number
    /// as given.
    pub fn event(&self) -> Result<(&'static str, String), CommandError> {
        Ok(match self {
            Self::Next => ("remote:next", "{}".into()),
            Self::Prev => ("remote:prev", "{}".into()),
            Self::Show(rev) => ("remote:show", serde_json::json!({ "preview_rev": rev }).to_string()),
            Self::Hide => ("remote:hide", "{}".into()),
            Self::Theme(name) => ("remote:theme", serde_json::json!({ "name": name }).to_string()),
            Self::OnAir(active) => {
                ("remote:on_air", serde_json::json!({ "active": active }).to_string())
            }
            Self::Confidence(value) if value.is_finite() => (
                "remote:confidence",
                serde_json::json!({ "value": value.clamp(0.0, 1.0) }).to_string(),
            ),
            Self::Confidence(value) => {
                return Err(CommandError::OutOfRange { value: *value, min: 0.0, max: 1.0 })
            }
            Self::Blank(value) => ("remote:blank", serde_json::json!({ "value": value }).to_string()),
            Self::Clear(value) => ("remote:clear", serde_json::json!({ "value": value }).to_string()),
            Self::Logo(value) => ("remote:logo", serde_json::json!({ "value": value }).to_string()),
            Self::CueItem(id) => ("remote:cue_item", serde_json::json!({ "id": id }).to_string()),
            Self::PreviewHeard(id) => {
                ("remote:preview_heard", serde_json::json!({ "id": id }).to_string())
            }
            Self::ShowHeard(id) => ("remote:show_heard", serde_json::json!({ "id": id }).to_string()),
            Self::CueSong(id) => ("remote:cue_song", serde_json::json!({ "id": id }).to_string()),
            Self::CueVerse(id) => ("remote:cue_verse", serde_json::json!({ "id": id }).to_string()),
            Self::SermonStart => ("remote:sermon_start", "{}".into()),
            Self::SermonEnd => ("remote:sermon_end", "{}".into()),
            Self::SermonResume => ("remote:sermon_resume", "{}".into()),
        })
    }
}

/// Where remote commands go. The app emits them as Tauri events; this keeps
/// `hark-api` free of a `tauri` dependency, the same way `hark-stt` and
/// `hark-detection` avoid it.
pub trait CommandSink: Send + Sync {
    /// Send one frontend event, with its payload as JSON and where it came from.
    ///
    /// # Errors
    ///
    /// The sink couldn't deliver the event.
    fn emit(&self, event: &str, payload: &str, source: Source) -> Result<(), CommandError>;

    /// Emit `command` as its frontend event.
    ///
    /// # Errors
    ///
    /// The command is invalid or the sink failed to emit.
    fn send(&self, command: &RemoteCommand, source: Source) -> Result<(), CommandError> {
        self.send_with_request(command, source, &Asked::default())
    }

    /// Emit `command` with what the phone sent beside it, so the frontend can
    /// say what came of it in the status the phone reads next.
    ///
    /// # Errors
    ///
    /// The command is invalid or the sink failed to emit.
    fn send_with_request(
        &self,
        command: &RemoteCommand,
        source: Source,
        asked: &Asked,
    ) -> Result<(), CommandError> {
        let (event, mut payload) = command.event()?;
        if asked.req.is_some() || asked.screen_rev.is_some() {
            if let Ok(serde_json::Value::Object(mut fields)) = serde_json::from_str(&payload) {
                if let Some(req) = &asked.req {
                    fields.insert("req".into(), req.as_str().into());
                }
                if let Some(rev) = asked.screen_rev {
                    fields.insert("screen_rev".into(), rev.into());
                }
                payload = serde_json::Value::Object(fields).to_string();
            }
        }
        // Next, Prev and Confidence go to debug for how often they arrive: a
        // fader sends about 50 a second and a song can take hundreds of next
        // presses, which would rotate the service's errors out of the small
        // log file. The rest are rare and change what the room sees.
        let frequent = match command {
            RemoteCommand::Next | RemoteCommand::Prev | RemoteCommand::Confidence(_) => true,
            RemoteCommand::Show(_)
            | RemoteCommand::Hide
            | RemoteCommand::OnAir(_)
            | RemoteCommand::Theme(_)
            | RemoteCommand::Blank(_)
            | RemoteCommand::Clear(_)
            | RemoteCommand::Logo(_)
            | RemoteCommand::CueItem(_)
            | RemoteCommand::PreviewHeard(_)
            | RemoteCommand::ShowHeard(_)
            | RemoteCommand::CueSong(_)
            | RemoteCommand::CueVerse(_)
            | RemoteCommand::SermonStart
            | RemoteCommand::SermonEnd
            | RemoteCommand::SermonResume => false,
        };
        let from = source.as_str();
        if frequent {
            log::debug!("Remote control ({from}): {command:?}");
        } else {
            log::info!("Remote control ({from}): {command:?}");
        }
        self.emit(event, &payload, source)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_phone_request_id_rides_along_in_the_event() {
        struct Keep(std::sync::Mutex<Vec<String>>);
        impl CommandSink for Keep {
            fn emit(&self, _event: &str, payload: &str, _source: Source) -> Result<(), CommandError> {
                self.0.lock().unwrap().push(payload.to_string());
                Ok(())
            }
        }
        let sink = Keep(std::sync::Mutex::new(Vec::new()));
        let asked = |req: &str| Asked { req: Some(req.into()), screen_rev: None };
        sink.send_with_request(&RemoteCommand::CueSong("sda:108".into()), Source::Operator, &asked("a1")).unwrap();
        sink.send_with_request(&RemoteCommand::Next, Source::Operator, &asked("b2")).unwrap();
        let unblank = Asked::of(&json!({"command": "blank", "value": false, "req": "c3", "screen_rev": 9}));
        sink.send_with_request(&RemoteCommand::Blank(Some(false)), Source::Operator, &unblank).unwrap();
        sink.send(&RemoteCommand::Next, Source::Api).unwrap();
        let sent = sink.0.lock().unwrap();
        assert_eq!(serde_json::from_str::<serde_json::Value>(&sent[0]).unwrap(), json!({"id": "sda:108", "req": "a1"}));
        assert_eq!(serde_json::from_str::<serde_json::Value>(&sent[1]).unwrap(), json!({"req": "b2"}));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&sent[2]).unwrap(),
            json!({"value": false, "req": "c3", "screen_rev": 9})
        );
        assert_eq!(sent[3], "{}");

        assert_eq!(request_id(&json!({"command": "next", "req": "abc123"})).as_deref(), Some("abc123"));
        for bad in [json!({"command": "next"}), json!({"req": ""}), json!({"req": "a b"}), json!({"req": 7}), json!({"req": "x".repeat(25)})] {
            assert_eq!(request_id(&bad), None, "{bad}");
        }
    }

    #[test]
    fn json_shape_is_command_and_value() {
        let cases = [
            (RemoteCommand::Next, json!({"command": "next"})),
            (RemoteCommand::Prev, json!({"command": "prev"})),
            (RemoteCommand::Show(None), json!({"command": "show", "value": null})),
            (RemoteCommand::Show(Some(7)), json!({"command": "show", "value": 7})),
            (RemoteCommand::Hide, json!({"command": "hide"})),
            (RemoteCommand::Theme("Classic Dark".into()), json!({"command": "theme", "value": "Classic Dark"})),
            (RemoteCommand::Confidence(0.75), json!({"command": "confidence", "value": 0.75})),
            (RemoteCommand::OnAir(true), json!({"command": "on_air", "value": true})),
            (RemoteCommand::Blank(Some(false)), json!({"command": "blank", "value": false})),
            (RemoteCommand::Blank(None), json!({"command": "blank", "value": null})),
            (RemoteCommand::Clear(Some(true)), json!({"command": "clear", "value": true})),
            (RemoteCommand::Logo(None), json!({"command": "logo", "value": null})),
            (RemoteCommand::CueItem("a1".into()), json!({"command": "cue_item", "value": "a1"})),
            (RemoteCommand::PreviewHeard("h1".into()), json!({"command": "preview_heard", "value": "h1"})),
            (RemoteCommand::ShowHeard("h1".into()), json!({"command": "show_heard", "value": "h1"})),
            (RemoteCommand::CueSong("sda:108".into()), json!({"command": "cue_song", "value": "sda:108"})),
            (RemoteCommand::CueVerse("1:43:3:16".into()), json!({"command": "cue_verse", "value": "1:43:3:16"})),
            (RemoteCommand::SermonStart, json!({"command": "sermon_start"})),
            (RemoteCommand::SermonEnd, json!({"command": "sermon_end"})),
            (RemoteCommand::SermonResume, json!({"command": "sermon_resume"})),
        ];
        for (cmd, wire) in cases {
            assert_eq!(serde_json::to_value(&cmd).unwrap(), wire);
            assert_eq!(serde_json::from_value::<RemoteCommand>(wire).unwrap(), cmd);
        }
    }

    #[test]
    fn blank_with_no_value_toggles() {
        let bare = serde_json::from_str::<RemoteCommand>(r#"{"command":"blank"}"#).unwrap();
        assert_eq!(bare, RemoteCommand::Blank(None));
        let null = serde_json::from_str::<RemoteCommand>(r#"{"command":"blank","value":null}"#).unwrap();
        assert_eq!(null, RemoteCommand::Blank(None));
        let set = serde_json::from_str::<RemoteCommand>(r#"{"command":"blank","value":true}"#).unwrap();
        assert_eq!(set, RemoteCommand::Blank(Some(true)));
        assert!(serde_json::from_str::<RemoteCommand>(r#"{"command":"cue_item"}"#).is_err());
        assert!(serde_json::from_str::<RemoteCommand>(r#"{"command":"blank","value":"yes"}"#).is_err());
    }

    #[test]
    fn opacity_is_not_a_command() {
        // The output has no opacity control, so a client is refused, not ignored.
        let parsed = serde_json::from_str::<RemoteCommand>(r#"{"command":"opacity","value":0.5}"#);
        assert!(parsed.is_err());
    }

    /// The frontend listens for exactly these names and payloads.
    #[test]
    fn each_command_becomes_its_frontend_event() {
        let cases = [
            (RemoteCommand::Next, "remote:next", "{}"),
            (RemoteCommand::Prev, "remote:prev", "{}"),
            (RemoteCommand::Show(None), "remote:show", r#"{"preview_rev":null}"#),
            (RemoteCommand::Show(Some(7)), "remote:show", r#"{"preview_rev":7}"#),
            (RemoteCommand::Hide, "remote:hide", "{}"),
            (RemoteCommand::Theme("Dark \"Mode\"".into()), "remote:theme", r#"{"name":"Dark \"Mode\""}"#),
            (RemoteCommand::OnAir(true), "remote:on_air", r#"{"active":true}"#),
            (RemoteCommand::OnAir(false), "remote:on_air", r#"{"active":false}"#),
            (RemoteCommand::Confidence(0.75), "remote:confidence", r#"{"value":0.75}"#),
            (RemoteCommand::Blank(None), "remote:blank", r#"{"value":null}"#),
            (RemoteCommand::Blank(Some(true)), "remote:blank", r#"{"value":true}"#),
            (RemoteCommand::Blank(Some(false)), "remote:blank", r#"{"value":false}"#),
            (RemoteCommand::Clear(None), "remote:clear", r#"{"value":null}"#),
            (RemoteCommand::Clear(Some(true)), "remote:clear", r#"{"value":true}"#),
            (RemoteCommand::Logo(Some(false)), "remote:logo", r#"{"value":false}"#),
            (RemoteCommand::CueItem("a1".into()), "remote:cue_item", r#"{"id":"a1"}"#),
            (RemoteCommand::PreviewHeard("h1".into()), "remote:preview_heard", r#"{"id":"h1"}"#),
            (RemoteCommand::ShowHeard("h1".into()), "remote:show_heard", r#"{"id":"h1"}"#),
            (RemoteCommand::CueSong("sda:108".into()), "remote:cue_song", r#"{"id":"sda:108"}"#),
            (RemoteCommand::CueVerse("1:43:3:16".into()), "remote:cue_verse", r#"{"id":"1:43:3:16"}"#),
            (RemoteCommand::SermonStart, "remote:sermon_start", "{}"),
            (RemoteCommand::SermonEnd, "remote:sermon_end", "{}"),
            (RemoteCommand::SermonResume, "remote:sermon_resume", "{}"),
        ];
        for (cmd, event, payload) in cases {
            assert_eq!(cmd.event().unwrap(), (event, payload.to_string()), "{cmd:?}");
        }
    }

    /// One of each command.
    fn every_command() -> [RemoteCommand; 18] {
        [
            RemoteCommand::Next,
            RemoteCommand::Prev,
            RemoteCommand::Show(None),
            RemoteCommand::Hide,
            RemoteCommand::Theme(String::new()),
            RemoteCommand::OnAir(true),
            RemoteCommand::Confidence(0.9),
            RemoteCommand::Blank(Some(true)),
            RemoteCommand::Clear(Some(true)),
            RemoteCommand::Logo(Some(true)),
            RemoteCommand::CueItem(String::new()),
            RemoteCommand::PreviewHeard(String::new()),
            RemoteCommand::ShowHeard(String::new()),
            RemoteCommand::CueSong(String::new()),
            RemoteCommand::CueVerse(String::new()),
            RemoteCommand::SermonStart,
            RemoteCommand::SermonEnd,
            RemoteCommand::SermonResume,
        ]
    }

    /// The frontend listens for `remote:<key>` for each key of its `commands`
    /// map and reads the payload fields as `p.<field>`, so a renamed key or
    /// field on either side would drop that command silently.
    #[test]
    fn the_frontend_listens_for_every_command() {
        /// The key a line of the `commands` map starts, if it starts one.
        fn key_of(line: &str) -> Option<&str> {
            let (key, _) = line.strip_prefix("  ")?.split_once(':')?;
            let plain = !key.is_empty() && key.chars().all(|c| c.is_ascii_lowercase() || c == '_');
            plain.then_some(key)
        }
        // Built into the test, so it also runs when the binary is copied to
        // another machine, and moving the file breaks the build instead of
        // skipping. A Windows checkout may have CRLF line endings.
        let source = include_str!("../../../../src/engine/remote/commands.ts").replace("\r\n", "\n");
        let start = source.find("const commands").expect("a commands map in remote/commands.ts");
        let block = &source[start..start + source[start..].find("\n}\n").expect("its end")];
        let lines: Vec<&str> = block.lines().collect();
        let mut keys: Vec<&str> = lines.iter().filter_map(|line| key_of(line)).collect();
        keys.sort_unstable();
        let all = every_command();
        let mut events: Vec<&str> = all
            .iter()
            .map(|cmd| cmd.event().unwrap().0.strip_prefix("remote:").unwrap())
            .collect();
        events.sort_unstable();
        assert_eq!(keys, events);

        for cmd in &all {
            let (event, payload) = cmd.event().unwrap();
            let key = event.strip_prefix("remote:").unwrap();
            // A handler runs from its key's line up to the next key's line.
            let first = lines.iter().position(|line| key_of(line) == Some(key)).unwrap();
            let handler: Vec<&str> = lines[first..]
                .iter()
                .enumerate()
                .take_while(|(i, line)| *i == 0 || key_of(line).is_none())
                .map(|(_, line)| *line)
                .collect();
            let handler = handler.join("\n");
            let fields: serde_json::Map<String, serde_json::Value> =
                serde_json::from_str(&payload).unwrap();
            for field in fields.keys() {
                assert!(handler.contains(&format!("p.{field}")), "{key} never reads p.{field}");
            }
        }
    }

    #[test]
    fn confidence_is_clamped_to_unit_range() {
        assert_eq!(RemoteCommand::Confidence(5.0).event().unwrap().1, r#"{"value":1.0}"#);
        assert_eq!(RemoteCommand::Confidence(-2.0).event().unwrap().1, r#"{"value":0.0}"#);
    }

    #[test]
    fn a_non_finite_confidence_is_refused() {
        assert!(RemoteCommand::Confidence(f32::NAN).event().is_err());
        assert!(RemoteCommand::Confidence(f32::INFINITY).event().is_err());
        assert!(RemoteCommand::Confidence(f32::NEG_INFINITY).event().is_err());
    }

    struct Failing;
    impl CommandSink for Failing {
        fn emit(&self, _: &str, _: &str, _: Source) -> Result<(), CommandError> {
            Err(CommandError::Server("test error".into()))
        }
    }

    #[test]
    fn a_sink_error_reaches_the_caller() {
        let err = Failing.send(&RemoteCommand::Next, Source::Api).unwrap_err();
        assert!(err.to_string().contains("test error"));
    }

    #[test]
    fn the_preacher_may_only_step_unless_the_policy_says_more() {
        let none = Policy::default();
        let heard = Policy { preacher_heard: true, preacher_blank: false };
        let blank = Policy { preacher_heard: false, preacher_blank: true };
        let id = || "h1".to_string();
        let preacher = |policy, cmd: RemoteCommand| allowed(Role::Preacher, policy, &cmd);
        for policy in [none, heard, blank] {
            assert!(preacher(policy, RemoteCommand::Next));
            assert!(preacher(policy, RemoteCommand::Prev));
            assert!(!preacher(policy, RemoteCommand::Show(None)));
            assert!(!preacher(policy, RemoteCommand::Hide));
            assert!(!preacher(policy, RemoteCommand::Theme("x".into())));
            assert!(!preacher(policy, RemoteCommand::Confidence(0.5)));
            assert!(!preacher(policy, RemoteCommand::OnAir(true)));
            assert!(!preacher(policy, RemoteCommand::Clear(Some(true))));
            assert!(!preacher(policy, RemoteCommand::Logo(None)));
            assert!(!preacher(policy, RemoteCommand::CueItem(id())));
            assert!(!preacher(policy, RemoteCommand::PreviewHeard(id())));
            assert!(!preacher(policy, RemoteCommand::CueSong("sda:1".into())));
            assert!(!preacher(policy, RemoteCommand::CueVerse("1:43:3:16".into())));
            assert!(!preacher(policy, RemoteCommand::SermonStart));
            assert!(!preacher(policy, RemoteCommand::SermonEnd));
            assert!(!preacher(policy, RemoteCommand::SermonResume));
        }
        assert!(!preacher(none, RemoteCommand::ShowHeard(id())));
        assert!(!preacher(blank, RemoteCommand::ShowHeard(id())));
        assert!(preacher(heard, RemoteCommand::ShowHeard(id())));
        assert!(!preacher(none, RemoteCommand::Blank(None)));
        assert!(!preacher(heard, RemoteCommand::Blank(Some(true))));
        assert!(preacher(blank, RemoteCommand::Blank(None)));
        assert!(preacher(blank, RemoteCommand::Blank(Some(false))));
    }

    #[test]
    fn the_operator_may_send_everything() {
        for cmd in every_command() {
            assert!(allowed(Role::Operator, Policy::default(), &cmd), "{cmd:?}");
        }
    }

    #[test]
    fn roles_parse_from_their_header_words() {
        assert_eq!(Role::parse("preacher"), Some(Role::Preacher));
        assert_eq!(Role::parse("operator"), Some(Role::Operator));
        assert_eq!(Role::parse("Operator"), None);
        for role in Role::BOTH {
            assert_eq!(Role::parse(role.as_str()), Some(role));
            assert_eq!(serde_json::to_value(role).unwrap(), role.as_str());
        }
        assert_eq!(Role::BOTH, [Role::Preacher, Role::Operator]);
        assert_eq!(Role::BOTH.map(Role::other), [Role::Operator, Role::Preacher]);
        assert_eq!(Role::BOTH.map(Role::source), [Source::Preacher, Source::Operator]);
    }

    /// The frontend and the log name a source by the same word.
    #[test]
    fn every_source_has_its_own_word() {
        let words = [Source::Preacher, Source::Operator, Source::Api, Source::Pad].map(|source| {
            assert_eq!(serde_json::to_value(source).unwrap(), source.as_str());
            source.as_str()
        });
        assert_eq!(words, ["preacher", "operator", "api", "pad"]);
    }
}
