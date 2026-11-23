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
    fn emit(&self, event: &str, payload: &str) -> Result<(), CommandError>;

    /// Emit `command` as its frontend event.
    ///
    /// # Errors
    ///
    /// The command is invalid or the sink failed to emit.
    fn send(&self, command: &RemoteCommand) -> Result<(), CommandError> {
        let (event, payload) = command.event()?;
        // Show, Hide and On air put something on screen or take it off, so
        // they go to info. The rest go to debug for how often they arrive: a
        // fader sends about 50 a second and a song can take hundreds of next
        // presses, which would rotate the service's errors out of the small
        // log file.
        let changes_room = match command {
            RemoteCommand::Show | RemoteCommand::Hide | RemoteCommand::OnAir(_) => true,
            RemoteCommand::Next
            | RemoteCommand::Prev
            | RemoteCommand::Theme(_)
            | RemoteCommand::Confidence(_) => false,
        };
        if changes_room {
            log::info!("Remote control: {event}");
        } else {
            log::debug!("Remote control: {event}");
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
            Err(CommandError::DispatchFailed("test error".into()))
        }
    }

    #[test]
    fn a_sink_error_reaches_the_caller() {
        let err = Failing.send(&RemoteCommand::Next).unwrap_err();
        assert!(err.to_string().contains("test error"));
    }
}
