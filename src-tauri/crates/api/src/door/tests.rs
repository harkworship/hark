use super::*;
use crate::command::{CommandSink, Source};
use crate::error::CommandError;
use crate::http::{router, PING_EVERY};
use crate::hub::Hub;
use crate::status::new_shared_status;
use axum::serve::ListenerExt;
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio::sync::mpsc;

const KEY: &str = "0123456789abcdef0123456789abcdef";
const PHONE: SocketAddr = SocketAddr::new(IpAddr::V4(std::net::Ipv4Addr::new(192, 168, 1, 7)), 50_000);

/// Phones that reach Hark's server over memory. The clock in these tests runs ahead
/// whenever nothing is ready, which with a real socket could be while an answer is on its way.
struct Phones {
    arriving: mpsc::UnboundedReceiver<DuplexStream>,
    open: Arc<Open>,
}

impl Listener for Phones {
    type Io = Connection<DuplexStream>;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, SocketAddr) {
        while let Some(stream) = self.arriving.recv().await {
            if let Some(place) = self.open.let_in(PHONE.ip()) {
                return (Connection::new(stream, place), PHONE);
            }
        }
        std::future::pending().await
    }

    fn local_addr(&self) -> io::Result<SocketAddr> {
        Ok(PHONE)
    }
}

struct NoSink;

impl CommandSink for NoSink {
    fn emit(&self, _event: &str, _payload: &str, _source: Source) -> Result<(), CommandError> {
        Ok(())
    }
}

/// Hark's own server, and how a phone connects to it.
fn serve() -> impl Fn() -> DuplexStream {
    let (connect, arriving) = mpsc::unbounded_channel();
    let phones = Phones { arriving, open: Arc::default() }.tap_io(|_| {});
    let hub = Hub::new(KEY.into(), Arc::new(NoSink), new_shared_status(), Arc::new(|_| {}), None);
    let app = router(hub).into_make_service_with_connect_info::<SocketAddr>();
    tokio::spawn(async move { axum::serve(phones, app).await });
    move || {
        let (phone, hark) = duplex(64 * 1024);
        connect.send(hark).unwrap();
        phone
    }
}

/// Asks for `path` and reads until `needle` has arrived.
async fn ask(phone: &mut DuplexStream, path: &str, needle: &str) {
    let request = format!("GET {path} HTTP/1.1\r\nHost: x\r\nX-Hark-Key: {KEY}\r\n\r\n");
    phone.write_all(request.as_bytes()).await.unwrap();
    let mut seen = Vec::new();
    while !String::from_utf8_lossy(&seen).contains(needle) {
        assert!(phone.read_buf(&mut seen).await.unwrap() > 0, "{}", String::from_utf8_lossy(&seen));
    }
}

#[tokio::test(start_paused = true)]
async fn phones_that_left_without_a_word_give_their_places_back() {
    let connect = serve();
    let mut gone: Vec<_> = (0..PER_DEVICE).map(|_| connect()).collect();
    // One had asked for something first, and kept its connection for the next.
    ask(&mut gone[0], "/api/v1/health", "\"ok\"").await;
    let mut turned_away = connect();
    assert_eq!(turned_away.read(&mut [0; 8]).await.unwrap(), 0, "every place is taken");
    for phone in &mut gone {
        let ended = tokio::time::timeout(IDLE * 2, phone.read_to_end(&mut Vec::new())).await;
        assert!(ended.is_ok(), "a connection nothing uses stays open");
    }
    ask(&mut connect(), "/api/v1/health", "\"ok\"").await;
}

#[tokio::test(start_paused = true)]
async fn an_event_stream_nothing_happens_on_stays_open() {
    let mut phone = serve()();
    ask(&mut phone, "/api/v1/events", "200 OK").await;
    let end = Instant::now() + IDLE * 3;
    while Instant::now() < end {
        let read = tokio::time::timeout(PING_EVERY * 2, phone.read(&mut [0; 4096])).await;
        assert!(read.expect("a ping").unwrap() > 0, "the stream was closed");
    }
}

#[test]
fn one_device_cannot_take_every_place() {
    let open = Arc::new(Open::default());
    let phone = |last: u8| IpAddr::from([192, 168, 1, last]);
    let mut held: Vec<Place> = (0..PER_DEVICE).map(|_| open.let_in(phone(1)).unwrap()).collect();
    assert!(open.let_in(phone(1)).is_none());
    assert!(open.let_in(phone(2)).is_some(), "another phone still gets in");
    held.pop();
    assert!(open.let_in(phone(1)).is_some(), "a closed connection gives its place back");
}

#[test]
fn many_devices_cannot_take_more_than_the_server_holds() {
    let open = Arc::new(Open::default());
    let phone = |last: usize| IpAddr::from([192, 168, 1, u8::try_from(last).unwrap()]);
    let held: Vec<Place> = (0..IN_ALL).map(|last| open.let_in(phone(last)).unwrap()).collect();
    assert!(open.let_in(phone(IN_ALL)).is_none());
    drop(held);
    assert!(open.0.lock().unwrap().is_empty());
}
