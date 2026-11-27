use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tower::util::{MapRequestLayer, MapResponseLayer};
use url::Url;

use crate::deepgram::{alternative_event, authorization, listen_url};
use crate::{SttConfig, SttError, TranscriptEvent};

/// A call carries 5 s of speech (160 KB) and Deepgram answers it in a second or two. Past
/// 8 s the link is dead, and on REST alone the operator is waiting to be told. The stop's
/// calls have their own 12 s limit around them.
pub(crate) const REQUEST_LIMIT: Duration = Duration::from_secs(8);

pub(crate) struct DeepgramRestClient {
    client: reqwest::Client,
    // Loading the system roots costs about 60 ms of CPU, so a new pool reuses this.
    tls: native_tls::TlsConnector,
    // True while a connect is in flight.
    connecting: Arc<AtomicBool>,
    timeout: Duration,
    authorization: HeaderValue,
    url: Url,
}

impl DeepgramRestClient {
    pub(crate) fn new(config: &SttConfig) -> Result<Self, SttError> {
        Self::with(config, "https://api.deepgram.com/v1/listen", REQUEST_LIMIT)
    }

    pub(crate) fn with(
        config: &SttConfig,
        endpoint: &str,
        timeout: Duration,
    ) -> Result<Self, SttError> {
        let tls = native_tls::TlsConnector::new().map_err(|error| {
            SttError::ConnectionFailed(format!("Could not start the REST client: {error}"))
        })?;
        let connecting = Arc::default();
        Ok(Self {
            client: build(timeout, &tls, &connecting)?,
            tls,
            connecting,
            timeout,
            authorization: authorization(config)?,
            url: listen_url(endpoint, config, false)?,
        })
    }

    /// The same endpoint on a new connection pool. After REST has worked, a link that then
    /// drops leaves a pooled connection that hangs for the whole limit instead of failing,
    /// so the stop sends its calls on a fresh one, at the cost of one more TLS handshake.
    pub(crate) fn fresh(&self) -> Result<Self, SttError> {
        let connecting = Arc::default();
        Ok(Self {
            client: build(self.timeout, &self.tls, &connecting)?,
            tls: self.tls.clone(),
            connecting,
            timeout: self.timeout,
            authorization: self.authorization.clone(),
            url: self.url.clone(),
        })
    }

    pub(crate) fn tls(&self) -> &native_tls::TlsConnector {
        &self.tls
    }

    /// Whether a connect is in flight. A call cut off while it is had not reached Deepgram.
    pub(crate) fn connecting(&self) -> bool {
        self.connecting.load(Ordering::Relaxed)
    }

    pub(crate) async fn transcribe(
        &self,
        pcm: Vec<u8>,
    ) -> Result<Option<TranscriptEvent>, SttError> {
        // A call dropped while connecting leaves the flag set, so each call starts clear.
        self.connecting.store(false, Ordering::Relaxed);
        let response = self
            .client
            .post(self.url.clone())
            .header("Authorization", self.authorization.clone())
            .header("Content-Type", "application/octet-stream")
            .body(pcm)
            .send()
            .await
            .map_err(failed)?;
        if !response.status().is_success() {
            return Err(SttError::Http(response.status().as_u16()));
        }
        // Read apart from parsing, so a body cut short is not blamed on Deepgram's answer.
        let body = response.bytes().await.map_err(failed)?;
        let response: Value = serde_json::from_slice(&body)
            .map_err(|error| SttError::ParseError(format!("Invalid REST response: {error}")))?;
        alternative_event(
            &response["results"]["channels"][0]["alternatives"][0],
            true,
            true,
        )
    }
}

/// A connect that failed is the link. A timeout is a slow answer, and anything else broke
/// the connection after it was made.
fn failed(error: reqwest::Error) -> SttError {
    let error = error.without_url();
    if error.is_connect() {
        SttError::ConnectionFailed(format!("REST request failed: {error}"))
    } else if error.is_timeout() {
        SttError::TimedOut
    } else {
        SttError::Dropped(format!("REST request failed: {error}"))
    }
}

fn build(
    timeout: Duration,
    tls: &native_tls::TlsConnector,
    connecting: &Arc<AtomicBool>,
) -> Result<reqwest::Client, SttError> {
    reqwest::Client::builder()
        .use_preconfigured_tls(tls.clone())
        .connector_layer(MapRequestLayer::new({
            let connecting = connecting.clone();
            move |uri| {
                connecting.store(true, Ordering::Relaxed);
                uri
            }
        }))
        .connector_layer(MapResponseLayer::new({
            let connecting = connecting.clone();
            move |connection| {
                connecting.store(false, Ordering::Relaxed);
                connection
            }
        }))
        .timeout(timeout)
        // A connect that takes half the limit never reached Deepgram. Without this
        // it ends as the whole-call timeout and looks like a slow answer.
        .connect_timeout(timeout / 2)
        .build()
        .map_err(|error| {
            SttError::ConnectionFailed(format!("Could not start the REST client: {error}"))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn a_call_cut_off_on_a_pooled_connection_was_not_connecting() {
        // One connection: the first call is answered and kept alive, the second never is.
        let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1/listen", http.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut stream, _) = http.accept().await.unwrap();
            let mut buf = [0; 4096];
            let _ = stream.read(&mut buf).await;
            let body = r#"{"results":{"channels":[{"alternatives":[{"transcript":"hi"}]}]}}"#;
            let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", body.len());
            stream.write_all(format!("{head}{body}").as_bytes()).await.unwrap();
            let _ = stream.read(&mut buf).await;
            std::future::pending::<()>().await;
        });
        let rest = DeepgramRestClient::with(&SttConfig::default(), &url, REQUEST_LIMIT).unwrap();
        rest.transcribe(vec![0; 4]).await.unwrap();
        // As a call dropped mid-connect earlier in the service leaves it.
        rest.connecting.store(true, Ordering::Relaxed);
        let cut = tokio::time::timeout(Duration::from_millis(300), rest.transcribe(vec![0; 4]));
        assert!(cut.await.is_err(), "the second call should hang");
        assert!(!rest.connecting(), "a cut-off pooled call reads as unreachable");
    }
}
