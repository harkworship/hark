use std::net::{IpAddr, Ipv4Addr};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Runtime, State};

use crate::commands::picture;
use crate::state::lock_or_recover;

use hark_api::{
    CodeInfo, CommandError, CommandSink, HttpConfig, HttpHandle, Hub, Notice, Notify, OscConfig,
    OscHandle, RelayHandle, RelayState, Role, SharedStatus, Source, StatusSnapshot, new_key,
    new_shared_status, push_status, relay_base, relay_link, start_http_server, start_osc_listener,
    start_relay as open_relay, Searcher,
};

use super::remote_search::AppSearch;

/// Which server a remote command came through.
#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Transport {
    Http,
    Osc,
}

/// A remote command's payload with the server run it came from. Tauri can
/// still deliver an event after that server stopped, so the frontend acts
/// only on events from the run it started last and has not turned off.
#[derive(Clone, serde::Serialize)]
struct RemoteEvent {
    transport: Transport,
    generation: u64,
    data: String,
    /// Who sent it: preacher, operator, api or pad.
    source: &'static str,
}

/// What a server start returns: the port it listens on, and the number that
/// tags its events.
#[derive(serde::Serialize)]
pub struct RemoteStart {
    port: u16,
    generation: u64,
}

/// Emits remote commands as Tauri events, tagged with the server run they
/// came through.
struct TauriSink<R: Runtime> {
    app: AppHandle<R>,
    transport: Transport,
    generation: u64,
}

impl<R: Runtime> CommandSink for TauriSink<R> {
    fn emit(&self, event: &str, payload: &str, source: Source) -> Result<(), CommandError> {
        let tagged = RemoteEvent {
            transport: self.transport,
            generation: self.generation,
            data: payload.to_string(),
            source: source.as_str(),
        };
        self.app
            .emit(event, tagged)
            .map_err(|e| CommandError::Server(format!("Tauri emit failed: {e}")))
    }
}

// --- OSC Runtime ---

/// Managed state for the OSC runtime.
pub struct OscRuntime {
    handle: Option<OscHandle>,
    bound_port: Option<u16>,
    /// How many starts there have been, to tag each run's events.
    starts: u64,
}

impl OscRuntime {
    pub fn new() -> Self {
        Self {
            handle: None,
            bound_port: None,
            starts: 0,
        }
    }
}

impl Default for OscRuntime {
    fn default() -> Self {
        Self::new()
    }
}

/// Start the OSC listener on the given port, or on a free port the OS picks
/// when that one is taken. Returns the port it listens on and the run's number.
#[tauri::command]
pub async fn start_osc<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Mutex<OscRuntime>>,
    port: Option<u16>,
) -> Result<RemoteStart, String> {
    let mut runtime = lock_or_recover(&state);

    if runtime.handle.is_some() {
        return Err("OSC listener is already running".into());
    }

    let config = OscConfig {
        port: port.unwrap_or(8000),
        host: "0.0.0.0".into(),
    };

    runtime.starts += 1;
    let generation = runtime.starts;
    let sink = Arc::new(TauriSink { app, transport: Transport::Osc, generation });
    let result = match start_osc_listener(config.clone(), sink.clone()) {
        Ok(result) => result,
        Err(_) if config.port != 0 => {
            log::warn!("Trying a free port instead.");
            start_osc_listener(OscConfig { port: 0, ..config }, sink).map_err(|e| e.to_string())?
        }
        Err(e) => return Err(e.to_string()),
    };

    let bound_port = result.bound_port;
    runtime.handle = Some(result.handle);
    runtime.bound_port = Some(bound_port);
    // The listener logs its own start and stop, with the address.
    Ok(RemoteStart { port: bound_port, generation })
}

/// Stop the OSC listener.
///
/// Stopping wakes and joins the listener thread. The handle is taken out of
/// the lock first and joined on a blocking thread, so neither the mutex nor
/// the async runtime waits on it, even if the wake is lost and the join takes
/// the listener's one second fallback. This stays an async command,
/// since a sync one would run on the main thread.
#[tauri::command]
pub async fn stop_osc(state: State<'_, Mutex<OscRuntime>>) -> Result<(), String> {
    stop_osc_runtime(&state).await
}

