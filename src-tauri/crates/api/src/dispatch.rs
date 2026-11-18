use crate::command::RemoteCommand;
use crate::error::CommandError;

/// How commands reach the application.
///
/// Frontend-bound commands go through `emit_event`, which emits a Tauri event.
/// These are queue navigation, theme, opacity and on-air. Backend-bound
/// commands go through `invoke_backend`. These show or hide the broadcast
/// windows and set the confidence threshold.
///
/// The trait keeps `hark-api` free of a `tauri` dependency, the same way
/// `hark-stt` and `hark-detection` avoid it.
pub trait CommandSink: Send + Sync {
    fn emit_event(&self, event: &str, payload: &str) -> Result<(), CommandError>;
    fn invoke_backend(&self, action: &str, args: &str) -> Result<(), CommandError>;
}

/// Routes each `RemoteCommand` variant to a sink method.
///
/// `Next`, `Prev`, `Theme`, `Opacity` and `OnAir` go to `emit_event`.
/// `Show`, `Hide` and `Confidence` go to `invoke_backend`.
pub struct CommandDispatcher;

/// A 0 to 1 control value from OSC or HTTP. OSC already clamps in
/// `coerce_f32_normalized`, but HTTP sends the number as given.
fn unit(value: f32) -> Result<f32, CommandError> {
    if value.is_finite() {
        Ok(value.clamp(0.0, 1.0))
    } else {
        Err(CommandError::OutOfRange {
            value,
            min: 0.0,
            max: 1.0,
        })
    }
}

