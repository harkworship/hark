//! The browser half of sign-in: the link to open, and the one-shot listener on
//! this computer that the browser is sent back to.

use std::time::Duration;

use reqwest::Url;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};

use crate::error::{CloudError, Kind};

/// A connection that sends nothing is dropped after this, so a browser that
/// opens a spare socket does not hold the listener.
const READ_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REQUEST_BYTES: usize = 8 * 1024;

/// The page in the browser to sign in on.
pub fn signin_url(
    base: &str,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
) -> Result<String, CloudError> {
    let mut url = Url::parse(&format!("{base}/signin"))
        .map_err(|e| CloudError::internal(format!("The Hark Cloud address is not valid: {e}")))?;
    url.query_pairs_mut()
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("state", state)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    Ok(url.into())
}

/// What one request to the listener means.
#[derive(Debug, PartialEq, Eq)]
pub enum Callback {
    /// Not the redirect. Browsers ask for a favicon and the like.
    Other,
    /// The redirect, but not the one Hark started.
    WrongState,
    /// The redirect, and the server refused or the operator said no.
    Denied,
    Code(String),
}

/// `target` is the request target of a GET, like `/callback?code=..&state=..`.
pub fn read_callback(target: &str, expected_state: &str) -> Callback {
    let Ok(url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
        return Callback::Other;
    };
    if url.path() != "/callback" {
        return Callback::Other;
    }
    let (mut code, mut state, mut error) = (None, None, false);
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            "error" => error = true,
            _ => {}
        }
    }
    if state.as_deref() != Some(expected_state) {
        return Callback::WrongState;
    }
    match code {
        Some(c) if !error && !c.is_empty() => Callback::Code(c),
        _ => Callback::Denied,
    }
}

fn page(headline: &str) -> String {
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <title>Hark</title></head>\
         <body style=\"font-family:system-ui,sans-serif;max-width:28rem;margin:20vh auto;padding:0 1rem;\
         text-align:center\"><h1 style=\"font-size:1.25rem\">{headline}</h1></body></html>"
    )
}

async fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\n\
         Content-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(body.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// The request target of the first line, if this is a GET.
async fn read_target(stream: &mut (impl AsyncRead + Unpin)) -> Option<String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    let read = async {
        while buf.len() < MAX_REQUEST_BYTES && !buf.windows(2).any(|w| w == b"\r\n") {
            match stream.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
            }
        }
    };
    tokio::time::timeout(READ_TIMEOUT, read).await.ok()?;
    let line = String::from_utf8_lossy(&buf);
    let line = line.lines().next()?;
    let mut parts = line.split(' ');
    let method = parts.next()?;
    let target = parts.next()?;
    (method == "GET").then(|| target.to_owned())
}

async fn serve(
    mut stream: TcpStream,
    state: String,
    done: mpsc::Sender<Result<String, CloudError>>,
) {
    let Some(target) = read_target(&mut stream).await else {
        return;
    };
    match read_callback(&target, &state) {
        Callback::Other => respond(&mut stream, "404 Not Found", &page("Not found")).await,
        Callback::WrongState => {
            let body = page(
                "That sign-in did not match the one Hark started. \
                 Go back to Hark and press Sign in again.",
            );
            respond(&mut stream, "400 Bad Request", &body).await;
        }
        Callback::Denied => {
            let body = page("Sign-in did not finish. You can go back to Hark and try again.");
            respond(&mut stream, "200 OK", &body).await;
            let _ = done
                .send(Err(CloudError::new(
                    Kind::Refused,
                    "Hark Cloud did not sign you in. Try again.",
                )))
                .await;
        }
        Callback::Code(code) => {
            respond(
                &mut stream,
                "200 OK",
                &page("You're signed in. You can go back to Hark."),
            )
            .await;
            let _ = done.send(Ok(code)).await;
        }
    }
}

