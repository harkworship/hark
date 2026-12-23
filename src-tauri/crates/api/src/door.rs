//! How many connections the phone server holds open.
//!
//! Anyone on the church's Wi-Fi can connect before they show a key. Each connection is an
//! open file, and a Mac app starts with 256 of those. Without a limit, one broken or
//! unfriendly device could use them all up, and then Hark couldn't open a picture.

use std::collections::HashMap;
use std::io::{self, IoSlice};
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};

use axum::serve::Listener;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};

/// A phone's browser opens six at most. This leaves room for a few phones that reach Hark
/// through one router.
pub const PER_DEVICE: usize = 32;
const IN_ALL: usize = 128;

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
}

impl Door {
    pub fn new(listener: TcpListener) -> Self {
        Self { listener, open: Arc::default() }
    }
}

impl Listener for Door {
    type Io = Connection;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Connection, SocketAddr) {
        loop {
            let (stream, from) = Listener::accept(&mut self.listener).await;
            if let Some(place) = self.open.let_in(from.ip()) {
                return (Connection { stream, _place: place }, from);
            }
            log::debug!("[REMOTE] Too many connections, closed one from {from}");
        }
    }

    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.listener.local_addr()
    }
}

/// A connection that holds its place for as long as it's open.
pub struct Connection {
    stream: TcpStream,
    _place: Place,
}

impl AsyncRead for Connection {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_read(cx, buf)
    }
}

impl AsyncWrite for Connection {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(cx, buf)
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
        Pin::new(&mut self.stream).poll_write_vectored(cx, bufs)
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