impl CommandDispatcher {
    pub fn dispatch(
        cmd: &RemoteCommand,
        sink: &dyn CommandSink,
    ) -> Result<(), CommandError> {
        match cmd {
            RemoteCommand::Next => sink.emit_event("remote:next", "{}"),
            RemoteCommand::Prev => sink.emit_event("remote:prev", "{}"),
            RemoteCommand::Theme(name) => {
                let payload = serde_json::json!({ "name": name }).to_string();
                sink.emit_event("remote:theme", &payload)
            }
            RemoteCommand::Opacity(val) => {
                let payload = serde_json::json!({ "value": unit(*val)? }).to_string();
                sink.emit_event("remote:opacity", &payload)
            }
            RemoteCommand::OnAir(active) => {
                let payload = serde_json::json!({ "active": active }).to_string();
                sink.emit_event("remote:on_air", &payload)
            }
            RemoteCommand::Show => sink.invoke_backend("show_broadcast", "{}"),
            RemoteCommand::Hide => sink.invoke_backend("hide_broadcast", "{}"),
            RemoteCommand::Confidence(val) => {
                let payload = serde_json::json!({ "value": unit(*val)? }).to_string();
                sink.invoke_backend("set_confidence", &payload)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Mock sink that records every call so tests can assert on them.
    struct MockSink {
        events: Mutex<Vec<(String, String)>>,
        backend_calls: Mutex<Vec<(String, String)>>,
    }

    impl MockSink {
        fn new() -> Self {
            Self {
                events: Mutex::new(Vec::new()),
                backend_calls: Mutex::new(Vec::new()),
            }
        }

        fn event_count(&self) -> usize {
            self.events.lock().unwrap().len()
        }

        fn backend_count(&self) -> usize {
            self.backend_calls.lock().unwrap().len()
        }

        fn last_event(&self) -> (String, String) {
            self.events.lock().unwrap().last().unwrap().clone()
        }

        fn last_backend(&self) -> (String, String) {
            self.backend_calls.lock().unwrap().last().unwrap().clone()
        }
    }

    impl CommandSink for MockSink {
        fn emit_event(&self, event: &str, payload: &str) -> Result<(), CommandError> {
            self.events
                .lock()
                .unwrap()
                .push((event.to_string(), payload.to_string()));
            Ok(())
        }

        fn invoke_backend(&self, action: &str, args: &str) -> Result<(), CommandError> {
            self.backend_calls
                .lock()
                .unwrap()
                .push((action.to_string(), args.to_string()));
            Ok(())
        }
    }

    /// Sink that always fails, for testing error propagation.
    struct ErrorSink;

    impl CommandSink for ErrorSink {
        fn emit_event(&self, _event: &str, _payload: &str) -> Result<(), CommandError> {
            Err(CommandError::DispatchFailed("test error".into()))
        }

        fn invoke_backend(&self, _action: &str, _args: &str) -> Result<(), CommandError> {
            Err(CommandError::DispatchFailed("test error".into()))
        }
    }

    // --- Frontend-bound command tests ---

    #[test]
    fn dispatch_next_emits_event() {
        let sink = MockSink::new();
        CommandDispatcher::dispatch(&RemoteCommand::Next, &sink).unwrap();
        assert_eq!(sink.event_count(), 1);
        assert_eq!(sink.backend_count(), 0);
        assert_eq!(sink.last_event().0, "remote:next");
    }

    #[test]
    fn dispatch_prev_emits_event() {
        let sink = MockSink::new();
        CommandDispatcher::dispatch(&RemoteCommand::Prev, &sink).unwrap();
        assert_eq!(sink.event_count(), 1);
        assert_eq!(sink.backend_count(), 0);
        assert_eq!(sink.last_event().0, "remote:prev");
    }

    #[test]
    fn dispatch_theme_emits_event_with_name() {
        let sink = MockSink::new();
        CommandDispatcher::dispatch(&RemoteCommand::Theme("Dark Mode".into()), &sink).unwrap();
        assert_eq!(sink.event_count(), 1);
        assert_eq!(sink.backend_count(), 0);
        let (event, payload) = sink.last_event();
        assert_eq!(event, "remote:theme");
        assert!(payload.contains("Dark Mode"));
    }

    #[test]
    fn dispatch_opacity_emits_event_with_value() {
        let sink = MockSink::new();
        CommandDispatcher::dispatch(&RemoteCommand::Opacity(0.75), &sink).unwrap();
        assert_eq!(sink.event_count(), 1);
        assert_eq!(sink.backend_count(), 0);
        let (event, payload) = sink.last_event();
        assert_eq!(event, "remote:opacity");
        assert!(payload.contains("0.75"));
    }

    #[test]
    fn dispatch_on_air_emits_event_with_active() {
        let sink = MockSink::new();
        CommandDispatcher::dispatch(&RemoteCommand::OnAir(true), &sink).unwrap();
        assert_eq!(sink.event_count(), 1);
        assert_eq!(sink.backend_count(), 0);
        let (event, payload) = sink.last_event();
        assert_eq!(event, "remote:on_air");
        assert!(payload.contains("true"));
    }

    // --- Backend-bound command tests ---

    #[test]
    fn dispatch_show_invokes_backend() {
        let sink = MockSink::new();
        CommandDispatcher::dispatch(&RemoteCommand::Show, &sink).unwrap();
        assert_eq!(sink.backend_count(), 1);
        assert_eq!(sink.event_count(), 0);
        assert_eq!(sink.last_backend().0, "show_broadcast");
    }

    #[test]
    fn dispatch_hide_invokes_backend() {
        let sink = MockSink::new();
        CommandDispatcher::dispatch(&RemoteCommand::Hide, &sink).unwrap();
        assert_eq!(sink.backend_count(), 1);
        assert_eq!(sink.event_count(), 0);
        assert_eq!(sink.last_backend().0, "hide_broadcast");
    }

    #[test]
    fn dispatch_confidence_invokes_backend_with_value() {
        let sink = MockSink::new();
        CommandDispatcher::dispatch(&RemoteCommand::Confidence(0.75), &sink).unwrap();
        assert_eq!(sink.backend_count(), 1);
        assert_eq!(sink.event_count(), 0);
        let (action, args) = sink.last_backend();
        assert_eq!(action, "set_confidence");
        assert!(args.contains("0.75"));
    }

    #[test]
    fn dispatch_confidence_clamps_to_unit_range() {
        let sink = MockSink::new();
        CommandDispatcher::dispatch(&RemoteCommand::Confidence(5.0), &sink).unwrap();
        assert_eq!(sink.last_backend().1, r#"{"value":1.0}"#);
        CommandDispatcher::dispatch(&RemoteCommand::Confidence(-2.0), &sink).unwrap();
        assert_eq!(sink.last_backend().1, r#"{"value":0.0}"#);
    }

    #[test]
    fn dispatch_rejects_a_non_finite_value() {
        let sink = MockSink::new();
        assert!(CommandDispatcher::dispatch(&RemoteCommand::Confidence(f32::NAN), &sink).is_err());
        assert!(
            CommandDispatcher::dispatch(&RemoteCommand::Opacity(f32::INFINITY), &sink).is_err()
        );
        assert_eq!(sink.backend_count() + sink.event_count(), 0);
    }

    // --- Routing exclusivity tests ---

    #[test]
    fn frontend_commands_never_invoke_backend() {
        let frontend_cmds = vec![
            RemoteCommand::Next,
            RemoteCommand::Prev,
            RemoteCommand::Theme("test".into()),
            RemoteCommand::Opacity(0.5),
            RemoteCommand::OnAir(false),
        ];

        for cmd in &frontend_cmds {
            let sink = MockSink::new();
            CommandDispatcher::dispatch(cmd, &sink).unwrap();
            assert_eq!(
                sink.backend_count(),
                0,
                "{cmd} should not call invoke_backend"
            );
            assert_eq!(sink.event_count(), 1, "{cmd} should call emit_event once");
        }
    }

    #[test]
    fn backend_commands_never_emit_events() {
        let backend_cmds = vec![
            RemoteCommand::Show,
            RemoteCommand::Hide,
            RemoteCommand::Confidence(0.5),
        ];

        for cmd in &backend_cmds {
            let sink = MockSink::new();
            CommandDispatcher::dispatch(cmd, &sink).unwrap();
            assert_eq!(sink.event_count(), 0, "{cmd} should not call emit_event");
            assert_eq!(
                sink.backend_count(),
                1,
                "{cmd} should call invoke_backend once"
            );
        }
    }

    // --- Error propagation tests ---

    #[test]
    fn emit_event_error_propagates() {
        let sink = ErrorSink;
        let result = CommandDispatcher::dispatch(&RemoteCommand::Next, &sink);
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(err.to_string().contains("test error"));
    }

    #[test]
    fn invoke_backend_error_propagates() {
        let sink = ErrorSink;
        let result = CommandDispatcher::dispatch(&RemoteCommand::Show, &sink);
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(err.to_string().contains("test error"));
    }
}
