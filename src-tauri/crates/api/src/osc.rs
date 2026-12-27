use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rosc::{OscPacket, OscMessage};

use crate::coerce::{is_release, parse_osc};
use crate::command::{CommandSink, Source};
use crate::error::CommandError;

/// How long the listener sleeps in `recv` before it checks whether it should
/// stop. `stop` wakes it with an empty packet, so this is only a fallback for
/// a wake that never arrives.
const WAKE_FALLBACK: Duration = Duration::from_secs(1);
/// Far longer in tests, so a stop that only the fallback ended can't pass for one a
/// packet ended, however busy the machine is.
const READ_TIMEOUT: Duration = if cfg!(test) { Duration::from_secs(20) } else { WAKE_FALLBACK };
/// How deep bundles may nest. Real controllers send one level, so this only
/// stops a crafted packet from recursing until the stack is gone.
const MAX_BUNDLE_DEPTH: usize = 8;
/// A stop slower than this most likely means the wake never arrived, or the
/// command in hand was slow. Half the fallback, so a busy laptop's slow but
/// delivered wake doesn't trip it.
const WAKE_LOST: Duration = Duration::from_millis(500);
/// How long the listener waits after a failed read before it reads again.
const AFTER_FAILURE: Duration = Duration::from_millis(100);

/// Configuration for the OSC listener.
#[derive(Debug, Clone)]
pub struct OscConfig {
    pub port: u16,
    pub host: String,
}

impl Default for OscConfig {
    fn default() -> Self {
        Self {
            port: 8000,
            host: "0.0.0.0".into(),
        }
    }
}

/// Handle to a running OSC listener. Dropping or calling `stop()` shuts it down.
pub struct OscHandle {
    active: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
    /// Where an empty packet reaches the listener, to wake it on stop.
    wake: SocketAddr,
}

impl OscHandle {
    /// Signal the listener to stop and wait for the thread to finish.
    pub fn stop(&mut self) {
        self.active.store(false, Ordering::SeqCst);
        if let Some(handle) = self.thread.take() {
            // Send from the wake address itself, so the packet never leaves
            // this computer. If that address is gone (the laptop changed
            // networks), the bind fails and the fallback below ends the thread.
            let mut from = self.wake;
            from.set_port(0);
            // Nonblocking, so a full send buffer can't hold up the switch. If
            // the wake is lost, the read timeout still ends the thread, a
            // second later. Either way of losing it is worth one warn per stop.
            let sent = UdpSocket::bind(from).and_then(|socket| {
                socket.set_nonblocking(true)?;
                socket.send_to(&[], self.wake)
            });
            // Timed from the send. It includes finishing the command in hand.
            let started = Instant::now();
            let _ = handle.join();
            if let Some(note) = wake_note(self.wake, &sent, started.elapsed()) {
                log::warn!("{note}");
            }
        }
    }
}

impl Drop for OscHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Run the commands in each packet until `active` clears. `pause` waits a moment after
/// a failed read, so a broken socket isn't asked again at a full core's speed.
fn listen<S: CommandSink>(
    active: &AtomicBool,
    sink: &S,
    mut receive: impl FnMut(&mut [u8]) -> std::io::Result<usize>,
    pause: impl Fn(),
) {
    let mut buf = [0u8; 4096];

    while active.load(Ordering::SeqCst) {
        let received = receive(&mut buf);
        // A packet that lands as remote is turned off must not run.
        if !active.load(Ordering::SeqCst) {
            break;
        }
        let size = match received {
            Ok(size) => size,
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock
                || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(e) => {
                log::debug!("OSC recv error: {e}");
                pause();
                continue;
            }
        };

        let packet = match rosc::decoder::decode_udp(&buf[..size]) {
            Ok((_rest, packet)) => packet,
            Err(e) => {
                log::debug!("OSC decode error: {e:?}");
                continue;
            }
        };

        handle_packet(&packet, sink, active, 0);
    }
}

/// What a stop logs about its wake, if anything. A slow stop can also be a
/// command the frontend was slow to take, so the note says both.
fn wake_note(wake: SocketAddr, sent: &std::io::Result<usize>, took: Duration) -> Option<String> {
    match sent {
        Err(e) => Some(format!("OSC wake to {wake} failed: {e}")),
        Ok(_) if took > WAKE_LOST => Some(format!(
            "OSC listener took {} ms to stop. The wake to {wake} was lost, or the last \
             command was slow",
            took.as_millis()
        )),
        Ok(_) => None,
    }
}

