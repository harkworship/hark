//! The Hark Cloud client. It owns the sign-in: the tokens stay in this crate
//! and the store behind it, and callers only ever see results.
//!
//! Refresh tokens rotate, and the server ends the whole session if an old one
//! comes back. So every refresh goes through one lock, and a call that finds
//! the token already replaced by the one before it uses that result instead
//! of refreshing again.

use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::Serialize;
use tokio::sync::oneshot;
use uuid::Uuid;

use crate::error::{CloudError, Kind};
use crate::pkce;
use crate::protocol::{
    AccountReply, SummaryReply, SummaryRequest, SwitchChurch, TokenReply, TokenRequest,
    MAX_TRANSCRIPT_CHARS,
};
use crate::signin;
use crate::store::{Session, StoreError, TokenStore};

pub const DEFAULT_URL: &str = "https://hark.jtechinnovations.tech";
pub const URL_ENV: &str = "HARK_CLOUD_URL";

/// Refresh when the access token has less than this left.
const REFRESH_MARGIN_SECS: u64 = 60;

/// The address of Hark Cloud, or the one in `HARK_CLOUD_URL` if that is set.
pub fn base_url() -> String {
    resolve_base(std::env::var(URL_ENV).ok())
}

fn resolve_base(var: Option<String>) -> String {
    var.map(|v| v.trim().trim_end_matches('/').to_owned())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| DEFAULT_URL.to_owned())
}

/// How long each kind of call may take before it fails. Without a limit a
/// stalled network would leave the summary updating for good.
#[derive(Debug, Clone, Copy)]
pub struct Timeouts {
    pub summary: Duration,
    pub call: Duration,
    pub sign_out: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            summary: Duration::from_secs(60),
            call: Duration::from_secs(15),
            sign_out: Duration::from_secs(8),
        }
    }
}

/// What Settings can show without a network call.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Status {
    pub signed_in: bool,
    pub email: Option<String>,
}

pub struct CloudClient {
    /// Made by `connect` for the first request, so its TLS failing to start
    /// fails that request and not the launch.
    http: OnceLock<reqwest::Client>,
    connect: fn() -> reqwest::Result<reqwest::Client>,
    base: String,
    store: TokenStore,
    timeouts: Timeouts,
    /// Held across a refresh request, so only one is ever in flight.
    refresh_turn: tokio::sync::Mutex<()>,
    /// Held only for short, synchronous steps, never across an await.
    session: Mutex<Option<Session>>,
}

fn connect() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(concat!("Hark/", env!("CARGO_PKG_VERSION")))
        .build()
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn save_failed(e: &StoreError) -> CloudError {
    CloudError::internal(format!(
        "Hark could not save your sign-in on this computer ({e}). \
         Check that Hark can write to its data folder."
    ))
}

fn unreadable(e: &reqwest::Error) -> CloudError {
    log::warn!("Hark Cloud sent a reply that could not be read: {e}");
    CloudError::new(
        Kind::Upstream,
        "Hark Cloud sent a reply Hark could not read. Try again in a moment.",
    )
}

impl CloudClient {
    pub fn new(store: TokenStore, base: impl Into<String>) -> Self {
        let session = store.load();
        Self {
            http: OnceLock::new(),
            connect,
            base: base.into().trim_end_matches('/').to_owned(),
            store,
            timeouts: Timeouts::default(),
            refresh_turn: tokio::sync::Mutex::new(()),
            session: Mutex::new(session),
        }
    }

    #[must_use]
    pub fn with_timeouts(mut self, timeouts: Timeouts) -> Self {
        self.timeouts = timeouts;
        self
    }

    #[cfg(test)]
    fn with_connect(mut self, connect: fn() -> reqwest::Result<reqwest::Client>) -> Self {
        self.connect = connect;
        self
    }

    fn http(&self) -> Result<&reqwest::Client, CloudError> {
        if let Some(http) = self.http.get() {
            return Ok(http);
        }
        let http = (self.connect)().map_err(|e| {
            log::warn!("the HTTP client for Hark Cloud could not be made: {e:?}");
            CloudError::internal(
                "Hark could not set up a secure connection on this computer. \
                 Restart Hark, then try again.",
            )
        })?;
        Ok(self.http.get_or_init(|| http))
    }

    fn lock(&self) -> MutexGuard<'_, Option<Session>> {
        self.session.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn current(&self) -> Option<Session> {
        self.lock().clone()
    }

    pub fn status(&self) -> Status {
        let session = self.current();
        Status {
            signed_in: session.is_some(),
            email: session.and_then(|s| s.email),
        }
    }

