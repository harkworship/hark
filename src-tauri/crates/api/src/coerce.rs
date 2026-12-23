use rosc::OscType;

use crate::command::RemoteCommand;
use crate::error::CommandError;

/// Coerce an OSC argument to a boolean value.
///
/// Controllers disagree on types, so this accepts:
/// - `Bool(b)` as is.
/// - `Int(0)` as false and `Int(1)` as true. Other ints are rejected.
/// - `Float(f)` as true when it is at least 0.5.
/// - `String(s)` as true for "true", "1" or "on" and false for "false", "0" or "off".
pub fn coerce_bool(arg: &OscType) -> Result<bool, CommandError> {
    match arg {
        OscType::Bool(b) => Ok(*b),
        OscType::Int(0) => Ok(false),
        OscType::Int(1) => Ok(true),
        OscType::Int(i) => Err(CommandError::TypeCoercion {
            expected: "bool".into(),
            got: format!("Int({i})"),
        }),
        OscType::Float(f) => Ok(*f >= 0.5),
        OscType::String(s) => match s.to_lowercase().as_str() {
            "true" | "1" | "on" => Ok(true),
            "false" | "0" | "off" => Ok(false),
            _ => Err(CommandError::TypeCoercion {
                expected: "bool".into(),
                got: format!("String(\"{s}\")"),
            }),
        },
        other => Err(CommandError::TypeCoercion {
            expected: "bool".into(),
            got: format!("{other:?}"),
        }),
    }
}

/// Coerce an OSC argument to a normalized f32 in [0.0, 1.0].
///
/// Controllers disagree on types, so this accepts:
/// - `Float(f)`, clamped to [0.0, 1.0].
/// - `Double(d)`, cast to f32 and clamped.
/// - `Int(i)`. Values above 1 are a percentage, i / 100.0. 0 and 1 are taken as is.
/// - `Long(l)`, handled like `Int`.
pub fn coerce_f32_normalized(arg: &OscType) -> Result<f32, CommandError> {
    match arg {
        OscType::Float(f) => Ok(f.clamp(0.0, 1.0)),
        #[expect(clippy::cast_possible_truncation, reason = "OSC double values are small control values that fit in f32")]
        OscType::Double(d) => Ok((*d as f32).clamp(0.0, 1.0)),
        #[expect(clippy::cast_precision_loss, reason = "OSC int values are small control values that fit in f32")]
        OscType::Int(i) => {
            let val = if *i > 1 {
                *i as f32 / 100.0
            } else {
                *i as f32
            };
            Ok(val.clamp(0.0, 1.0))
        }
        #[expect(clippy::cast_precision_loss, reason = "OSC long values are small control values that fit in f32")]
        OscType::Long(l) => {
            let val = if *l > 1 {
                *l as f32 / 100.0
            } else {
                *l as f32
            };
            Ok(val.clamp(0.0, 1.0))
        }
        other => Err(CommandError::TypeCoercion {
            expected: "float (0.0-1.0)".into(),
            got: format!("{other:?}"),
        }),
    }
}

/// Coerce an OSC argument to a String.
///
/// Takes a String as is and formats Int and Float as strings.
pub fn coerce_string(arg: &OscType) -> Result<String, CommandError> {
    match arg {
        OscType::String(s) => Ok(s.clone()),
        OscType::Int(i) => Ok(i.to_string()),
        OscType::Float(f) => Ok(f.to_string()),
        other => Err(CommandError::TypeCoercion {
            expected: "string".into(),
            got: format!("{other:?}"),
        }),
    }
}

/// Whether this is a button coming up. Pads send 1 for the press and 0 when the finger
/// lifts, so without this one press would move the room twice.
pub fn is_release(address: &str, args: &[OscType]) -> bool {
    let is_button = matches!(address, "/hark/next" | "/hark/prev" | "/hark/show" | "/hark/hide");
    is_button
        && match args.first() {
            Some(OscType::Bool(down)) => !down,
            Some(OscType::Int(value)) => *value == 0,
            Some(OscType::Long(value)) => *value == 0,
            Some(OscType::Float(value)) => *value == 0.0,
            Some(OscType::Double(value)) => *value == 0.0,
            _ => false,
        }
}