async fn stop_osc_runtime(state: &Mutex<OscRuntime>) -> Result<(), String> {
    let mut handle = {
        let mut runtime = lock_or_recover(state);
        let Some(handle) = runtime.handle.take() else {
            return Err("OSC listener is not running".into());
        };
        runtime.bound_port = None;
        handle
    };
    tauri::async_runtime::spawn_blocking(move || handle.stop())
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// --- HTTP Runtime ---

/// Managed state for the HTTP API runtime.
pub struct HttpRuntime {
    handle: Option<HttpHandle>,
    bound_port: Option<u16>,
    /// The link to the relay. Only runs while the phone server does. The
    /// phone key lives in the server's hub, new for each start, so a phone
    /// from an earlier run has to pair again.
    relay: Option<RelayHandle>,
    /// The loop that takes the live picture for operator phones. It idles
    /// until one is connected.
    picture: Option<tauri::async_runtime::JoinHandle<()>>,
    status: SharedStatus,
    /// The start under way, by number. Claimed together with the running
    /// check, so two starts can't both get past it while the first is still
    /// binding. A stop clears it, which cancels that start.
    starting: Option<u64>,
    /// How many starts there have been, to number them.
    starts: u64,
}

impl HttpRuntime {
    pub fn new() -> Self {
        Self {
            handle: None,
            bound_port: None,
            relay: None,
            picture: None,
            status: new_shared_status(),
            starting: None,
            starts: 0,
        }
    }

    /// Claim the server for one start and return its number. Fails while it
    /// runs or another start is out. The start ends with `finish`.
    fn reserve(&mut self) -> Result<(u64, SharedStatus), String> {
        if self.handle.is_some() || self.starting.is_some() {
            return Err("HTTP API server is already running".into());
        }
        self.starts += 1;
        self.starting = Some(self.starts);
        Ok((self.starts, self.shared_status()))
    }

    /// The bind for start `start` finished. Returns true when the server
    /// should run. False means a stop came while it was binding, or a newer
    /// start has the claim, so the caller stops the server it got.
    fn finish(&mut self, start: u64) -> bool {
        if self.starting != Some(start) {
            return false;
        }
        self.starting = None;
        true
    }

    /// Cancel a start that is still binding. Returns true if there was one.
    fn cancel(&mut self) -> bool {
        self.starting.take().is_some()
    }

    pub fn shared_status(&self) -> SharedStatus {
        self.status.clone()
    }

    /// The running server's shared state, if it runs.
    fn hub(&self) -> Option<Arc<Hub>> {
        self.handle.as_ref().map(HttpHandle::hub)
    }
}

impl Default for HttpRuntime {
    fn default() -> Self {
        Self::new()
    }
}

/// Start the HTTP API server on the given port, or on a free port the OS
/// picks when that one is taken. Each start makes a new key, which the phone
/// link carries. Returns the port it listens on and the run's number.
#[tauri::command]
pub async fn start_http<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Mutex<HttpRuntime>>,
    port: Option<u16>,
) -> Result<RemoteStart, String> {
    let (start, status) = lock_or_recover(&state).reserve()?;

    let config = HttpConfig {
        port: port.unwrap_or(8080),
        host: "0.0.0.0".into(),
        key: new_key(),
        search: Some(Searcher(Arc::new(AppSearch { app: app.clone() }))),
    };

    let notify: Notify = {
        let app = app.clone();
        Arc::new(move |notice: Notice| {
            let (event, payload) = notice.event();
            if let Err(e) = app.emit(event, payload) {
                log::warn!("Could not send {event} to the window: {e}");
            }
        })
    };
    let screen = app.clone();
    let sink = Arc::new(TauriSink { app, transport: Transport::Http, generation: start });
    let started = match start_http_server(config.clone(), sink.clone(), status.clone(), notify.clone()).await {
        Ok(result) => Ok(result),
        Err(_) if config.port != 0 => {
            log::warn!("Trying a free port instead.");
            start_http_server(HttpConfig { port: 0, ..config }, sink, status, notify)
                .await
                .map_err(|e| e.to_string())
        }
        Err(e) => Err(e.to_string()),
    };

    let bound_port = {
        let mut runtime = lock_or_recover(&state);
        let wanted = runtime.finish(start);
        let mut result = started?;
        if !wanted {
            // Stopped while binding, maybe from a webview that reloaded since.
            // The switch is off, so this server must not run.
            result.handle.stop();
            log::info!("HTTP API server stopped before it finished starting");
            return Err("HTTP API server was stopped while starting".into());
        }
        let bound_port = result.bound_port;
        let hub = result.handle.hub();
        runtime.picture = Some(tauri::async_runtime::spawn(picture::run(
            hub.watch_operators(),
            hub,
            picture::screen_capturer(screen),
            picture::EVERY,
        )));
        runtime.handle = Some(result.handle);
        runtime.bound_port = Some(bound_port);
        bound_port
    };

    log::info!("HTTP API server started on port {bound_port}");
    Ok(RemoteStart { port: bound_port, generation: start })
}

