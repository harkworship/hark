use std::time::Duration;

use serde_json::Value;
use tokio_tungstenite::tungstenite::http::HeaderValue;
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
        Ok(Self {
            client: build(timeout, &tls)?,
            tls,
            timeout,
            authorization: authorization(config)?,
            url: listen_url(endpoint, config, false)?,
        })
    }

    /// The same endpoint on a new connection pool. After REST has worked, a link that then
    /// drops leaves a pooled connection that hangs for the whole limit instead of failing,
    /// so the stop sends its calls on a fresh one, at the cost of one more TLS handshake.
    pub(crate) fn fresh(&self) -> Result<Self, SttError> {
        Ok(Self {
            client: build(self.timeout, &self.tls)?,
            tls: self.tls.clone(),
            timeout: self.timeout,
            authorization: self.authorization.clone(),
            url: self.url.clone(),
        })
    }

    pub(crate) async fn transcribe(
        &self,
        pcm: Vec<u8>,
    ) -> Result<Option<TranscriptEvent>, SttError> {
        let response = self
            .client
            .post(self.url.clone())
            .header("Authorization", self.authorization.clone())
            .header("Content-Type", "application/octet-stream")
            .body(pcm)
            .send()
            .await
            .map_err(|error| {
                let error = error.without_url();
                if error.is_connect() {
                    return SttError::ConnectionFailed(format!("REST request failed: {error}"));
                }
                if error.is_timeout() {
                    return SttError::TimedOut;
                }
                SttError::Dropped(format!("REST request failed: {error}"))
            })?;
        if !response.status().is_success() {
            return Err(SttError::Http(response.status().as_u16()));
        }
        let response: Value = response
            .json()
            .await
            .map_err(|error| SttError::ParseError(format!("Invalid REST response: {error}")))?;
        alternative_event(
            &response["results"]["channels"][0]["alternatives"][0],
            true,
            true,
        )
    }
}

fn build(timeout: Duration, tls: &native_tls::TlsConnector) -> Result<reqwest::Client, SttError> {
    reqwest::Client::builder()
        .use_preconfigured_tls(tls.clone())
        .timeout(timeout)
        // A connect that takes half the limit never reached Deepgram. Without this
        // it ends as the whole-call timeout and looks like a slow answer.
        .connect_timeout(timeout / 2)
        .build()
        .map_err(|error| {
            SttError::ConnectionFailed(format!("Could not start the REST client: {error}"))
        })
}