/// Result of attempting to start the OSC listener.
pub struct OscStartResult {
    pub handle: OscHandle,
    pub bound_port: u16,
}

/// Start the OSC UDP listener on a dedicated thread.
///
/// The listener binds to `config.host:config.port`, reads incoming UDP packets,
/// decodes OSC messages, parses them into `RemoteCommand` via `parse_osc`,
/// and sends each one to the provided `CommandSink`.
///
/// Returns a handle that can be used to stop the listener, plus the actual bound port.
///
/// # Errors
///
/// Returns `CommandError::Server` if the UDP socket cannot bind.
#[expect(clippy::needless_pass_by_value, reason = "OscConfig is consumed to move fields into the spawned thread")]
pub fn start_osc_listener<S>(config: OscConfig, sink: Arc<S>) -> Result<OscStartResult, CommandError>
where
    S: CommandSink + 'static,
{
    let bind_addr = format!("{}:{}", config.host, config.port);

    let socket = UdpSocket::bind(&bind_addr)
        .map_err(|e| CommandError::no_server(format_args!("OSC can't listen on {bind_addr}: {e}")))?;

    let local = socket
        .local_addr()
        .map_err(|e| CommandError::no_server(format_args!("OSC can't read its address: {e}")))?;
    let bound_port = local.port();
    // set_ip keeps a link-local IPv6 bind's scope id.
    let mut wake = local;
    wake.set_ip(wake_ip(local.ip()));

    socket
        .set_read_timeout(Some(READ_TIMEOUT))
        .map_err(|e| CommandError::no_server(format_args!("OSC can't set its read timeout: {e}")))?;

    let active = Arc::new(AtomicBool::new(true));
    let thread_active = active.clone();

    let thread = std::thread::Builder::new()
        .name("osc-listener".into())
        .spawn(move || {
            log::info!("OSC listener started on {local}");
            listen(
                &thread_active,
                &*sink,
                |buf| socket.recv_from(buf).map(|(size, _from)| size),
                || std::thread::sleep(AFTER_FAILURE),
            );
            log::info!("OSC listener on {local} stopped");
        })
        .map_err(|e| CommandError::no_server(format_args!("OSC can't start its thread: {e}")))?;

    Ok(OscStartResult {
        handle: OscHandle {
            active,
            thread: Some(thread),
            wake,
        },
        bound_port,
    })
}

/// Where to send the wake packet. A listener on every interface hears
/// loopback too. An IPv4 address written as IPv6 (`::ffff:127.0.0.1`) only
/// takes IPv4 packets, so wake it over IPv4.
fn wake_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V4(v4) if v4.is_unspecified() => Ipv4Addr::LOCALHOST.into(),
        IpAddr::V6(v6) if v6.is_unspecified() => Ipv6Addr::LOCALHOST.into(),
        // Check the mapped address too: `::ffff:0.0.0.0` is IPv4 unspecified.
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(IpAddr::V6(v6), |v4| wake_ip(v4.into())),
        ip @ IpAddr::V4(_) => ip,
    }
}

/// Handle an OSC packet. Bundles recurse into their messages, and stop as
/// soon as remote is turned off, so a Show late in a bundle can't run after.
/// A bundle nested deeper than `MAX_BUNDLE_DEPTH` is dropped.
fn handle_packet(packet: &OscPacket, sink: &dyn CommandSink, active: &AtomicBool, depth: usize) {
    match packet {
        OscPacket::Message(msg) => handle_message(msg, sink),
        OscPacket::Bundle(_) if depth >= MAX_BUNDLE_DEPTH => {
            log::debug!("OSC bundle nested too deep, dropped");
        }
        OscPacket::Bundle(bundle) => {
            for content in &bundle.content {
                if !active.load(Ordering::SeqCst) {
                    return;
                }
                handle_packet(content, sink, active, depth + 1);
            }
        }
    }
}