/// Stop the HTTP API server. This also ends the relay link and drops the
/// pairing code. The server stops taking commands at once. The relay is
/// awaited with the lock released, and no relay command runs after it returns.
#[tauri::command]
pub async fn stop_http(state: State<'_, Mutex<HttpRuntime>>) -> Result<(), String> {
    let relay = {
        let mut runtime = lock_or_recover(&state);
        match runtime.handle.take() {
            Some(mut handle) => {
                handle.stop();
                if let Some(picture) = runtime.picture.take() {
                    picture.abort();
                }
                runtime.bound_port = None;
                runtime.relay.take()
            }
            // The start still binding sees this when it finishes and drops its server.
            None if runtime.cancel() => return Ok(()),
            None => return Err("HTTP API server is not running".into()),
        }
    };
    // The link says bye and writes its own Off, tagged with its run.
    if let Some(mut relay) = relay {
        relay.stop().await;
    }
    log::info!("HTTP API server stopped");
    Ok(())
}

/// Open the link to the relay, so phones off this network can reach Hark.
/// Needs the phone server. It connects in the background, and `remote:relay`
/// says how it goes. Does nothing when it is already on.
#[tauri::command]
pub async fn start_relay(state: State<'_, Mutex<HttpRuntime>>) -> Result<(), String> {
    let mut runtime = lock_or_recover(&state);
    let Some(hub) = runtime.hub() else {
        return Err("Turn on the phone remote first".into());
    };
    if runtime.relay.as_ref().is_some_and(RelayHandle::is_active) {
        return Ok(());
    }
    runtime.relay = Some(open_relay(hub, &relay_base()).map_err(|e| e.to_string())?);
    Ok(())
}

/// Close the link to the relay. The phone server keeps running. Does nothing
/// when it is already off.
#[tauri::command]
pub async fn stop_relay(state: State<'_, Mutex<HttpRuntime>>) -> Result<(), String> {
    let relay = lock_or_recover(&state).relay.take();
    // Waits for the link to say bye and end, then writes Off for its own run.
    if let Some(mut relay) = relay {
        relay.stop().await;
    }
    Ok(())
}

/// Make a new pairing code for `role`'s phones to type in, replacing that
/// role's current one and leaving the other role's alone.
#[tauri::command]
pub async fn new_remote_code(
    state: State<'_, Mutex<HttpRuntime>>,
    role: Role,
) -> Result<CodeInfo, String> {
    let (hub, ask) = {
        let runtime = lock_or_recover(&state);
        let hub = runtime.hub().ok_or("Turn on the phone remote first")?;
        let ask = runtime.relay.as_ref().filter(|r| r.is_active()).map(RelayHandle::code_ask);
        (hub, ask)
    };
    // While the relay is connected it makes the code, so one code works on
    // both routes. Otherwise a local code is enough.
    match ask {
        Some(ask) if matches!(hub.relay_state(), RelayState::Connected { .. }) => {
            ask.ask(role).await.map_err(|e| e.to_string())
        }
        _ => hub.new_code(role).map_err(|e| e.to_string()),
    }
}

