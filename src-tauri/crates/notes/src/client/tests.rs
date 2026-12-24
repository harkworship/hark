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
    CloudClient::new(TokenStore::new(&dir.0), url)
        .with_connect(|| reqwest::Client::builder().no_proxy().build())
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
async fn a_computer_with_no_secure_connection_still_opens_hark_cloud() {
    let dir = TempDir::new();
    seed(&dir, "a1", "r1", 900);
    // A header that can't be sent fails the client as TLS would.
    let client = CloudClient::new(TokenStore::new(&dir.0), DEFAULT_URL)
        .with_connect(|| reqwest::Client::builder().user_agent("\n").build());
    assert!(client.status().signed_in);
    let err = client.summarize(&request()).await.unwrap_err();
    assert_eq!(err.kind, Kind::Internal);
    assert!(err.message.contains("secure connection"), "{err}");
    assert!(client.status().signed_in);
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
    let c = client(&stub.url, &dir);
    c.remember_email("ama@example.com");
    c.summarize(&request()).await.unwrap();
    c.summarize(&request()).await.unwrap();
    assert_eq!(stub.count("/v1/auth/token"), 1, "the new one has time left");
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
    assert_eq!(saved.email.as_deref(), Some("ama@example.com"));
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
    for (status, name, kind) in [(500, "internal", Kind::Internal), (429, "busy", Kind::Busy)] {
        let stub = Stub::start(move |_| api_error(status, name)).await;
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", 5);
        let c = client(&stub.url, &dir);
        let err = c.summarize(&request()).await.unwrap_err();
        assert_eq!(err.kind, kind);
        assert!(c.status().signed_in, "{status}");
        assert_eq!(stored(&dir).unwrap().refresh_token, "r1");
    }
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
    assert_eq!(stored(&dir).unwrap().email.as_deref(), Some("ama@example.com"));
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
    assert_eq!(stored(&dir).unwrap().email.as_deref(), Some("ama@example.com"));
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
    // With time left, and with a refresh to make first.
    for expires_in in [900, 5] {
        let dir = TempDir::new();
        seed(&dir, "a1", "r1", expires_in);
        let c = client(&format!("http://127.0.0.1:{port}"), &dir);
        c.sign_out().await.unwrap();
        assert!(!c.status().signed_in, "{expires_in}");
        assert!(stored(&dir).is_none(), "{expires_in}");
    }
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
