use std::time::Duration;

use serde_json::Value;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use url::Url;

use crate::deepgram::{alternative_event, authorization, listen_url};
use crate::{SttConfig, SttError, TranscriptEvent};

pub(crate) struct DeepgramRestClient {
    client: reqwest::Client,
    authorization: HeaderValue,
    url: Url,
}

impl DeepgramRestClient {
    pub(crate) fn new(config: &SttConfig) -> Result<Self, SttError> {
        Self::with(
            config,
            "https://api.deepgram.com/v1/listen",
            Duration::from_secs(20),
        )
    }

    pub(crate) fn with(
        config: &SttConfig,
        endpoint: &str,
        timeout: Duration,
    ) -> Result<Self, SttError> {
        Ok(Self {
            client: reqwest::Client::builder()
                .timeout(timeout)
                .build()
                .map_err(|error| {
                    SttError::ConnectionFailed(format!("Could not start the REST client: {error}"))
                })?,
            authorization: authorization(config)?,
            url: listen_url(endpoint, config, false)?,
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
                SttError::ConnectionFailed(format!("REST request failed: {}", error.without_url()))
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