/// Sign out every phone: new keys for both roles, both codes dropped, open
/// streams ended.
/// Phones have to pair again.
#[tauri::command]
pub async fn remote_disconnect_all(state: State<'_, Mutex<HttpRuntime>>) -> Result<(), String> {
    let hub = lock_or_recover(&state)
        .hub()
        .ok_or("Turn on the phone remote first")?;
    hub.disconnect_all();
    Ok(())
}

/// Replace the status snapshot with the one the frontend sends. Every field is
/// sent each time, so a cleared verse reads as `null` instead of keeping the
/// last one. Streams and the relay wake only when it changed.
#[tauri::command]
pub async fn update_remote_status(
    state: State<'_, Mutex<HttpRuntime>>,
    status: StatusSnapshot,
) -> Result<(), String> {
    let shared = lock_or_recover(&state).shared_status();
    push_status(&shared, status);
    Ok(())
}

/// How one role's phones reach Hark: the links carry that role's key, so
/// scanning one gives that role and nothing more.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleLink {
    /// The phone remote page, served by the HTTP server, with the key in it.
    pub phone_url: Option<String>,
    /// The phone link through the relay, while the relay is connected.
    pub relay_url: Option<String>,
    /// A QR code for the relay link while it is connected, else for `phone_url`,
    /// as an SVG document.
    pub qr_svg: Option<String>,
}

/// Where phones and control pads on this network reach Hark. The flat links
/// are the operator's. The preacher's are in `preacher`.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAddress {
    /// This computer's address on the local network, if it has one.
    pub ip: Option<String>,
    /// The operator's phone remote link.
    pub phone_url: Option<String>,
    /// The operator's link through the relay, while the relay is connected.
    pub relay_url: Option<String>,
    /// The relay's name, such as remote-hark.jtechinnovations.tech, for Settings to show.
    pub relay_host: String,
    /// The operator's QR code, as an SVG document.
    pub qr_svg: Option<String>,
    /// The preacher's links, while the phone server runs.
    pub preacher: Option<RoleLink>,
}

/// Find the local network address and, while the HTTP server runs, build each
/// role's phone link with its port and key, and its QR code. Control pads need
/// only the address, so it comes back with the phone server off too.
#[tauri::command(async)]
#[expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]
pub fn get_remote_address(state: State<'_, Mutex<HttpRuntime>>) -> RemoteAddress {
    let (port, hub) = {
        let runtime = lock_or_recover(&state);
        (runtime.bound_port, runtime.hub())
    };
    let ip = local_ip();
    let link = |role| role_link(ip.as_deref(), port, hub.as_deref(), role);
    let operator = link(Role::Operator);
    let preacher = hub.is_some().then(|| link(Role::Preacher));
    let base = relay_base();
    let relay_host = base.split_once("://").map_or(base.as_str(), |(_, host)| host).to_string();
    RemoteAddress {
        ip,
        phone_url: operator.phone_url,
        relay_url: operator.relay_url,
        relay_host,
        qr_svg: operator.qr_svg,
        preacher,
    }
}

/// `role`'s links, built from its key now, since Disconnect all changes it.
fn role_link(ip: Option<&str>, port: Option<u16>, hub: Option<&Hub>, role: Role) -> RoleLink {
    let phone_url = ip.zip(port.zip(hub)).map(|(ip, (port, hub))| phone_url(ip, port, &hub.key_for(role), role));
    let relay_url = hub
        .filter(|h| matches!(h.relay_state(), RelayState::Connected { .. }))
        .map(|h| relay_link(&relay_base(), &h.host(), &h.key_for(role), role));
    let qr_svg = relay_url.as_deref().or(phone_url.as_deref()).and_then(qr_svg);
    RoleLink { phone_url, relay_url, qr_svg }
}

