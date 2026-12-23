//! The Hark Cloud client. It owns the sign-in: the tokens stay in this crate
//! and the store behind it, and callers only ever see results.
//!
//! Refresh tokens rotate, and the server ends the whole session if an old one
//! comes back. So every refresh goes through one lock, and a call that finds
//! the token already replaced by the one before it uses that result instead
//! of refreshing again.

use std::sync::{Mutex, MutexGuard, PoisonError};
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
    http: reqwest::Client,
    base: String,
    store: TokenStore,
    timeouts: Timeouts,
    /// Held across a refresh request, so only one is ever in flight.
    refresh_turn: tokio::sync::Mutex<()>,
    /// Held only for short, synchronous steps, never across an await.
    session: Mutex<Option<Session>>,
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
        let http = reqwest::Client::builder()
            .user_agent(concat!("Hark/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("the HTTP client's TLS backend failed to start");
        let session = store.load();
        Self {
            http,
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
    fn with_http(mut self, http: reqwest::Client) -> Self {
        self.http = http;
        self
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
            .http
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
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use serde_json::json;
    use uuid::Uuid;

    use super::*;
    use crate::store::tests::TempDir;
    use crate::testing::{Recorded, Reply, Stub};

    fn tokens(access: &str, refresh: &str) -> Reply {
        Reply::json(
            200,
            &json!({"access_token": access, "refresh_token": refresh, "expires_in": 900}),
        )
    }

    fn summary_reply() -> Reply {
        Reply::json(
            200,
            &json!({"title": "Grace", "points": ["One.", "Two."], "minutes_left": 41}),
        )
    }

    fn api_error(status: u16, kind: &str) -> Reply {
        Reply::json(
            status,
            &json!({"kind": kind, "message": format!("{kind} happened")}),
        )
    }

    fn request() -> SummaryRequest {
        SummaryRequest {
            sermon_id: Uuid::new_v4(),
            transcript: "Grace is enough.".into(),
            spoken_seconds: 12,
            heard: vec!["John 3:16".into()],
            title: None,
            points: vec![],
            kept: vec!["Mine.".into()],
            removed: vec![],
        }
    }

    fn client(url: &str, dir: &TempDir) -> CloudClient {
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        CloudClient::new(TokenStore::new(&dir.0), url).with_http(http)
    }

    fn seed(dir: &TempDir, access: &str, refresh: &str, expires_in: i64) {
        let at = now_secs().saturating_add_signed(expires_in);
        TokenStore::new(&dir.0)
            .save(&Session {
                access_token: access.into(),
                refresh_token: refresh.into(),
                expires_at: at,
                email: None,
            })
            .unwrap();
    }

    fn stored(dir: &TempDir) -> Option<Session> {
        TokenStore::new(&dir.0).load()
    }

    fn body_of(r: &Recorded) -> serde_json::Value {
        serde_json::from_str(&r.body).unwrap()
    }

    #[test]
    fn the_address_can_be_overridden_by_the_environment() {
        assert_eq!(resolve_base(None), DEFAULT_URL);
        assert_eq!(resolve_base(Some(String::new())), DEFAULT_URL);
        assert_eq!(resolve_base(Some("  ".into())), DEFAULT_URL);
        assert_eq!(
            resolve_base(Some("http://127.0.0.1:9/".into())),
            "http://127.0.0.1:9"
        );
    }

    #[tokio::test]
    async fn summarize_sends_the_bearer_and_the_body_and_reads_the_reply() {
        let stub = Stub::start(|_| summary_reply()).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let reply = client(&stub.url, &dir).summarize(&request()).await.unwrap();
        assert_eq!(reply.title, "Grace");
        assert_eq!(reply.points, ["One.", "Two."]);
        assert_eq!(reply.minutes_left, Some(41));
        let seen = stub.requests();
        assert_eq!(seen.len(), 1);
        assert_eq!(
            (seen[0].method.as_str(), seen[0].path.as_str()),
            ("POST", "/v1/summaries")
        );
        assert_eq!(seen[0].bearer.as_deref(), Some("a1"));
        let body = body_of(&seen[0]);
        assert_eq!(body["transcript"], "Grace is enough.");
        assert_eq!(body["spoken_seconds"], 12);
        assert_eq!(body["kept"][0], "Mine.");
        assert_eq!(body["heard"][0], "John 3:16");
    }

    #[tokio::test]
    async fn signed_out_makes_no_request() {
        let stub = Stub::start(|_| summary_reply()).await;
        let dir = TempDir::new();
        let err = client(&stub.url, &dir)
            .summarize(&request())
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::Unauthorized);
        assert!(stub.requests().is_empty());
    }

    #[tokio::test]
    async fn a_token_near_expiry_is_refreshed_first_and_the_new_pair_is_saved() {
        let stub = Stub::start(|r| match r.path.as_str() {
            "/v1/auth/token" => tokens("a2", "r2"),
            _ => summary_reply(),
        })
        .await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 30);
        client(&stub.url, &dir).summarize(&request()).await.unwrap();
        let seen = stub.requests();
        assert_eq!(seen[0].path, "/v1/auth/token");
        assert_eq!(body_of(&seen[0])["grant_type"], "refresh_token");
        assert_eq!(body_of(&seen[0])["refresh_token"], "r1");
        assert_eq!(seen[1].bearer.as_deref(), Some("a2"));
        let saved = stored(&dir).unwrap();
        assert_eq!(
            (saved.access_token.as_str(), saved.refresh_token.as_str()),
            ("a2", "r2")
        );
    }

    #[tokio::test]
    async fn a_fresh_token_is_not_refreshed() {
        let stub = Stub::start(|_| summary_reply()).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 300);
        client(&stub.url, &dir).summarize(&request()).await.unwrap();
        assert_eq!(stub.count("/v1/auth/token"), 0);
    }

    #[tokio::test]
    async fn a_401_refreshes_once_and_tries_again() {
        let stub = Stub::start(|r| match (r.path.as_str(), r.bearer.as_deref()) {
            ("/v1/auth/token", _) => tokens("a2", "r2"),
            (_, Some("a2")) => summary_reply(),
            _ => api_error(401, "unauthorized"),
        })
        .await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let reply = client(&stub.url, &dir).summarize(&request()).await.unwrap();
        assert_eq!(reply.title, "Grace");
        let paths: Vec<_> = stub.requests().into_iter().map(|r| r.path).collect();
        assert_eq!(paths, ["/v1/summaries", "/v1/auth/token", "/v1/summaries"]);
        assert_eq!(stored(&dir).unwrap().refresh_token, "r2");
    }

    #[tokio::test]
    async fn a_second_401_means_signed_out() {
        let stub = Stub::start(|r| match r.path.as_str() {
            "/v1/auth/token" => tokens("a2", "r2"),
            _ => api_error(401, "unauthorized"),
        })
        .await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let c = client(&stub.url, &dir);
        let err = c.summarize(&request()).await.unwrap_err();
        assert_eq!(err.kind, Kind::Unauthorized);
        assert!(!c.status().signed_in);
        assert!(stored(&dir).is_none());
        assert_eq!(stub.count("/v1/auth/token"), 1);
    }

    #[tokio::test]
    async fn a_rejected_refresh_drops_the_tokens() {
        for status in [400, 401, 403] {
            let stub = Stub::start(move |_| api_error(status, "unauthorized")).await;
            let dir = TempDir::new();
            seed(&dir, "a1", "r1", 5);
            let c = client(&stub.url, &dir);
            let err = c.summarize(&request()).await.unwrap_err();
            assert_eq!(err.kind, Kind::Unauthorized, "{status}");
            assert!(!c.status().signed_in);
            assert!(stored(&dir).is_none());
            assert_eq!(stub.count("/v1/summaries"), 0);
        }
    }

    #[tokio::test]
    async fn a_refresh_that_fails_for_other_reasons_keeps_the_tokens() {
        let stub = Stub::start(|_| api_error(500, "internal")).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 5);
        let c = client(&stub.url, &dir);
        let err = c.summarize(&request()).await.unwrap_err();
        assert_eq!(err.kind, Kind::Internal);
        assert!(c.status().signed_in);
        assert_eq!(stored(&dir).unwrap().refresh_token, "r1");
    }

    #[tokio::test]
    async fn two_calls_at_once_make_one_refresh() {
        // Like the server: a refresh token works once, and using an old one
        // ends the session.
        let valid = Arc::new(Mutex::new("r1".to_owned()));
        let ended = Arc::new(Mutex::new(false));
        let (v, e) = (valid.clone(), ended.clone());
        let stub = Stub::start(move |r| {
            if r.path == "/v1/auth/token" {
                let sent = body_of(r)["refresh_token"].as_str().unwrap().to_owned();
                let mut valid = v.lock().unwrap();
                if sent != *valid {
                    *e.lock().unwrap() = true;
                    return api_error(401, "unauthorized");
                }
                *valid = "r2".into();
                return tokens("a2", "r2").after(Duration::from_millis(80));
            }
            if r.bearer.as_deref() == Some("a2") {
                summary_reply()
            } else {
                api_error(401, "unauthorized")
            }
        })
        .await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 5);
        let c = client(&stub.url, &dir);
        let req = request();
        let (one, two) = tokio::join!(c.summarize(&req), c.summarize(&req));
        one.unwrap();
        two.unwrap();
        assert_eq!(stub.count("/v1/auth/token"), 1);
        assert!(!*ended.lock().unwrap());
        assert_eq!(stored(&dir).unwrap().refresh_token, "r2");
    }

    #[tokio::test]
    async fn two_calls_that_both_get_401_make_one_refresh() {
        let valid = Arc::new(Mutex::new("r1".to_owned()));
        let v = valid.clone();
        let stub = Stub::start(move |r| {
            if r.path == "/v1/auth/token" {
                let sent = body_of(r)["refresh_token"].as_str().unwrap().to_owned();
                let mut valid = v.lock().unwrap();
                if sent != *valid {
                    return api_error(401, "unauthorized");
                }
                *valid = "r2".into();
                return tokens("a2", "r2").after(Duration::from_millis(80));
            }
            if r.bearer.as_deref() == Some("a2") {
                summary_reply()
            } else {
                api_error(401, "unauthorized")
            }
        })
        .await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let c = client(&stub.url, &dir);
        let req = request();
        let (one, two) = tokio::join!(c.summarize(&req), c.summarize(&req));
        one.unwrap();
        two.unwrap();
        assert_eq!(stub.count("/v1/auth/token"), 1);
        assert!(c.status().signed_in);
    }

    #[tokio::test]
    async fn the_servers_errors_come_back_with_their_kind_and_reset_date() {
        let stub = Stub::start(|_| {
            Reply::json(
                402,
                &json!({"kind": "free_hour_used", "message": "used", "resets_at": "2026-12-01T00:00:00Z"}),
            )
        })
        .await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let err = client(&stub.url, &dir)
            .summarize(&request())
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::FreeHourUsed);
        assert_eq!(err.resets_at.as_deref(), Some("2026-12-01T00:00:00Z"));
    }

    #[tokio::test]
    async fn an_error_page_that_is_not_json_still_gets_a_kind() {
        let stub = Stub::start(|_| Reply::text(502, "<html>Bad gateway</html>")).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let err = client(&stub.url, &dir)
            .summarize(&request())
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::Upstream);
    }

    #[tokio::test]
    async fn a_success_with_a_body_that_is_not_a_summary_is_an_upstream_error() {
        let stub = Stub::start(|_| Reply::text(200, "hello")).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let err = client(&stub.url, &dir)
            .summarize(&request())
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::Upstream);
    }

    #[tokio::test]
    async fn no_server_is_offline() {
        let port = {
            let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            l.local_addr().unwrap().port()
        };
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let err = client(&format!("http://127.0.0.1:{port}"), &dir)
            .summarize(&request())
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::Offline);
        assert!(err.message.contains("Could not reach"));
    }

    #[tokio::test]
    async fn a_slow_server_times_out_as_offline_and_keeps_the_sign_in() {
        let stub = Stub::start(|_| summary_reply().after(Duration::from_millis(500))).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let c = client(&stub.url, &dir).with_timeouts(Timeouts {
            summary: Duration::from_millis(60),
            ..Timeouts::default()
        });
        let err = c.summarize(&request()).await.unwrap_err();
        assert_eq!(err.kind, Kind::Offline);
        assert!(err.message.contains("too long"));
        assert!(c.status().signed_in);
    }

    #[tokio::test]
    async fn a_transcript_over_the_limit_is_refused_without_a_request() {
        let stub = Stub::start(|_| summary_reply()).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let mut big = request();
        big.transcript = "é".repeat(MAX_TRANSCRIPT_CHARS + 1);
        let err = client(&stub.url, &dir).summarize(&big).await.unwrap_err();
        assert_eq!(err.kind, Kind::TooLong);
        assert!(stub.requests().is_empty());
        big.transcript = "é".repeat(MAX_TRANSCRIPT_CHARS);
        client(&stub.url, &dir).summarize(&big).await.unwrap();
    }

    fn account_json(email: &str) -> serde_json::Value {
        json!({
            "email": email,
            "church": {"id": "6f1c4e1e-0000-4000-8000-000000000001", "name": "Grace Chapel", "role": "operator"},
            "churches": [{"id": "6f1c4e1e-0000-4000-8000-000000000001", "name": "Grace Chapel", "role": "operator"}],
            "invites": [],
            "plan": {"kind": "active", "period_end": "2027-01-12T09:00:00Z", "renews": true},
            "summaries": {"used_minutes": 120, "total_minutes": 780, "resets_at": "2027-01-12T09:00:00Z"},
            "checked_at": "2026-12-12T09:00:00Z"
        })
    }

    #[tokio::test]
    async fn the_account_is_read_and_its_email_remembered() {
        let stub = Stub::start(|_| Reply::json(200, &account_json("ama@example.com"))).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let c = client(&stub.url, &dir);
        assert_eq!(c.status().email, None);
        let account = c.account().await.unwrap();
        assert_eq!(account.summaries.total_minutes, 780);
        assert_eq!(stub.requests()[0].method, "GET");
        assert_eq!(c.status().email.as_deref(), Some("ama@example.com"));
        assert_eq!(
            stored(&dir).unwrap().email.as_deref(),
            Some("ama@example.com")
        );
        assert_eq!(stored(&dir).unwrap().refresh_token, "r1");
    }

    #[tokio::test]
    async fn switching_church_posts_the_id_and_returns_the_account() {
        let stub = Stub::start(|_| Reply::json(200, &account_json("ama@example.com"))).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let id = Uuid::new_v4();
        let account = client(&stub.url, &dir).switch_church(id).await.unwrap();
        assert_eq!(account.email, "ama@example.com");
        let seen = stub.requests();
        assert_eq!(
            (seen[0].method.as_str(), seen[0].path.as_str()),
            ("POST", "/v1/session/church")
        );
        assert_eq!(seen[0].bearer.as_deref(), Some("a1"));
        assert_eq!(body_of(&seen[0])["church_id"], id.to_string());
    }

    #[tokio::test]
    async fn accepting_an_invite_posts_to_its_path_and_returns_the_account() {
        let stub = Stub::start(|_| Reply::json(200, &account_json("ama@example.com"))).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let id = Uuid::new_v4();
        let account = client(&stub.url, &dir).accept_invite(id).await.unwrap();
        assert_eq!(
            account.church.unwrap().role,
            crate::protocol::Role::Operator
        );
        let seen = stub.requests();
        assert_eq!(seen[0].method, "POST");
        assert_eq!(seen[0].path, format!("/v1/invites/{id}/accept"));
    }

    #[tokio::test]
    async fn declining_an_invite_accepts_an_empty_204() {
        let stub = Stub::start(|_| Reply::text(204, "")).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let id = Uuid::new_v4();
        client(&stub.url, &dir).decline_invite(id).await.unwrap();
        assert_eq!(stub.requests()[0].path, format!("/v1/invites/{id}/decline"));
    }

    #[tokio::test]
    async fn church_calls_pass_on_the_servers_failure() {
        let stub = Stub::start(|_| {
            Reply::json(
                404,
                &json!({"kind": "not_found", "message": "This invite has run out. Ask Kofi to send a new one."}),
            )
        })
        .await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let err = client(&stub.url, &dir)
            .accept_invite(Uuid::new_v4())
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::NotFound);
        assert!(err.message.contains("run out"));
        // A kind this version doesn't know still carries the message.
        let stub = Stub::start(|_| {
            Reply::json(409, &json!({"kind": "church_frozen", "message": "Paused."}))
        })
        .await;
        let err = client(&stub.url, &dir)
            .switch_church(Uuid::new_v4())
            .await
            .unwrap_err();
        assert_eq!((err.kind, err.message.as_str()), (Kind::Other, "Paused."));
    }

    #[tokio::test]
    async fn a_new_client_picks_up_the_saved_session() {
        let stub = Stub::start(|_| summary_reply()).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        assert!(client(&stub.url, &dir).status().signed_in);
    }

    #[tokio::test]
    async fn sign_in_runs_the_browser_round_trip_with_pkce() {
        let stub = Stub::start(|r| match r.path.as_str() {
            "/v1/auth/token" => tokens("a1", "r1"),
            _ => api_error(404, "bad_request"),
        })
        .await;
        let dir = TempDir::new();
        let c = client(&stub.url, &dir);
        let opened: Arc<Mutex<Option<String>>> = Arc::default();
        let seen = opened.clone();
        let (_keep, cancel) = oneshot::channel();
        c.sign_in(
            "Church laptop",
            move |url| {
                *seen.lock().unwrap() = Some(url.to_owned());
                let q: HashMap<_, _> = reqwest::Url::parse(url)
                    .unwrap()
                    .query_pairs()
                    .into_owned()
                    .collect();
                let back = format!("{}?code=grant-1&state={}", q["redirect_uri"], q["state"]);
                tokio::spawn(async move {
                    let http = reqwest::Client::builder().no_proxy().build().unwrap();
                    let page = http.get(back).send().await.unwrap().text().await.unwrap();
                    assert!(page.contains("You're signed in"));
                });
                Ok(())
            },
            cancel,
            Duration::from_secs(30),
        )
        .await
        .unwrap();

        let url = reqwest::Url::parse(opened.lock().unwrap().as_ref().unwrap()).unwrap();
        let q: HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(q["code_challenge_method"], "S256");
        assert!(q["redirect_uri"].starts_with("http://127.0.0.1:"));
        assert!(q["redirect_uri"].ends_with("/callback"));

        let seen = stub.requests();
        assert_eq!(seen.len(), 1);
        let body = body_of(&seen[0]);
        assert_eq!(body["grant_type"], "authorization_code");
        assert_eq!(body["code"], "grant-1");
        assert_eq!(body["device_name"], "Church laptop");
        assert_eq!(
            body["install_id"].as_str().unwrap(),
            TokenStore::new(&dir.0).install_id().unwrap().to_string()
        );
        assert_eq!(
            pkce::challenge(body["code_verifier"].as_str().unwrap()),
            q["code_challenge"]
        );
        assert!(c.status().signed_in);
        assert_eq!(stored(&dir).unwrap().refresh_token, "r1");
    }

    #[tokio::test]
    async fn sign_in_can_be_cancelled_and_then_asks_the_server_for_nothing() {
        let stub = Stub::start(|_| tokens("a1", "r1")).await;
        let dir = TempDir::new();
        let c = client(&stub.url, &dir);
        let (tx, cancel) = oneshot::channel();
        let err = c
            .sign_in(
                "x",
                move |_| {
                    tx.send(()).unwrap();
                    Ok(())
                },
                cancel,
                Duration::from_secs(30),
            )
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::Cancelled);
        assert!(stub.requests().is_empty());
        assert!(!c.status().signed_in);
    }

    #[tokio::test]
    async fn sign_in_says_so_when_the_browser_will_not_open() {
        let stub = Stub::start(|_| tokens("a1", "r1")).await;
        let dir = TempDir::new();
        let (_keep, cancel) = oneshot::channel();
        let err = client(&stub.url, &dir)
            .sign_in(
                "x",
                |_| Err("no browser".into()),
                cancel,
                Duration::from_secs(30),
            )
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::Internal);
        assert!(err.message.contains("could not open your browser"));
    }

    #[tokio::test]
    async fn sign_in_gives_up_after_the_wait() {
        let stub = Stub::start(|_| tokens("a1", "r1")).await;
        let dir = TempDir::new();
        let (_keep, cancel) = oneshot::channel();
        let err = client(&stub.url, &dir)
            .sign_in("x", |_| Ok(()), cancel, Duration::from_millis(50))
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::TimedOut);
    }

    #[tokio::test]
    async fn a_refused_code_exchange_is_reported_and_leaves_signed_out() {
        let stub = Stub::start(|_| api_error(401, "unauthorized")).await;
        let dir = TempDir::new();
        let c = client(&stub.url, &dir);
        let (_keep, cancel) = oneshot::channel();
        let err = c
            .sign_in(
                "x",
                |url| {
                    let q: HashMap<_, _> = reqwest::Url::parse(url)
                        .unwrap()
                        .query_pairs()
                        .into_owned()
                        .collect();
                    let back = format!("{}?code=bad&state={}", q["redirect_uri"], q["state"]);
                    tokio::spawn(async move {
                        let http = reqwest::Client::builder().no_proxy().build().unwrap();
                        let _ = http.get(back).send().await;
                    });
                    Ok(())
                },
                cancel,
                Duration::from_secs(30),
            )
            .await
            .unwrap_err();
        assert_eq!(err.kind, Kind::Unauthorized);
        assert!(!c.status().signed_in);
        assert!(stored(&dir).is_none());
    }

    #[tokio::test]
    async fn sign_out_tells_the_server_and_clears_here() {
        let stub = Stub::start(|_| Reply::text(204, "")).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let c = client(&stub.url, &dir);
        c.sign_out().await.unwrap();
        let seen = stub.requests();
        assert_eq!(seen[0].path, "/v1/auth/signout");
        assert_eq!(seen[0].bearer.as_deref(), Some("a1"));
        assert!(!c.status().signed_in);
        assert!(stored(&dir).is_none());
    }

    #[tokio::test]
    async fn sign_out_clears_here_even_when_the_server_cannot_be_reached() {
        let port = {
            let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            l.local_addr().unwrap().port()
        };
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 900);
        let c = client(&format!("http://127.0.0.1:{port}"), &dir);
        c.sign_out().await.unwrap();
        assert!(!c.status().signed_in);
        assert!(stored(&dir).is_none());
    }

    #[tokio::test]
    async fn sign_out_when_already_signed_out_is_fine() {
        let stub = Stub::start(|_| Reply::text(204, "")).await;
        let dir = TempDir::new();
        client(&stub.url, &dir).sign_out().await.unwrap();
        assert!(stub.requests().is_empty());
    }

    #[tokio::test]
    async fn signing_out_during_a_refresh_is_not_undone_by_it() {
        let stub = Stub::start(|r| match r.path.as_str() {
            "/v1/auth/token" => tokens("a2", "r2").after(Duration::from_millis(150)),
            _ => Reply::text(204, ""),
        })
        .await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 5);
        let c = Arc::new(client(&stub.url, &dir));
        let working = {
            let c = c.clone();
            tokio::spawn(async move { c.summarize(&request()).await })
        };
        let refreshing = async {
            while stub.count("/v1/auth/token") == 0 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(30), refreshing).await.expect("it refreshes the sign-in");
        *c.lock() = None;
        c.store.clear().unwrap();
        let err = working.await.unwrap().unwrap_err();
        assert_eq!(err.kind, Kind::Unauthorized);
        assert!(!c.status().signed_in);
        assert!(stored(&dir).is_none());
    }
}
