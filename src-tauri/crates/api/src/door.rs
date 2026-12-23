//! How many connections the phone server holds open.
//!
//! Anyone on the church's Wi-Fi can connect before they show a key. Each connection is an
//! open file, and a Mac app starts with 256 of those. Without a limit, one broken or
//! unfriendly device could use them all up, and then Hark couldn't open a picture.
//!
//! A phone that walks out of the Wi-Fi says nothing, and its connections would stay open
//! for good. So one that carries nothing for a while is closed, and gives its place back.

use std::collections::HashMap;
use std::future::Future;
use std::io::{self, IoSlice};
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{ready, Context, Poll};
use std::time::Duration;

use axum::serve::Listener;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{Instant, Sleep};

/// A phone's browser opens six at most. This leaves room for a few phones that reach Hark
/// through one router.
pub const PER_DEVICE: usize = 32;
const IN_ALL: usize = 128;
/// How long a connection may carry nothing. The event stream sends a ping far more often.
pub const IDLE: Duration = Duration::from_secs(120);

/// How many each device has open.
#[derive(Default)]
struct Open(Mutex<HashMap<IpAddr, usize>>);

impl Open {
    fn let_in(self: &Arc<Self>, device: IpAddr) -> Option<Place> {
        let mut open = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let its = open.get(&device).copied().unwrap_or(0);
        if its >= PER_DEVICE || open.values().sum::<usize>() >= IN_ALL {
            return None;
        }
        open.insert(device, its + 1);
        drop(open);
        Some(Place { device, open: self.clone() })
    }
}

/// One connection's place, given back when the connection ends.
struct Place {
    device: IpAddr,
    open: Arc<Open>,
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut open = self.open.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(its) = open.get_mut(&self.device) {
            *its -= 1;
            if *its == 0 {
                open.remove(&self.device);
            }
        }
    }
}

/// A listener that closes a connection at once when its device, or the server, is full.
pub struct Door {
    listener: TcpListener,
    open: Arc<Open>,
    /// One was turned away already, so the log has it.
    said: bool,
}

impl Door {
    pub fn new(listener: TcpListener) -> Self {
        Self { listener, open: Arc::default(), said: false }
    }
}

impl Listener for Door {
    type Io = Connection;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Connection, SocketAddr) {
        loop {
            let (stream, from) = Listener::accept(&mut self.listener).await;
            if let Some(place) = self.open.let_in(from.ip()) {
                return (Connection::new(stream, place), from);
            }
            if !std::mem::replace(&mut self.said, true) {
                log::warn!("[REMOTE] Too many connections, so new ones from {} are closed for now", from.ip());
            }
        }
    }

    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.listener.local_addr()
    }
}

/// A connection that holds its place for as long as it's open, and ends once it's idle.
pub struct Connection {
    stream: TcpStream,
    _place: Place,
    /// When it last carried anything.
    used: Instant,
    /// Runs out no later than the connection has to end. Moving it on every read and
    /// write would cost more than looking at `used` when it does.
    alarm: Pin<Box<Sleep>>,
}

impl Connection {
    fn new(stream: TcpStream, place: Place) -> Self {
        Self { stream, _place: place, used: Instant::now(), alarm: Box::pin(tokio::time::sleep(IDLE)) }
    }

    fn poll_idle(&mut self, cx: &mut Context<'_>) -> Poll<()> {
        loop {
            ready!(self.alarm.as_mut().poll(cx));
            let ends = self.used + IDLE;
            if ends <= Instant::now() {
                return Poll::Ready(());
            }
            self.alarm.as_mut().reset(ends);
        }
    }

    fn note_use<T>(&mut self, done: Poll<io::Result<T>>) -> Poll<io::Result<T>> {
        if matches!(done, Poll::Ready(Ok(_))) {
            self.used = Instant::now();
        }
        done
    }
}

impl AsyncRead for Connection {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let read = Pin::new(&mut self.stream).poll_read(cx, buf);
        if read.is_pending() {
            // The server waits on a read for as long as a connection is open.
            ready!(self.poll_idle(cx));
            return Poll::Ready(Err(io::ErrorKind::TimedOut.into()));
        }
        self.note_use(read)
    }
}

impl AsyncWrite for Connection {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        let written = Pin::new(&mut self.stream).poll_write(cx, buf);
        self.note_use(written)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        let written = Pin::new(&mut self.stream).poll_write_vectored(cx, bufs);
        self.note_use(written)
    }

    fn is_write_vectored(&self) -> bool {
        self.stream.is_write_vectored()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