/// The phone page link. The key goes after the `#`, so loading the page does
/// not send it. The page moves it into the tab's storage, takes it out of
/// the address and sends it back only in the `X-Hark-Key` header. The role
/// travels with it so the page can name it before the first answer.
fn phone_url(ip: &str, port: u16, key: &str, role: Role) -> String {
    format!("http://{ip}:{port}/#key={key}&role={}", role.as_str())
}

/// The address phones and pads can reach this computer on.
fn local_ip() -> Option<String> {
    pick_ip(routed_ip(), interface_addrs).map(|ip| ip.to_string())
}

/// The routed address when there is one. With no default route, a network
/// with no internet still has a private address, so that is used instead.
fn pick_ip(
    routed: Option<IpAddr>,
    interfaces: impl FnOnce() -> Vec<InterfaceAddr>,
) -> Option<IpAddr> {
    routed.or_else(|| first_private_ipv4(interfaces()).map(IpAddr::V4))
}

/// The address the OS would send from to reach another network. Connecting a
/// UDP socket only picks a route. No packet leaves the computer.
fn routed_ip() -> Option<IpAddr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:80").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

/// An address on a network interface, as the OS lists it.
struct InterfaceAddr {
    up: bool,
    loopback: bool,
    ip: IpAddr,
}

/// The first private IPv4 address on an interface that is up and not loopback.
fn first_private_ipv4(addrs: Vec<InterfaceAddr>) -> Option<Ipv4Addr> {
    addrs.into_iter().find_map(|a| match a.ip {
        IpAddr::V4(ip) if a.up && !a.loopback && ip.is_private() => Some(ip),
        _ => None,
    })
}

/// Every IPv4 address on the computer's interfaces, in the order the OS lists them.
#[cfg(unix)]
fn interface_addrs() -> Vec<InterfaceAddr> {
    let mut list = Vec::new();
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `head` with a list that only freeifaddrs
    // releases, and every entry is read before that.
    unsafe {
        if libc::getifaddrs(&raw mut head) != 0 {
            return list;
        }
        let mut entry = head;
        while let Some(e) = entry.as_ref() {
            entry = e.ifa_next;
            let Some(addr) = e.ifa_addr.as_ref() else {
                continue;
            };
            if i32::from(addr.sa_family) != libc::AF_INET {
                continue;
            }
            // The OS gives no promise that the address is aligned for sockaddr_in.
            let sin = std::ptr::read_unaligned(e.ifa_addr.cast::<libc::sockaddr_in>());
            let ip = sin.sin_addr.s_addr;
            let has = |flag| libc::c_uint::try_from(flag).is_ok_and(|f| e.ifa_flags & f != 0);
            list.push(InterfaceAddr {
                up: has(libc::IFF_UP) && has(libc::IFF_RUNNING),
                loopback: has(libc::IFF_LOOPBACK),
                ip: IpAddr::V4(Ipv4Addr::from(u32::from_be(ip))),
            });
        }
        libc::freeifaddrs(head);
    }
    list
}

/// Every address on the computer's network adapters. sysinfo lists only
/// adapters that are connected and have a hardware address, so loopback and
/// adapters that are down are already left out.
#[cfg(windows)]
fn interface_addrs() -> Vec<InterfaceAddr> {
    let networks = sysinfo::Networks::new_with_refreshed_list();
    by_adapter(networks.iter().flat_map(|(name, data)| {
        data.ip_networks()
            .iter()
            .map(move |net| (name.as_str(), net.addr))
    }))
}

/// Names that Hyper-V, WSL, `VirtualBox` and `VMware` give their virtual
/// adapters. Phones on the Wi-Fi can't reach the addresses on these.
const VIRTUAL_ADAPTERS: [&str; 4] = ["vethernet", "virtualbox", "vmware", "wsl"];