    /// Forget the session, but only if it is still the one this refresh
    /// token belongs to. A newer sign-in is left alone.
    fn forget(&self, refresh_token: &str) {
        let mut guard = self.lock();
        if guard
            .as_ref()
            .is_some_and(|s| s.refresh_token == refresh_token)
        {
            *guard = None;
            if let Err(e) = self.store.clear() {
                log::warn!("could not remove the saved Hark Cloud session: {e}");
            }
        }
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        bearer: Option<&str>,
        body: Option<&serde_json::Value>,
        timeout: Duration,
    ) -> Result<reqwest::Response, CloudError> {
        let mut req = self
            .http()?
            .request(method, format!("{}{path}", self.base))
            .timeout(timeout);
        if let Some(token) = bearer {
            req = req.bearer_auth(token);
        }
        if let Some(body) = body {
            req = req.json(body);
        }
        req.send().await.map_err(|e| CloudError::from_send(&e))
    }

    /// A successful reply as `T`, or the failure it describes.
    async fn read<T: DeserializeOwned>(resp: reqwest::Response) -> Result<T, CloudError> {
        let status = resp.status();
        if status.is_success() {
            if status == reqwest::StatusCode::NO_CONTENT {
                // No body to read, so only `()` can be asked for.
                return serde_json::from_str("null").map_err(|e| {
                    CloudError::internal(format!("Hark expected a reply with content: {e}"))
                });
            }
            return resp.json().await.map_err(|e| unreadable(&e));
        }
        let body = resp.text().await.unwrap_or_default();
        Err(CloudError::from_response(status.as_u16(), &body))
    }

    /// The session with an access token that has time left, refreshing first
    /// if it does not.
    async fn fresh(&self) -> Result<Session, CloudError> {
        let session = self.current().ok_or_else(CloudError::signed_out)?;
        if session.expires_at > now_secs() + REFRESH_MARGIN_SECS {
            return Ok(session);
        }
        self.refresh(&session.refresh_token).await
    }

    /// Exchange the refresh token for a new pair. `seen` is the refresh token
    /// the caller found stale. If another call has replaced it by the time
    /// this one has its turn, that call's result is used and nothing is sent.
    async fn refresh(&self, seen: &str) -> Result<Session, CloudError> {
        let _turn = self.refresh_turn.lock().await;
        let current = self.current().ok_or_else(CloudError::signed_out)?;
        if current.refresh_token != seen {
            return Ok(current);
        }
        let request = serde_json::to_value(TokenRequest::RefreshToken {
            refresh_token: current.refresh_token,
        })
        .map_err(|e| CloudError::internal(e.to_string()))?;
        let resp = self
            .send(
                Method::POST,
                "/v1/auth/token",
                None,
                Some(&request),
                self.timeouts.call,
            )
            .await?;
        let status = resp.status();
        if status.is_success() {
            let reply: TokenReply = resp.json().await.map_err(|e| unreadable(&e))?;
            return self.rotate(&reply, seen);
        }
        let body = resp.text().await.unwrap_or_default();
        if matches!(status.as_u16(), 400 | 401 | 403) {
            self.forget(seen);
            return Err(CloudError::signed_out());
        }
        Err(CloudError::from_response(status.as_u16(), &body))
    }

    /// Save the new pair to disk, then replace the old one in memory. The old
    /// refresh token is dead on the server by now, so if the save fails the
    /// pair is still kept in memory and this run carries on.
    fn rotate(&self, reply: &TokenReply, seen: &str) -> Result<Session, CloudError> {
        let mut guard = self.lock();
        let Some(current) = guard.as_ref().filter(|s| s.refresh_token == seen) else {
            // Signed out while the refresh was in flight.
            return Err(CloudError::signed_out());
        };
        let next = Session {
            access_token: reply.access_token.clone(),
            refresh_token: reply.refresh_token.clone(),
            expires_at: now_secs() + reply.expires_in,
            email: current.email.clone(),
        };
        if let Err(e) = self.store.save(&next) {
            log::warn!("could not save the refreshed Hark Cloud session: {e}");
        }
        *guard = Some(next.clone());
        Ok(next)
    }

