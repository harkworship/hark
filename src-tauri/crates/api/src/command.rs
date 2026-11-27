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
    Show,
    Hide,
    Theme(String),
    Confidence(f32),
    OnAir(bool),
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
            Self::Show => ("remote:show", "{}".into()),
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
        })
    }
}

/// Where remote commands go. The app emits them as Tauri events; this keeps
/// `hark-api` free of a `tauri` dependency, the same way `hark-stt` and
/// `hark-detection` avoid it.
pub trait CommandSink: Send + Sync {
    /// Send one frontend event, with its payload as JSON.
    ///
    /// # Errors
    ///
    /// The sink couldn't deliver the event.
    fn emit(&self, event: &str, payload: &str) -> Result<(), CommandError>;

    /// Emit `command` as its frontend event.
    ///
    /// # Errors
    ///
    /// The command is invalid or the sink failed to emit.
    fn send(&self, command: &RemoteCommand) -> Result<(), CommandError> {
        let (event, payload) = command.event()?;
        // Next, Prev and Confidence go to debug for how often they arrive: a
        // fader sends about 50 a second and a song can take hundreds of next
        // presses, which would rotate the service's errors out of the small
        // log file. The rest are rare and change what the room sees.
        let frequent = match command {
            RemoteCommand::Next | RemoteCommand::Prev | RemoteCommand::Confidence(_) => true,
            RemoteCommand::Show
            | RemoteCommand::Hide
            | RemoteCommand::OnAir(_)
            | RemoteCommand::Theme(_) => false,
        };
        if frequent {
            log::debug!("Remote control: {command:?}");
        } else {
            log::info!("Remote control: {command:?}");
        }
        self.emit(event, &payload)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn json_shape_is_command_and_value() {
        let cases = [
            (RemoteCommand::Next, json!({"command": "next"})),
            (RemoteCommand::Prev, json!({"command": "prev"})),
            (RemoteCommand::Show, json!({"command": "show"})),
            (RemoteCommand::Hide, json!({"command": "hide"})),
            (RemoteCommand::Theme("Classic Dark".into()), json!({"command": "theme", "value": "Classic Dark"})),
            (RemoteCommand::Confidence(0.75), json!({"command": "confidence", "value": 0.75})),
            (RemoteCommand::OnAir(true), json!({"command": "on_air", "value": true})),
        ];
        for (cmd, wire) in cases {
            assert_eq!(serde_json::to_value(&cmd).unwrap(), wire);
            assert_eq!(serde_json::from_value::<RemoteCommand>(wire).unwrap(), cmd);
        }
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
            (RemoteCommand::Show, "remote:show", "{}"),
            (RemoteCommand::Hide, "remote:hide", "{}"),
            (RemoteCommand::Theme("Dark \"Mode\"".into()), "remote:theme", r#"{"name":"Dark \"Mode\""}"#),
            (RemoteCommand::OnAir(true), "remote:on_air", r#"{"active":true}"#),
            (RemoteCommand::Confidence(0.75), "remote:confidence", r#"{"value":0.75}"#),
        ];
        for (cmd, event, payload) in cases {
            assert_eq!(cmd.event().unwrap(), (event, payload.to_string()), "{cmd:?}");
        }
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
        let source = include_str!("../../../../src/engine/remote.ts").replace("\r\n", "\n");
        let start = source.find("const commands").expect("a commands map in remote.ts");
        let block = &source[start..start + source[start..].find("\n}\n").expect("its end")];
        let lines: Vec<&str> = block.lines().collect();
        let mut keys: Vec<&str> = lines.iter().filter_map(|line| key_of(line)).collect();
        keys.sort_unstable();
        let all = [
            RemoteCommand::Next,
            RemoteCommand::Prev,
            RemoteCommand::Show,
            RemoteCommand::Hide,
            RemoteCommand::Theme(String::new()),
            RemoteCommand::OnAir(true),
            RemoteCommand::Confidence(0.9),
        ];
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
    }

    struct Failing;
    impl CommandSink for Failing {
        fn emit(&self, _: &str, _: &str) -> Result<(), CommandError> {
            Err(CommandError::Server("test error".into()))
        }
    }

    #[test]
    fn a_sink_error_reaches_the_caller() {
        let err = Failing.send(&RemoteCommand::Next).unwrap_err();
        assert!(err.to_string().contains("test error"));
    }
}