/// Adapter addresses in a fixed order, since Windows lists adapters in no
/// set order. Real adapters come first, then each group by adapter name,
/// ignoring case. An adapter keeps the order of its own addresses.
#[cfg_attr(
    not(windows),
    allow(dead_code, reason = "only Windows lists its adapters by name")
)]
fn by_adapter<'a>(adapters: impl IntoIterator<Item = (&'a str, IpAddr)>) -> Vec<InterfaceAddr> {
    let mut list: Vec<_> = adapters.into_iter().collect();
    list.sort_by_key(|&(name, _)| {
        let lower = name.to_ascii_lowercase();
        let virtual_adapter = VIRTUAL_ADAPTERS.iter().any(|v| lower.starts_with(v));
        (virtual_adapter, lower, name)
    });
    list.into_iter()
        .map(|(_, ip)| InterfaceAddr {
            up: true,
            loopback: ip.is_loopback(),
            ip,
        })
        .collect()
}

#[cfg(not(any(unix, windows)))]
fn interface_addrs() -> Vec<InterfaceAddr> {
    Vec::new()
}

fn qr_svg(url: &str) -> Option<String> {
    use qrcode::render::svg;
    let code = qrcode::QrCode::new(url.as_bytes()).ok()?;
    Some(
        code.render::<svg::Color<'_>>()
            .quiet_zone(false)
            .dark_color(svg::Color("#000000"))
            .light_color(svg::Color("#ffffff"))
            .build(),
    )
}

#[cfg(test)]
mod osc_stop_tests {
    use super::{stop_osc_runtime, OscRuntime};
    use hark_api::{start_osc_listener, CommandError, CommandSink, OscConfig, Source};
    use std::sync::{Arc, Mutex};

    pub(super) struct Quiet;
    impl CommandSink for Quiet {
        fn emit(&self, _: &str, _: &str, _: Source) -> Result<(), CommandError> {
            Ok(())
        }
    }

    fn start(runtime: &Mutex<OscRuntime>, port: u16) -> u16 {
        let config = OscConfig { port, host: "127.0.0.1".into() };
        let started = start_osc_listener(config, Arc::new(Quiet)).unwrap();
        let mut runtime = runtime.lock().unwrap();
        runtime.handle = Some(started.handle);
        runtime.bound_port = Some(started.bound_port);
        started.bound_port
    }

    #[test]
    fn a_stop_joins_the_listener_and_frees_the_lock_and_the_port() {
        let runtime = Mutex::new(OscRuntime::new());
        let port = start(&runtime, 0);

        tauri::async_runtime::block_on(stop_osc_runtime(&runtime)).unwrap();

        // The mutex is free and the runtime reads as stopped.
        let guard = runtime.try_lock().expect("stop must not leave the lock held");
        assert!(guard.handle.is_none());
        assert_eq!(guard.bound_port, None);
        drop(guard);

        // The thread was joined before stop returned, so its socket is closed
        // and the same port binds again.
        assert_eq!(start(&runtime, port), port);
        tauri::async_runtime::block_on(stop_osc_runtime(&runtime)).unwrap();
    }

    #[test]
    fn a_stop_with_no_listener_says_so_and_changes_nothing() {
        let runtime = Mutex::new(OscRuntime::new());
        let err = tauri::async_runtime::block_on(stop_osc_runtime(&runtime)).unwrap_err();
        assert_eq!(err, "OSC listener is not running");
        assert!(runtime.try_lock().is_ok());
    }
}

#[cfg(test)]
mod start_tests {
    use super::{HttpRuntime, RemoteEvent, RemoteStart, Transport};
    use hark_api::Source;