/// Parse a single OSC message and send the resulting command to the sink.
fn handle_message(msg: &OscMessage, sink: &dyn CommandSink) {
    if is_release(&msg.addr, &msg.args) {
        return;
    }
    match parse_osc(&msg.addr, &msg.args) {
        Ok(cmd) => {
            if let Err(e) = sink.send(&cmd, Source::Pad) {
                log::warn!("OSC command {} failed: {e}", msg.addr);
            }
        }
        Err(e) => {
            log::debug!("OSC parse error for {}: {e}", msg.addr);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rosc::OscType;
    use std::cell::Cell;
    use std::io::ErrorKind;
    use std::sync::Mutex;

    struct MockSink {
        commands: Mutex<Vec<String>>,
    }

    impl MockSink {
        fn new() -> Self {
            Self {
                commands: Mutex::new(Vec::new()),
            }
        }

        fn command_count(&self) -> usize {
            self.commands.lock().unwrap().len()
        }
    }

    impl CommandSink for MockSink {
        fn emit(&self, event: &str, _payload: &str, source: Source) -> Result<(), CommandError> {
            assert_eq!(source, Source::Pad, "{event}");
            self.commands.lock().unwrap().push(event.to_string());
            Ok(())
        }
    }

    fn message(addr: &str, args: Vec<OscType>) -> OscMessage {
        OscMessage { addr: addr.into(), args }
    }

    #[test]
    fn letting_go_of_a_pad_button_is_not_a_second_press() {
        for addr in ["/hark/next", "/hark/prev", "/hark/show", "/hark/hide"] {
            let sink = MockSink::new();
            // TouchOSC sends 1 on the press and 0 when the finger lifts.
            handle_message(&message(addr, vec![OscType::Float(1.0)]), &sink);
            handle_message(&message(addr, vec![OscType::Float(0.0)]), &sink);
            assert_eq!(sink.command_count(), 1, "{addr}");
            for up in [OscType::Int(0), OscType::Long(0), OscType::Double(0.0), OscType::Bool(false)] {
                handle_message(&message(addr, vec![up]), &sink);
            }
            assert_eq!(sink.command_count(), 1, "{addr}");
            // A light touch on a pad that measures pressure is still a press, and so is a
            // message with no value.
            handle_message(&message(addr, vec![OscType::Float(0.3)]), &sink);
            handle_message(&message(addr, vec![]), &sink);
            assert_eq!(sink.command_count(), 3, "{addr}");
        }
    }

    #[test]
    fn zero_still_turns_a_switch_off() {
        for addr in ["/hark/blank", "/hark/clear", "/hark/logo", "/hark/on_air", "/hark/confidence"] {
            let sink = MockSink::new();
            handle_message(&message(addr, vec![OscType::Float(0.0)]), &sink);
            assert_eq!(sink.command_count(), 1, "{addr}");
        }
    }

    #[test]
    fn osc_listener_binds_and_stops() {
        let sink = Arc::new(MockSink::new());
        let config = OscConfig {
            port: 0, // OS assigns a free port
            host: "127.0.0.1".into(),
        };

        let mut result = start_osc_listener(config, sink).expect("should bind");
        assert!(result.bound_port > 0);
        assert!(result.handle.active.load(Ordering::SeqCst));

        result.handle.stop();
        assert!(!result.handle.active.load(Ordering::SeqCst));
    }

    #[test]
    fn a_stop_notes_a_failed_wake_and_a_slow_stop_but_not_a_quick_one() {
        let wake: SocketAddr = "127.0.0.1:8000".parse().unwrap();
        let refused = Err(std::io::Error::from(std::io::ErrorKind::AddrNotAvailable));
        let failed = wake_note(wake, &refused, Duration::ZERO).expect("a failed wake is noted");
        assert!(failed.contains("wake to 127.0.0.1:8000 failed"), "{failed}");

        // Half the fallback, so a slow but delivered wake doesn't trip it.
        assert_eq!(WAKE_LOST, WAKE_FALLBACK / 2);
        let over = WAKE_LOST + Duration::from_millis(1);
        let slow = wake_note(wake, &Ok(0), over).expect("a stop over the line is noted");
        assert!(slow.contains("took 501 ms") && slow.contains("or the last command"), "{slow}");
        assert_eq!(wake_note(wake, &Ok(0), WAKE_LOST), None);
    }

    /// Under this, a packet ended the wait, not the read timeout.
    const WOKEN: Duration = Duration::from_secs(10);

    #[test]
    fn a_stop_wakes_the_listener_at_once() {
        // On every interface, as the app binds, so the wake goes via loopback.
        let hosts =
            ["0.0.0.0", "127.0.0.1", "[::]", "[::1]", "[::ffff:127.0.0.1]", "[::ffff:0.0.0.0]"];
        let ipv6 = UdpSocket::bind("[::1]:0").is_ok();
        for host in hosts {
            // A Mac reports this one back as `::`, so its wake goes to `::1`,
            // which it can't hear. The app only binds 0.0.0.0, so that's fine.
            if cfg!(target_os = "macos") && host == "[::ffff:0.0.0.0]" {
                continue;
            }
            let config = OscConfig { port: 0, host: host.into() };
            let Ok(mut result) = start_osc_listener(config, Arc::new(MockSink::new())) else {
                // Skip only with no IPv6 at all, or a mapped address on Windows,
                // where a v6 socket is v6-only so it can't bind one.
                let mapped = host.starts_with("[::ffff:");
                assert!(!ipv6 || (mapped && cfg!(windows)), "bind {host}");
                continue;
            };
            // Linux delivers to 0.0.0.0 and ::, so check the address itself too.
            let wake = result.handle.wake.ip();
            assert!(wake.is_loopback(), "wake for {host} goes to {wake}");
            // Let the thread reach its blocking recv.
            std::thread::sleep(Duration::from_millis(50));
            let start = std::time::Instant::now();
            result.handle.stop();
            let took = start.elapsed();
            assert!(took < WOKEN, "stop on {host} took {took:?}");
        }
    }

    #[test]
    fn wake_ip_never_targets_an_unspecified_address() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert_eq!(wake_ip(ip("0.0.0.0")), ip("127.0.0.1"));
        assert_eq!(wake_ip(ip("::")), ip("::1"));
        assert_eq!(wake_ip(ip("::ffff:0.0.0.0")), ip("127.0.0.1"));
        assert_eq!(wake_ip(ip("::ffff:192.168.1.5")), ip("192.168.1.5"));
        assert_eq!(wake_ip(ip("::1")), ip("::1"));
    }

    /// Turns the running flag off while handling its first command.
    struct OffOnFirst {
        active: Arc<AtomicBool>,
        sent: Mutex<usize>,
    }

    impl CommandSink for OffOnFirst {
        fn emit(&self, _event: &str, _payload: &str, _source: Source) -> Result<(), CommandError> {
            *self.sent.lock().unwrap() += 1;
            self.active.store(false, Ordering::SeqCst);
            Ok(())
        }
    }

    #[test]
    fn a_bundle_stops_when_remote_goes_off_mid_bundle() {
        let active = Arc::new(AtomicBool::new(true));
        let sink = OffOnFirst { active: active.clone(), sent: Mutex::new(0) };
        let next = || OscPacket::Message(OscMessage { addr: "/hark/next".into(), args: vec![] });
        let bundle = OscPacket::Bundle(rosc::OscBundle {
            timetag: rosc::OscTime { seconds: 0, fractional: 1 },
            content: vec![next(), next(), next()],
        });
        handle_packet(&bundle, &sink, &active, 0);
        assert_eq!(*sink.sent.lock().unwrap(), 1);
    }

    fn wait_for_a_command(sink: &MockSink) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while sink.command_count() == 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// A command that lands after remote is turned off must not run, even when
    /// it, not the wake, is what ends the wait in `recv`.
    #[test]
    fn a_message_received_after_stop_does_not_run() {
        let sink = Arc::new(MockSink::new());
        let config = OscConfig { port: 0, host: "127.0.0.1".into() };
        let mut result = start_osc_listener(config, sink.clone()).expect("should bind");
        let next = OscPacket::Message(OscMessage { addr: "/hark/next".into(), args: vec![] });
        let encoded = rosc::encoder::encode(&next).unwrap();
        let sender = UdpSocket::bind("127.0.0.1:0").unwrap();
        let to = ("127.0.0.1", result.bound_port);
        // One command that runs shows the listener is up. The pause lets it get
        // back to waiting in `recv`.
        sender.send_to(&encoded, to).unwrap();
        wait_for_a_command(&sink);
        assert_eq!(sink.command_count(), 1);
        std::thread::sleep(Duration::from_millis(50));
        // Turn off without the wake, as if the command beat it to the socket.
        result.handle.active.store(false, Ordering::SeqCst);
        sender.send_to(&encoded, to).unwrap();
        let started = Instant::now();
        result.handle.thread.take().unwrap().join().unwrap();
        // Quick, so the command ended the wait, not the read timeout. Otherwise
        // this would pass with the check after `recv` gone if the packet was lost.
        let took = started.elapsed();
        assert!(took < WOKEN, "the command did not end the wait ({took:?})");
        assert_eq!(sink.command_count(), 1);
    }

    #[test]
    fn osc_listener_receives_and_sends() {
        let sink = Arc::new(MockSink::new());
        let config = OscConfig {
            port: 0,
            host: "127.0.0.1".into(),
        };

        let result = start_osc_listener(config, sink.clone()).expect("should bind");
        let port = result.bound_port;

        // Send an OSC message to the listener
        let send_socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        let msg = rosc::OscMessage {
            addr: "/hark/next".into(),
            args: vec![],
        };
        let packet = rosc::OscPacket::Message(msg);
        let encoded = rosc::encoder::encode(&packet).unwrap();
        send_socket
            .send_to(&encoded, format!("127.0.0.1:{port}"))
            .unwrap();

        wait_for_a_command(&sink);
        assert!(sink.command_count() > 0, "Should have received at least one command");

        let mut handle = result.handle;
        handle.stop();
    }

    #[test]
    fn osc_listener_port_conflict_returns_error() {
        // Bind a port first
        let blocker = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = blocker.local_addr().unwrap().port();

        let sink = Arc::new(MockSink::new());
        let config = OscConfig {
            port,
            host: "127.0.0.1".into(),
        };

        let result = start_osc_listener(config, sink);
        let said = result.err().expect("Should fail when port is already in use").to_string();
        assert!(said.starts_with("This computer didn't let Hark use the network."), "{said}");
    }

    #[test]
    fn a_socket_that_keeps_failing_is_not_read_again_at_once() {
        let active = AtomicBool::new(true);
        let (reads, pauses) = (Cell::new(0), Cell::new(0));
        listen(
            &active,
            &MockSink::new(),
            |_| {
                reads.set(reads.get() + 1);
                active.store(reads.get() < 4, Ordering::SeqCst);
                // Nothing sent in time is not a failure.
                Err(if reads.get() == 1 { ErrorKind::TimedOut } else { ErrorKind::ConnectionReset }.into())
            },
            || pauses.set(pauses.get() + 1),
        );
        // The last read lands as the listener stops, so nothing waits for it.
        assert_eq!((reads.get(), pauses.get()), (4, 2));
    }

    #[test]
    fn handle_message_sends_next() {
        let sink = MockSink::new();
        let msg = OscMessage {
            addr: "/hark/next".into(),
            args: vec![],
        };
        handle_message(&msg, &sink);
        assert_eq!(sink.command_count(), 1);
    }

    #[test]
    fn handle_message_ignores_unknown_address() {
        let sink = MockSink::new();
        let msg = OscMessage {
            addr: "/foo/bar".into(),
            args: vec![],
        };
        handle_message(&msg, &sink);
        assert_eq!(sink.command_count(), 0);
    }

    #[test]
    fn handle_packet_processes_bundle() {
        let sink = MockSink::new();
        let bundle = OscPacket::Bundle(rosc::OscBundle {
            timetag: rosc::OscTime { seconds: 0, fractional: 0 },
            content: vec![
                OscPacket::Message(OscMessage {
                    addr: "/hark/next".into(),
                    args: vec![],
                }),
                OscPacket::Message(OscMessage {
                    addr: "/hark/prev".into(),
                    args: vec![],
                }),
            ],
        });
        handle_packet(&bundle, &sink, &AtomicBool::new(true), 0);
        assert_eq!(sink.command_count(), 2);
    }

    #[test]
    fn a_bundle_nested_too_deep_is_dropped() {
        let sink = MockSink::new();
        let mut packet = OscPacket::Message(OscMessage { addr: "/hark/next".into(), args: vec![] });
        let wrap = |inner| {
            OscPacket::Bundle(rosc::OscBundle {
                timetag: rosc::OscTime { seconds: 0, fractional: 1 },
                content: vec![inner],
            })
        };
        for _ in 0..MAX_BUNDLE_DEPTH {
            packet = wrap(packet);
        }
        handle_packet(&packet, &sink, &AtomicBool::new(true), 0);
        assert_eq!(sink.command_count(), 1, "the deepest allowed bundle still runs");
        handle_packet(&wrap(packet), &sink, &AtomicBool::new(true), 0);
        assert_eq!(sink.command_count(), 1, "one level deeper is dropped");
    }

    #[test]
    fn handle_message_sets_blank_from_its_argument() {
        let sink = MockSink::new();
        let toggle = OscMessage { addr: "/hark/blank".into(), args: vec![] };
        handle_message(&toggle, &sink);
        let set = OscMessage { addr: "/hark/blank".into(), args: vec![rosc::OscType::Bool(true)] };
        handle_message(&set, &sink);
        assert_eq!(sink.command_count(), 2);
    }
}