/// Wait for the one good redirect. A request with the wrong state gets a 400
/// and is ignored, so a stray page on this computer cannot end the sign-in.
/// Dropping `cancel`, or sending on it, cancels.
pub async fn wait_for_code(
    listener: TcpListener,
    state: &str,
    wait: Duration,
    mut cancel: oneshot::Receiver<()>,
) -> Result<String, CloudError> {
    let (tx, mut rx) = mpsc::channel(4);
    let deadline = tokio::time::sleep(wait);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => {
                    tokio::spawn(serve(stream, state.to_owned(), tx.clone()));
                }
                Err(e) => {
                    return Err(CloudError::internal(format!(
                        "Hark couldn't listen for the sign-in: {e}"
                    )));
                }
            },
            Some(result) = rx.recv() => return result,
            _ = &mut cancel => return Err(CloudError::cancelled()),
            () = &mut deadline => {
                return Err(CloudError::new(
                    Kind::TimedOut,
                    "Sign-in was not finished in the browser. Press Sign in to try again.",
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_address_that_comes_in_pieces_is_read_to_the_end_of_its_line() {
        // Eight bytes at a time.
        let (mut browser, mut hark) = tokio::io::duplex(8);
        let asked = b"GET /callback?code=abc&state=st HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        // Hark stops at the end of the line, so what the browser says after it may wait.
        tokio::spawn(async move { browser.write_all(asked).await });
        let target = read_target(&mut hark).await;
        assert_eq!(target.as_deref(), Some("/callback?code=abc&state=st"));
    }

    #[test]
    fn the_link_carries_the_pkce_and_redirect_parts() {
        let url = signin_url(
            "https://cloud.example",
            "http://127.0.0.1:5555/callback",
            "st",
            "ch",
        )
        .unwrap();
        let url = Url::parse(&url).unwrap();
        assert_eq!(url.path(), "/signin");
        let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:5555/callback");
        assert_eq!(q["state"], "st");
        assert_eq!(q["code_challenge"], "ch");
        assert_eq!(q["code_challenge_method"], "S256");
    }

    #[test]
    fn a_bad_base_is_an_error_not_a_panic() {
        assert!(signin_url("not a url", "x", "s", "c").is_err());
    }

    #[test]
    fn callback_with_the_right_state_gives_the_code() {
        assert_eq!(
            read_callback("/callback?code=abc%2B1&state=s1", "s1"),
            Callback::Code("abc+1".into())
        );
        assert_eq!(
            read_callback("/callback?state=s1&code=abc", "s1"),
            Callback::Code("abc".into())
        );
    }

    #[test]
    fn callback_with_another_state_is_rejected() {
        assert_eq!(
            read_callback("/callback?code=abc&state=other", "s1"),
            Callback::WrongState
        );
        assert_eq!(
            read_callback("/callback?code=abc", "s1"),
            Callback::WrongState
        );
    }

    #[test]
    fn callback_with_an_error_or_no_code_is_denied() {
        assert_eq!(
            read_callback("/callback?error=access_denied&state=s1", "s1"),
            Callback::Denied
        );
        assert_eq!(read_callback("/callback?state=s1", "s1"), Callback::Denied);
        assert_eq!(
            read_callback("/callback?code=&state=s1", "s1"),
            Callback::Denied
        );
        assert_eq!(
            read_callback("/callback?code=abc&error=access_denied&state=s1", "s1"),
            Callback::Denied
        );
    }

    #[test]
    fn other_paths_are_not_the_callback() {
        assert_eq!(read_callback("/favicon.ico", "s1"), Callback::Other);
        assert_eq!(
            read_callback("/callback/extra?code=a&state=s1", "s1"),
            Callback::Other
        );
        assert_eq!(read_callback("//evil.example/x", "s1"), Callback::Other);
    }

    async fn get(port: u16, target: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s.write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
            .await
            .unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        out
    }

    async fn listen() -> (TcpListener, u16) {
        let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = l.local_addr().unwrap().port();
        (l, port)
    }

    const LONG: Duration = Duration::from_secs(30);

    #[tokio::test]
    async fn the_listener_hands_over_the_code_and_shows_a_page() {
        let (l, port) = listen().await;
        let (_keep, cancel) = oneshot::channel();
        let task = tokio::spawn(async move { wait_for_code(l, "s1", LONG, cancel).await });
        let reply = get(port, "/callback?code=grant&state=s1").await;
        assert!(reply.starts_with("HTTP/1.1 200"));
        assert!(reply.contains("You're signed in. You can go back to Hark."));
        assert_eq!(task.await.unwrap().unwrap(), "grant");
    }

    #[tokio::test]
    async fn a_wrong_state_gets_400_and_the_wait_goes_on() {
        let (l, port) = listen().await;
        let (_keep, cancel) = oneshot::channel();
        let task = tokio::spawn(async move { wait_for_code(l, "s1", LONG, cancel).await });
        let bad = get(port, "/callback?code=stolen&state=nope").await;
        assert!(bad.starts_with("HTTP/1.1 400"));
        let other = get(port, "/favicon.ico").await;
        assert!(other.starts_with("HTTP/1.1 404"));
        assert!(!task.is_finished());
        get(port, "/callback?code=grant&state=s1").await;
        assert_eq!(task.await.unwrap().unwrap(), "grant");
    }

    #[tokio::test]
    async fn a_refusal_ends_the_wait() {
        let (l, port) = listen().await;
        let (_keep, cancel) = oneshot::channel();
        let task = tokio::spawn(async move { wait_for_code(l, "s1", LONG, cancel).await });
        get(port, "/callback?error=access_denied&state=s1").await;
        assert_eq!(task.await.unwrap().unwrap_err().kind, Kind::Refused);
    }

    #[tokio::test]
    async fn cancelling_ends_the_wait() {
        let (l, _port) = listen().await;
        let (tx, cancel) = oneshot::channel();
        let task = tokio::spawn(async move { wait_for_code(l, "s1", LONG, cancel).await });
        tx.send(()).unwrap();
        assert_eq!(task.await.unwrap().unwrap_err().kind, Kind::Cancelled);
    }

    #[tokio::test]
    async fn dropping_the_cancel_sender_cancels() {
        let (l, _port) = listen().await;
        let (tx, cancel) = oneshot::channel::<()>();
        drop(tx);
        let err = wait_for_code(l, "s1", LONG, cancel).await.unwrap_err();
        assert_eq!(err.kind, Kind::Cancelled);
    }

    #[tokio::test]
    async fn nobody_coming_back_times_out() {
        let (l, _port) = listen().await;
        let (_keep, cancel) = oneshot::channel();
        let err = wait_for_code(l, "s1", Duration::from_millis(50), cancel)
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::TimedOut);
    }
}