    #[test]
    fn remote_events_carry_their_server_run() {
        let json = serde_json::to_value(RemoteEvent {
            transport: Transport::Http,
            generation: 3,
            data: "{}".into(),
            source: Source::Preacher.as_str(),
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "transport": "http", "generation": 3, "data": "{}", "source": "preacher"
            })
        );
        let osc = serde_json::to_value(RemoteEvent {
            transport: Transport::Osc,
            generation: 1,
            data: "{}".into(),
            source: Source::Pad.as_str(),
        })
        .unwrap();
        assert_eq!(osc["transport"], "osc");
        assert_eq!(osc["source"], "pad");
    }

    #[test]
    fn a_start_reports_its_port_and_run() {
        let json = serde_json::to_value(RemoteStart { port: 8080, generation: 2 }).unwrap();
        assert_eq!(json, serde_json::json!({ "port": 8080, "generation": 2 }));
    }

    #[test]
    fn a_second_start_cannot_pass_while_the_first_is_binding() {
        let mut runtime = HttpRuntime::new();
        let (first, _) = runtime.reserve().unwrap();
        assert!(runtime.reserve().is_err());
        // The first start failed, so the next one may go.
        assert!(runtime.finish(first));
        assert!(runtime.reserve().is_ok());
    }

    #[test]
    fn a_stop_while_binding_drops_the_server_that_start_gets() {
        let mut runtime = HttpRuntime::new();
        let (first, _) = runtime.reserve().unwrap();
        assert!(runtime.cancel());
        // The switch can turn on again before the first bind ends.
        let (second, _) = runtime.reserve().unwrap();
        assert!(!runtime.finish(first), "a cancelled start must not install its server");
        assert!(runtime.reserve().is_err(), "the second start still holds the claim");
        assert!(runtime.finish(second));
    }

    #[test]
    fn a_stop_with_nothing_starting_cancels_nothing() {
        let mut runtime = HttpRuntime::new();
        assert!(!runtime.cancel());
    }
}

#[cfg(test)]
mod address_tests {
    use super::osc_stop_tests::Quiet;
    use super::{
        by_adapter, first_private_ipv4, get_remote_address, new_key, new_shared_status, phone_url,
        pick_ip, qr_svg, start_http_server, HttpConfig, HttpRuntime, InterfaceAddr, Role,
    };
    use std::net::{IpAddr, Ipv4Addr};
    use std::sync::{Arc, Mutex};
    use tauri::Manager;

    fn addr(up: bool, loopback: bool, ip: &str) -> InterfaceAddr {
        InterfaceAddr {
            up,
            loopback,
            ip: ip.parse().unwrap(),
        }
    }

    #[test]
    fn falls_back_to_the_first_private_ipv4_on_an_interface_that_is_up() {
        let addrs = vec![
            addr(true, true, "127.0.0.1"),
            addr(false, false, "192.168.1.9"),
            addr(true, false, "fd00::1"),
            addr(true, false, "203.0.113.5"),
            addr(true, false, "172.16.4.2"),
            addr(true, false, "10.0.0.7"),
        ];
        assert_eq!(
            first_private_ipv4(addrs),
            Some(Ipv4Addr::new(172, 16, 4, 2))
        );
    }

    #[test]
    fn finds_nothing_without_a_private_ipv4_that_is_up() {
        let addrs = vec![
            addr(true, true, "127.0.0.1"),
            addr(false, false, "10.0.0.7"),
            addr(true, false, "172.32.0.1"),
            addr(true, false, "fe80::1"),
        ];
        assert_eq!(first_private_ipv4(addrs), None);
        assert_eq!(first_private_ipv4(Vec::new()), None);
    }

    #[test]
    fn the_routed_address_wins_and_interfaces_are_read_only_without_one() {
        let routed: IpAddr = "192.168.1.20".parse().unwrap();
        let unread = || -> Vec<InterfaceAddr> { panic!("interfaces read with a route") };
        assert_eq!(pick_ip(Some(routed), unread), Some(routed));
        assert_eq!(
            pick_ip(None, || vec![addr(true, false, "10.1.2.3")]),
            Some("10.1.2.3".parse().unwrap())
        );
        assert_eq!(pick_ip(None, Vec::new), None);
    }