/// Parse an OSC address + arguments into a `RemoteCommand`.
///
/// Handles all 8 Hark OSC addresses:
/// - `/hark/next`, `/hark/prev`, `/hark/show` and `/hark/hide` take no arguments.
/// - `/hark/blank` toggles Blank with no argument, and sets it with a bool.
/// - `/hark/theme` takes a string.
/// - `/hark/confidence` takes a float, normalized to [0.0, 1.0].
/// - `/hark/on_air` takes a bool.
pub fn parse_osc(address: &str, args: &[OscType]) -> Result<RemoteCommand, CommandError> {
    match address {
        "/hark/next" => Ok(RemoteCommand::Next),
        "/hark/prev" => Ok(RemoteCommand::Prev),
        "/hark/show" => Ok(RemoteCommand::Show(None)),
        "/hark/hide" => Ok(RemoteCommand::Hide),
        "/hark/blank" => Ok(RemoteCommand::Blank(args.first().map(coerce_bool).transpose()?)),
        "/hark/theme" => {
            let arg = args.first().ok_or_else(|| CommandError::MissingArgument {
                address: address.into(),
            })?;
            let name = coerce_string(arg)?;
            Ok(RemoteCommand::Theme(name))
        }
        "/hark/confidence" => {
            let arg = args.first().ok_or_else(|| CommandError::MissingArgument {
                address: address.into(),
            })?;
            let val = coerce_f32_normalized(arg)?;
            Ok(RemoteCommand::Confidence(val))
        }
        "/hark/on_air" => {
            let arg = args.first().ok_or_else(|| CommandError::MissingArgument {
                address: address.into(),
            })?;
            let val = coerce_bool(arg)?;
            Ok(RemoteCommand::OnAir(val))
        }
        _ => Err(CommandError::UnknownAddress(address.into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rosc::OscType;

    // --- coerce_bool tests ---

    #[test]
    fn coerce_bool_from_true() {
        assert!(coerce_bool(&OscType::Bool(true)).unwrap());
    }

    #[test]
    fn coerce_bool_from_false() {
        assert!(!coerce_bool(&OscType::Bool(false)).unwrap());
    }

    #[test]
    fn coerce_bool_from_int_1() {
        assert!(coerce_bool(&OscType::Int(1)).unwrap());
    }

    #[test]
    fn coerce_bool_from_int_0() {
        assert!(!coerce_bool(&OscType::Int(0)).unwrap());
    }

    #[test]
    fn coerce_bool_from_int_42_errors() {
        assert!(coerce_bool(&OscType::Int(42)).is_err());
    }

    #[test]
    fn coerce_bool_from_float_1_0() {
        assert!(coerce_bool(&OscType::Float(1.0)).unwrap());
    }

    #[test]
    fn coerce_bool_from_float_0_0() {
        assert!(!coerce_bool(&OscType::Float(0.0)).unwrap());
    }

    #[test]
    fn coerce_bool_from_float_0_7() {
        assert!(coerce_bool(&OscType::Float(0.7)).unwrap());
    }

    #[test]
    fn coerce_bool_from_string_true() {
        assert!(coerce_bool(&OscType::String("true".into())).unwrap());
    }

    #[test]
    fn coerce_bool_from_string_false() {
        assert!(!coerce_bool(&OscType::String("false".into())).unwrap());
    }

    #[test]
    fn coerce_bool_from_string_on() {
        assert!(coerce_bool(&OscType::String("on".into())).unwrap());
    }

    #[test]
    fn coerce_bool_from_string_off() {
        assert!(!coerce_bool(&OscType::String("off".into())).unwrap());
    }

    // --- coerce_f32_normalized tests ---

    #[test]
    fn coerce_f32_from_float() {
        assert_eq!(coerce_f32_normalized(&OscType::Float(0.75)).unwrap(), 0.75);
    }

    #[test]
    fn coerce_f32_from_int_percent() {
        assert_eq!(coerce_f32_normalized(&OscType::Int(75)).unwrap(), 0.75);
    }

    #[test]
    fn coerce_f32_from_int_0() {
        assert_eq!(coerce_f32_normalized(&OscType::Int(0)).unwrap(), 0.0);
    }

    #[test]
    fn coerce_f32_from_int_1_literal() {
        assert_eq!(coerce_f32_normalized(&OscType::Int(1)).unwrap(), 1.0);
    }

    #[test]
    fn coerce_f32_from_double() {
        let result = coerce_f32_normalized(&OscType::Double(0.8)).unwrap();
        assert!((result - 0.8).abs() < 0.001);
    }

    #[test]
    fn coerce_f32_clamps_high() {
        assert_eq!(coerce_f32_normalized(&OscType::Float(1.5)).unwrap(), 1.0);
    }

    #[test]
    fn coerce_f32_clamps_low() {
        assert_eq!(coerce_f32_normalized(&OscType::Float(-0.5)).unwrap(), 0.0);
    }

    // --- coerce_string tests ---

    #[test]
    fn coerce_string_from_string() {
        assert_eq!(
            coerce_string(&OscType::String("Dark".into())).unwrap(),
            "Dark"
        );
    }

    #[test]
    fn coerce_string_from_int() {
        assert_eq!(coerce_string(&OscType::Int(2)).unwrap(), "2");
    }

    // --- parse_osc tests ---

    #[test]
    fn parse_osc_next() {
        assert_eq!(parse_osc("/hark/next", &[]).unwrap(), RemoteCommand::Next);
    }

    #[test]
    fn parse_osc_prev() {
        assert_eq!(parse_osc("/hark/prev", &[]).unwrap(), RemoteCommand::Prev);
    }

    #[test]
    fn parse_osc_show() {
        assert_eq!(parse_osc("/hark/show", &[]).unwrap(), RemoteCommand::Show(None));
    }

    #[test]
    fn parse_osc_hide() {
        assert_eq!(parse_osc("/hark/hide", &[]).unwrap(), RemoteCommand::Hide);
    }

    #[test]
    fn parse_osc_blank_toggles_without_an_argument_and_sets_with_one() {
        assert_eq!(parse_osc("/hark/blank", &[]).unwrap(), RemoteCommand::Blank(None));
        assert_eq!(
            parse_osc("/hark/blank", &[OscType::Bool(true)]).unwrap(),
            RemoteCommand::Blank(Some(true))
        );
        assert_eq!(
            parse_osc("/hark/blank", &[OscType::Int(0)]).unwrap(),
            RemoteCommand::Blank(Some(false))
        );
        assert_eq!(
            parse_osc("/hark/blank", &[OscType::Float(0.9)]).unwrap(),
            RemoteCommand::Blank(Some(true))
        );
        assert!(parse_osc("/hark/blank", &[OscType::Int(7)]).is_err());
    }

    #[test]
    fn parse_osc_theme() {
        assert_eq!(
            parse_osc("/hark/theme", &[OscType::String("Minimal".into())]).unwrap(),
            RemoteCommand::Theme("Minimal".into())
        );
    }

    #[test]
    fn parse_osc_confidence_from_int_percent() {
        let result = parse_osc("/hark/confidence", &[OscType::Int(80)]).unwrap();
        assert_eq!(result, RemoteCommand::Confidence(0.8));
    }

    #[test]
    fn parse_osc_on_air_from_int() {
        assert_eq!(
            parse_osc("/hark/on_air", &[OscType::Int(1)]).unwrap(),
            RemoteCommand::OnAir(true)
        );
    }

    #[test]
    fn parse_osc_unknown_address_errors() {
        let result = parse_osc("/hark/unknown", &[]);
        assert!(result.is_err());
        assert!(result.unwrap_err().to_string().contains("Unknown OSC address"));
    }

    #[test]
    fn parse_osc_opacity_is_unknown() {
        assert!(matches!(
            parse_osc("/hark/opacity", &[OscType::Float(0.5)]),
            Err(CommandError::UnknownAddress(_))
        ));
    }

    #[test]
    fn parse_osc_theme_missing_arg_errors() {
        let result = parse_osc("/hark/theme", &[]);
        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Missing argument"));
    }

    #[test]
    fn parse_osc_on_air_missing_arg_errors() {
        let result = parse_osc("/hark/on_air", &[]);
        assert!(result.is_err());
    }

    #[test]
    fn parse_osc_confidence_missing_arg_errors() {
        let result = parse_osc("/hark/confidence", &[]);
        assert!(result.is_err());
    }

    // --- Cross-controller scenario tests ---

    #[test]
    fn parse_osc_on_air_from_float() {
        // TouchOSC sends Float for toggles
        assert_eq!(
            parse_osc("/hark/on_air", &[OscType::Float(1.0)]).unwrap(),
            RemoteCommand::OnAir(true)
        );
        assert_eq!(
            parse_osc("/hark/on_air", &[OscType::Float(0.0)]).unwrap(),
            RemoteCommand::OnAir(false)
        );
    }

    #[test]
    fn parse_osc_on_air_from_string() {
        // Some controllers send String "true"/"false"
        assert_eq!(
            parse_osc("/hark/on_air", &[OscType::String("on".into())]).unwrap(),
            RemoteCommand::OnAir(true)
        );
    }
}