    /// A call that needs the account. On a 401 it refreshes once and tries
    /// once more, and a second 401 means signed out.
    async fn authed<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<&serde_json::Value>,
        timeout: Duration,
    ) -> Result<T, CloudError> {
        let session = self.fresh().await?;
        let resp = self
            .send(
                method.clone(),
                path,
                Some(&session.access_token),
                body,
                timeout,
            )
            .await?;
        if resp.status().as_u16() != 401 {
            return Self::read(resp).await;
        }
        let session = self.refresh(&session.refresh_token).await?;
        let resp = self
            .send(method, path, Some(&session.access_token), body, timeout)
            .await?;
        if resp.status().as_u16() == 401 {
            self.forget(&session.refresh_token);
            return Err(CloudError::signed_out());
        }
        Self::read(resp).await
    }

    /// Open the browser on the sign-in page and wait for it to come back.
    /// `open_browser` gets the address to open. Sending on `cancel`, or
    /// dropping it, stops the wait.
    pub async fn sign_in(
        &self,
        device_name: &str,
        open_browser: impl FnOnce(&str) -> Result<(), String>,
        cancel: oneshot::Receiver<()>,
        wait: Duration,
    ) -> Result<(), CloudError> {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| {
                CloudError::internal(format!("Hark could not listen for the sign-in: {e}"))
            })?;
        let port = listener
            .local_addr()
            .map_err(|e| CloudError::internal(e.to_string()))?
            .port();
        let redirect = format!("http://127.0.0.1:{port}/callback");
        let verifier = pkce::verifier();
        let state = pkce::state();
        let url = signin::signin_url(&self.base, &redirect, &state, &pkce::challenge(&verifier))?;
        open_browser(&url).map_err(|e| {
            CloudError::internal(format!(
                "Hark could not open your browser ({e}). Check that a web browser is installed."
            ))
        })?;
        let code = signin::wait_for_code(listener, &state, wait, cancel).await?;
        let install_id = self.store.install_id().map_err(|e| save_failed(&e))?;
        let request = serde_json::to_value(TokenRequest::AuthorizationCode {
            code,
            code_verifier: verifier,
            install_id,
            device_name: device_name.to_owned(),
        })
        .map_err(|e| CloudError::internal(e.to_string()))?;
        let resp = self
            .send(
                Method::POST,
                "/v1/auth/token",
                None,
                Some(&request),
                self.timeouts.call,
            )
            .await?;
        let reply: TokenReply = Self::read(resp).await?;
        let session = Session {
            access_token: reply.access_token,
            refresh_token: reply.refresh_token,
            expires_at: now_secs() + reply.expires_in,
            email: None,
        };
        self.store.save(&session).map_err(|e| save_failed(&e))?;
        *self.lock() = Some(session);
        Ok(())
    }

    /// Always signs out on this computer. Telling the server is best effort,
    /// so being offline never leaves the operator signed in. Fails only if
    /// the saved session could not be removed.
    pub async fn sign_out(&self) -> Result<(), CloudError> {
        let token = tokio::time::timeout(self.timeouts.sign_out, self.fresh())
            .await
            .ok()
            .and_then(Result::ok)
            .map(|s| s.access_token);
        *self.lock() = None;
        let cleared = self.store.clear().map_err(|e| {
            CloudError::internal(format!(
                "Hark could not remove your sign-in from this computer ({e})."
            ))
        });
        if let Some(token) = token {
            if let Err(e) = self
                .send(
                    Method::POST,
                    "/v1/auth/signout",
                    Some(&token),
                    None,
                    self.timeouts.sign_out,
                )
                .await
            {
                log::info!("could not tell Hark Cloud about the sign-out: {e}");
            }
        }
        cleared
    }

    pub async fn account(&self) -> Result<AccountReply, CloudError> {
        let account: AccountReply = self
            .authed(Method::GET, "/v1/account", None, self.timeouts.call)
            .await?;
        self.remember_email(&account.email);
        Ok(account)
    }

    /// Move this computer to another church the account belongs to.
    pub async fn switch_church(&self, church_id: Uuid) -> Result<AccountReply, CloudError> {
        let body = serde_json::to_value(SwitchChurch { church_id })
            .map_err(|e| CloudError::internal(e.to_string()))?;
        let account: AccountReply = self
            .authed(
                Method::POST,
                "/v1/session/church",
                Some(&body),
                self.timeouts.call,
            )
            .await?;
        self.remember_email(&account.email);
        Ok(account)
    }

    /// Join the church that invited this email.
    pub async fn accept_invite(&self, id: Uuid) -> Result<AccountReply, CloudError> {
        let account: AccountReply = self
            .authed(
                Method::POST,
                &format!("/v1/invites/{id}/accept"),
                None,
                self.timeouts.call,
            )
            .await?;
        self.remember_email(&account.email);
        Ok(account)
    }

    /// Turn an invite down. The server answers with no body.
    pub async fn decline_invite(&self, id: Uuid) -> Result<(), CloudError> {
        self.authed(
            Method::POST,
            &format!("/v1/invites/{id}/decline"),
            None,
            self.timeouts.call,
        )
        .await
    }

    /// Kept so Settings can name the account before the next call.
    fn remember_email(&self, email: &str) {
        let mut guard = self.lock();
        if let Some(session) = guard.as_mut().filter(|s| s.email.as_deref() != Some(email)) {
            session.email = Some(email.to_owned());
            if let Err(e) = self.store.save(session) {
                log::warn!("could not save the account email: {e}");
            }
        }
    }

    pub async fn summarize(&self, request: &SummaryRequest) -> Result<SummaryReply, CloudError> {
        if request.transcript.chars().count() > MAX_TRANSCRIPT_CHARS {
            return Err(CloudError::new(
                Kind::TooLong,
                "The sermon is too long to summarise in one go.",
            ));
        }
        let body =
            serde_json::to_value(request).map_err(|e| CloudError::internal(e.to_string()))?;
        self.authed(
            Method::POST,
            "/v1/summaries",
            Some(&body),
            self.timeouts.summary,
        )
        .await
    }
}

#[cfg(test)]
mod tests;