    #[test]
    fn real_adapters_come_first_in_name_order_whatever_order_windows_lists_them() {
        let listed = [
            ("vEthernet (WSL)", "172.20.0.1"),
            ("Wi-Fi", "192.168.1.30"),
            ("VirtualBox Host-Only Network", "192.168.56.1"),
            ("Ethernet", "10.0.0.4"),
            ("Ethernet", "10.0.0.5"),
            ("VMware Network Adapter VMnet8", "192.168.204.1"),
            ("WSL", "172.21.0.1"),
        ];
        let picked = |order: &[usize]| {
            let addrs = by_adapter(
                order
                    .iter()
                    .map(|&i| (listed[i].0, listed[i].1.parse().unwrap())),
            );
            let all: Vec<String> = addrs.iter().map(|a| a.ip.to_string()).collect();
            (first_private_ipv4(addrs), all)
        };
        let (first, all) = picked(&[0, 1, 2, 3, 4, 5, 6]);
        assert_eq!(first, Some(Ipv4Addr::new(10, 0, 0, 4)));
        assert_eq!(
            all,
            [
                "10.0.0.4",
                "10.0.0.5",
                "192.168.1.30",
                "172.20.0.1",
                "192.168.56.1",
                "192.168.204.1",
                "172.21.0.1",
            ]
        );
        // The same adapters listed in another order give the same choice.
        assert_eq!(picked(&[6, 5, 2, 1, 0, 3, 4]), (first, all));
        // With only virtual adapters, one is still used, by name.
        assert_eq!(
            picked(&[5, 0]).0,
            Some(Ipv4Addr::new(172, 20, 0, 1))
        );
    }

    #[cfg(unix)]
    #[test]
    fn this_computer_lists_its_loopback_as_loopback() {
        let addrs = super::interface_addrs();
        let lo = addrs
            .iter()
            .find(|a| a.ip == IpAddr::V4(Ipv4Addr::LOCALHOST));
        assert!(lo.is_some_and(|a| a.loopback && a.up));
    }

    #[test]
    fn phone_link_carries_the_key() {
        assert_eq!(
            phone_url("192.168.1.42", 8080, "abc123", Role::Operator),
            "http://192.168.1.42:8080/#key=abc123&role=operator"
        );
        assert_eq!(
            phone_url("192.168.1.42", 8080, "abc123", Role::Preacher),
            "http://192.168.1.42:8080/#key=abc123&role=preacher"
        );
    }

    /// The preacher's link must never carry the operator's key.
    #[test]
    fn each_role_gets_a_link_with_its_own_key() {
        let config = HttpConfig { port: 0, host: "127.0.0.1".into(), key: new_key(), search: None };
        let start = start_http_server(config, Arc::new(Quiet), new_shared_status(), Arc::new(|_| {}));
        let started = tauri::async_runtime::block_on(start).unwrap();
        let (hub, port) = (started.handle.hub(), started.bound_port);
        let mut runtime = HttpRuntime::new();
        runtime.handle = Some(started.handle);
        runtime.bound_port = Some(port);
        let app = crate::test_app::hark();
        app.manage(Mutex::new(runtime));

        let got = get_remote_address(app.state());

        // A computer on no network has no address, so no link.
        let link = |role| got.ip.as_deref().map(|ip| phone_url(ip, port, &hub.key_for(role), role));
        assert_eq!(got.phone_url, link(Role::Operator));
        assert_eq!(got.preacher.unwrap().phone_url, link(Role::Preacher));
    }

    #[test]
    fn each_key_is_new_and_long_enough() {
        let (a, b) = (new_key(), new_key());
        assert_ne!(a, b);
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn qr_code_holds_a_link_with_a_key() {
        let url = phone_url("192.168.1.42", 8080, &new_key(), Role::Preacher);
        assert!(qr_svg(&url).is_some());
    }

    #[test]
    fn qr_code_is_an_svg() {
        let svg = qr_svg("http://192.168.1.42:8080").expect("short urls always encode");
        assert!(svg.starts_with("<?xml") || svg.starts_with("<svg"));
        assert!(svg.contains("#000000"));
    }
}

#[cfg(test)]
mod tests;
