use std::sync::{Arc, Mutex, PoisonError, RwLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use crate::command::{allowed, Asked, ByRole, CommandSink, RemoteCommand, Role, Source};
use crate::error::CommandError;
use crate::pairing::{Attempt, CodeInfo, CodeStore};
use crate::search::{clean_query, SearchKind, Searcher};
use crate::status::{SharedStatus, StatusSnapshot};

/// Whether the server may still act on requests. Graceful shutdown lets
/// requests already in flight finish, so a stop closes this first. A request
/// that got past the key check before the stop is then refused, not run.
#[derive(Clone)]
pub(crate) struct Gate(Arc<RwLock<bool>>);

impl Gate {
    pub(crate) fn new() -> Self {
        Self(Arc::new(RwLock::new(true)))
    }

    /// Refuse every request from now on. Waits for a command being
    /// sent right now, so none runs after this returns.
    pub(crate) fn close(&self) {
        *self.0.write().unwrap_or_else(PoisonError::into_inner) = false;
    }

    /// Run `act` only while the gate is open. Holds the gate while it runs.
    pub(crate) fn run<T>(&self, act: impl FnOnce() -> T) -> Option<T> {
        let open = self.0.read().unwrap_or_else(PoisonError::into_inner);
        open.then(act)
    }
}

/// How many lookups may run at once. Each one is a few milliseconds, so more
/// than this means a phone is flooding, not typing.
const SEARCHES_AT_ONCE: usize = 4;

/// How a phone reached Hark.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Via {
    Lan,
    Relay,
}

/// The state of the link to the relay.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum RelayState {
    #[default]
    Off,
    Connecting,
    /// `url` is the phone link through the relay at the time it connected.
    Connected { url: String },
    Failed { error: String },
}

/// Connected phones, by role: open event streams that sent a role.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct ClientCounts {
    pub preacher: u32,
    pub operator: u32,
}

impl ClientCounts {
    fn slot(&mut self, role: Role) -> &mut u32 {
        match role {
            Role::Preacher => &mut self.preacher,
            Role::Operator => &mut self.operator,
        }
    }

    fn plus(self, other: Self) -> Self {
        Self {
            preacher: self.preacher.saturating_add(other.preacher),
            operator: self.operator.saturating_add(other.operator),
        }
    }
}

/// The biggest picture the hub keeps. A 720 px wide JPEG is far smaller; this
/// only guards the relay, which refuses messages over 1 MiB.
pub const MAX_PICTURE_BYTES: usize = 768 * 1024;

/// What the live picture is right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PictureState {
    /// There is a JPEG to fetch.
    Ok,
    /// The main screen is not open in Hark.
    Closed,
    /// Hark could not capture the main screen.
    Failed,
}

impl PictureState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Closed => "closed",
            Self::Failed => "failed",
        }
    }
}

/// The small part of the picture phones hear about: which one it is, and
/// whether there is one. Phones fetch the bytes only when `seq` is new.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct PictureInfo {
    pub seq: u64,
    pub state: PictureState,
    /// The `screen_rev` a JPEG was taken at. A phone shows it only while the
    /// status still has that `screen_rev`, so a picture of the last item never
    /// passes for the one on screen now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rev: Option<u64>,
}

/// What the capture loop hands the hub.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PictureUpdate {
    /// A new JPEG, and the `screen_rev` it was taken at.
    Frame(Vec<u8>, u64),
    Closed,
    Failed,
}

/// The latest picture, kept apart from the status snapshot so a JPEG never
/// rides along with every status change.
#[derive(Default)]
struct PictureSlot {
    /// Counts up across the whole run, also over a clear, so a phone that
    /// saw seq 5 never mistakes a later picture for the same one.
    seq: u64,
    current: Option<(PictureInfo, Option<Arc<Vec<u8>>>)>,
}

/// Something the app tells the frontend. `Notice::event` is its event name
/// and payload.
#[derive(Debug, Clone, PartialEq)]
pub enum Notice {
    Clients(ClientCounts),
    /// `role`'s code changed or went away outside `new_code`.
    Code(Role, Option<CodeInfo>),
    /// `role`'s code was retired for too many wrong tries. The frontend must
    /// not make a new one at once, or guessing would never end.
    CodeRetired(Role),
    /// `run` numbers the relay link the state belongs to. A late notice from
    /// an older run must not undo a newer one.
    Relay { run: u64, state: RelayState },
    /// A phone paired, and got this role.
    Paired(Via, Role),
}

impl Notice {
    pub fn event(&self) -> (&'static str, Value) {
        match self {
            Self::Clients(counts) => ("remote:clients", json!(counts)),
            Self::Code(role, code) => ("remote:code", json!({ "role": role.as_str(), "code": code })),
            Self::CodeRetired(role) => ("remote:code_retired", json!({ "role": role.as_str() })),
            Self::Relay { run, state } => {
                let payload = match state {
                    RelayState::Off => json!({ "state": "off", "run": run }),
                    RelayState::Connecting => json!({ "state": "connecting", "run": run }),
                    RelayState::Connected { url } => json!({ "state": "connected", "url": url, "run": run }),
                    RelayState::Failed { error } => json!({ "state": "failed", "error": error, "run": run }),
                };
                ("remote:relay", payload)
            }
            Self::Paired(via, role) => {
                let source = match via {
                    Via::Lan => "lan",
                    Via::Relay => "relay",
                };
                ("remote:paired", json!({ "source": source, "role": role.as_str() }))
            }
        }
    }
}

/// Where notices go. The app turns them into Tauri events.
pub type Notify = Arc<dyn Fn(Notice) + Send + Sync>;

/// A reply to a pair or control request, the same for LAN and relay.
#[derive(Debug, Clone, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub body: Value,
}

impl Reply {
    fn new(status: u16, body: Value) -> Self {
        Self { status, body }
    }

    fn off() -> Self {
        Self::new(503, json!({ "success": false, "error": "Remote is off" }))
    }
}

#[derive(Default)]
struct Clients {
    lan: ClientCounts,
    relay: ClientCounts,
    /// Bumped by Disconnect all, so the guards of streams it ended don't
    /// take away counts that were already zeroed.
    epoch: u64,
}

/// Everything one run of the phone server shares: the session keys, the codes,
/// the snapshot, the connected phones. The LAN server and the relay link both
/// work through it, so policy, pairing limits and logging are the same for each.
pub struct Hub {
    sink: Arc<dyn CommandSink>,
    pub(crate) gate: Gate,
    /// One key for each role. The operator's is the one scripts and Stream Deck use.
    key: watch::Sender<ByRole<Arc<str>>>,
    pub(crate) status: SharedStatus,
    code: watch::Sender<ByRole<Option<CodeInfo>>>,
    codes: Mutex<CodeStore>,
    clients: Mutex<Clients>,
    /// Operator phones, LAN and relay together. The capture loop waits on it.
    operators: watch::Sender<u32>,
    picture: Mutex<PictureSlot>,
    picture_info: watch::Sender<Option<PictureInfo>>,
    /// The newest relay run's number and state.
    relay: Mutex<(u64, RelayState)>,
    notify: Notify,
    stopped: watch::Sender<bool>,
    /// The relay host id and token. They change every time the relay starts,
    /// because the relay closes a host id for good when Hark says bye.
    relay_id: Mutex<(String, String)>,
    /// Where Search looks things up. `None` in a build with no databases.
    searcher: Option<Searcher>,
    /// Lookups running now. A phone typing fast can't queue more than a few.
    searching: Arc<tokio::sync::Semaphore>,
    /// Tests wait on it for a request to get past the key check.
    #[cfg(test)]
    pub(crate) admitted: tokio::sync::Notify,
}

impl Hub {
    pub(crate) fn new(
        operator_key: String,
        sink: Arc<dyn CommandSink>,
        status: SharedStatus,
        notify: Notify,
        searcher: Option<Searcher>,
    ) -> Arc<Self> {
        Arc::new(Self {
            sink,
            gate: Gate::new(),
            key: watch::channel(ByRole { preacher: Arc::from(new_key()), operator: Arc::from(operator_key) }).0,
            status,
            code: watch::channel(ByRole::default()).0,
            codes: Mutex::new(CodeStore::new()),
            clients: Mutex::new(Clients::default()),
            operators: watch::channel(0).0,
            picture: Mutex::new(PictureSlot::default()),
            picture_info: watch::channel(None).0,
            relay: Mutex::new((0, RelayState::Off)),
            notify,
            stopped: watch::channel(false).0,
            relay_id: Mutex::new((uuid::Uuid::new_v4().simple().to_string(), new_key())),
            searcher,
            searching: Arc::new(tokio::sync::Semaphore::new(SEARCHES_AT_ONCE)),
            #[cfg(test)]
            admitted: tokio::sync::Notify::new(),
        })
    }

    pub(crate) fn notify(&self, notice: Notice) {
        (self.notify)(notice);
    }

    /// The operator's key. Phones send it in `X-Hark-Key`, and so do scripts.
    pub fn key(&self) -> String {
        self.key_for(Role::Operator)
    }

    /// The key a phone with this role uses.
    pub fn key_for(&self, role: Role) -> String {
        self.key.borrow().get(role).to_string()
    }

    /// Which role's key `given` is, with the key as the hub holds it now. Both
    /// are compared whatever the answer, so the time taken says nothing.
    pub(crate) fn key_role(&self, given: &[u8]) -> Option<(Role, Arc<str>)> {
        let keys = self.key.borrow();
        let preacher = same_secret(given, keys.preacher.as_bytes());
        let operator = same_secret(given, keys.operator.as_bytes());
        if preacher {
            Some((Role::Preacher, keys.preacher.clone()))
        } else if operator {
            Some((Role::Operator, keys.operator.clone()))
        } else {
            None
        }
    }

    /// Which role's key has this hash, as the relay sends it with a command.
    pub(crate) fn key_role_of_hash(&self, hash: &str) -> Option<Role> {
        let keys = self.key.borrow();
        let hit = |key: &str| same_secret(hash.as_bytes(), sha256_hex(key).as_bytes());
        let (preacher, operator) = (hit(&keys.preacher), hit(&keys.operator));
        if preacher {
            Some(Role::Preacher)
        } else if operator {
            Some(Role::Operator)
        } else {
            None
        }
    }

    /// The hash of each role's key, from one look at the keys.
    pub(crate) fn key_hashes(&self) -> ByRole<String> {
        let keys = self.key.borrow();
        ByRole { preacher: sha256_hex(&keys.preacher), operator: sha256_hex(&keys.operator) }
    }

    pub(crate) fn key_now(&self, role: Role) -> Arc<str> {
        self.key.borrow().get(role).clone()
    }

    pub(crate) fn watch_key(&self) -> watch::Receiver<ByRole<Arc<str>>> {
        self.key.subscribe()
    }

    /// This run's id on the relay.
    pub fn host(&self) -> String {
        self.relay_id.lock().unwrap_or_else(PoisonError::into_inner).0.clone()
    }

    /// The secret that proves to the relay this is the run that made `host`.
    #[cfg(test)]
    pub(crate) fn token(&self) -> String {
        self.relay_id.lock().unwrap_or_else(PoisonError::into_inner).1.clone()
    }

    /// Start a new identity for the relay and return it. Called each time the
    /// relay starts, so an earlier `bye` can't lock this run out, and when the
    /// relay says the one in use is over.
    pub(crate) fn rotate_relay_identity(&self) -> (String, String) {
        let mut id = self.relay_id.lock().unwrap_or_else(PoisonError::into_inner);
        *id = (uuid::Uuid::new_v4().simple().to_string(), new_key());
        id.clone()
    }

    pub(crate) fn watch_status(&self) -> watch::Receiver<StatusSnapshot> {
        self.status.subscribe()
    }

    pub(crate) fn watch_code(&self) -> watch::Receiver<ByRole<Option<CodeInfo>>> {
        self.code.subscribe()
    }

    pub(crate) fn watch_stopped(&self) -> watch::Receiver<bool> {
        self.stopped.subscribe()
    }

    pub fn is_stopped(&self) -> bool {
        *self.stopped.borrow()
    }

    /// `role`'s code now, if it still works.
    pub fn code(&self, role: Role) -> Option<CodeInfo> {
        self.code.borrow().get(role).clone().filter(|c| c.expires_at > unix_ms())
    }

    /// Make a new code for `role`, replacing that role's current one. The relay
    /// and the frontend hear of it.
    ///
    /// # Errors
    ///
    /// The phone server has stopped.
    pub fn new_code(&self, role: Role) -> Result<CodeInfo, CommandError> {
        if self.gate.run(|| ()).is_none() {
            return Err(CommandError::Server("Remote is off".into()));
        }
        let mut codes = self.codes.lock().unwrap_or_else(PoisonError::into_inner);
        let info = codes.issue(role, Instant::now(), unix_ms());
        self.publish_code(role, Some(&info));
        Ok(info)
    }

    /// Tell the relay and the frontend `role`'s code changed. Callers hold the
    /// codes lock, so the frontend hears every change in the order it happened
    /// and the last code it hears is the one phones must type.
    fn publish_code(&self, role: Role, code: Option<&CodeInfo>) {
        self.code.send_modify(|codes| *codes.get_mut(role) = code.cloned());
        self.notify(Notice::Code(role, code.cloned()));
    }

    /// Use a code the relay made for `role`. Returns it with the time it has
    /// left, or an error when the phone server has stopped.
    ///
    /// # Errors
    ///
    /// The phone server has stopped.
    pub fn install_code(&self, role: Role, code: String, expires_unix_ms: u64) -> Result<CodeInfo, CommandError> {
        if self.gate.run(|| ()).is_none() {
            return Err(CommandError::Server("Remote is off".into()));
        }
        let mut codes = self.codes.lock().unwrap_or_else(PoisonError::into_inner);
        let info = codes.install(role, code, Instant::now(), unix_ms(), expires_unix_ms);
        self.publish_code(role, Some(&info));
        Ok(info)
    }

    /// Drop `role`'s code and say so. Does nothing when there is none.
    pub fn retire_code(&self, role: Role) {
        let mut codes = self.codes.lock().unwrap_or_else(PoisonError::into_inner);
        if codes.retire(role) {
            self.publish_code(role, None);
        }
    }

    /// New keys for both roles, every open stream ends, both codes are
    /// retired, and every phone has to pair again. Returns the new operator key.
    pub fn disconnect_all(&self) -> String {
        let keys = ByRole { preacher: Arc::<str>::from(new_key()), operator: Arc::<str>::from(new_key()) };
        let operator = keys.operator.to_string();
        // `pair` reads the key under this same lock, so a phone that pairs
        // gets the old key with the old code, or fails. Never the new key.
        {
            let mut codes = self.codes.lock().unwrap_or_else(PoisonError::into_inner);
            for role in Role::BOTH {
                if codes.retire(role) {
                    self.publish_code(role, None);
                }
            }
            self.key.send_replace(keys);
        }
        self.zero_clients();
        operator
    }

    fn zero_clients(&self) {
        let before = {
            let mut clients = self.clients.lock().unwrap_or_else(PoisonError::into_inner);
            let before = clients.lan.plus(clients.relay);
            clients.epoch += 1;
            clients.lan = ClientCounts::default();
            clients.relay = ClientCounts::default();
            self.operators.send_replace(0);
            before
        };
        if before != ClientCounts::default() {
            self.notify(Notice::Clients(ClientCounts::default()));
        }
    }

    /// Connected phones across LAN and relay.
    pub fn clients(&self) -> ClientCounts {
        let clients = self.clients.lock().unwrap_or_else(PoisonError::into_inner);
        clients.lan.plus(clients.relay)
    }

    /// Count an open event stream. The count drops when the guard does.
    pub(crate) fn open_stream(self: &Arc<Self>, role: Role) -> ClientGuard {
        let epoch = self.change_clients(|c| {
            *c.lan.slot(role) += 1;
            c.epoch
        });
        ClientGuard { hub: self.clone(), role, epoch }
    }

    /// The relay's own count of phones, replacing the last one.
    pub(crate) fn set_relay_clients(&self, counts: ClientCounts) {
        self.change_clients(|c| c.relay = counts);
    }

    fn change_clients<T>(&self, change: impl FnOnce(&mut Clients) -> T) -> T {
        let (out, before, after) = {
            let mut clients = self.clients.lock().unwrap_or_else(PoisonError::into_inner);
            let before = clients.lan.plus(clients.relay);
            let out = change(&mut clients);
            let after = clients.lan.plus(clients.relay);
            self.operators.send_if_modified(|n| {
                let changed = *n != after.operator;
                *n = after.operator;
                changed
            });
            (out, before, after)
        };
        if before != after {
            self.notify(Notice::Clients(after));
        }
        out
    }

    /// Operator phones through the relay only.
    pub(crate) fn relay_operators(&self) -> u32 {
        self.clients.lock().unwrap_or_else(PoisonError::into_inner).relay.operator
    }

    /// Whether the screen is blanked, and its `screen_rev`, as last pushed.
    /// The capture loop reads it so it never sends a picture from the wrong side
    /// of a change.
    pub fn screen_state(&self) -> (bool, u64) {
        let status = self.status.borrow();
        (status.blanked, status.screen_rev)
    }

    /// The number of operator phones, LAN and relay together. Changes as
    /// phones come and go; the capture loop runs only while it is above zero.
    pub fn watch_operators(&self) -> watch::Receiver<u32> {
        self.operators.subscribe()
    }

    /// Record what the capture loop saw. Returns whether phones need to hear
    /// of it: a repeat of the same closed or failed state is not news.
    pub fn set_picture(&self, update: PictureUpdate) -> bool {
        let (state, bytes, rev) = match update {
            PictureUpdate::Frame(bytes, _) if bytes.len() > MAX_PICTURE_BYTES => {
                log::warn!("Live picture of {} bytes is over the limit, not sent", bytes.len());
                (PictureState::Failed, None, None)
            }
            PictureUpdate::Frame(bytes, rev) => (PictureState::Ok, Some(Arc::new(bytes)), Some(rev)),
            PictureUpdate::Closed => (PictureState::Closed, None, None),
            PictureUpdate::Failed => (PictureState::Failed, None, None),
        };
        let mut slot = self.picture.lock().unwrap_or_else(PoisonError::into_inner);
        if state != PictureState::Ok && slot.current.as_ref().is_some_and(|(info, _)| info.state == state) {
            return false;
        }
        slot.seq += 1;
        let info = PictureInfo { seq: slot.seq, state, rev };
        slot.current = Some((info, bytes));
        self.picture_info.send_replace(Some(info));
        true
    }

    /// Forget the picture, because nobody is watching. The next phone to
    /// look gets nothing until the capture loop makes a new one.
    pub fn clear_picture(&self) {
        let mut slot = self.picture.lock().unwrap_or_else(PoisonError::into_inner);
        if slot.current.take().is_some() {
            self.picture_info.send_replace(None);
        }
    }

    /// The latest picture and its bytes, both from the same moment.
    pub fn picture(&self) -> Option<(PictureInfo, Option<Arc<Vec<u8>>>)> {
        self.picture.lock().unwrap_or_else(PoisonError::into_inner).current.clone()
    }

    pub(crate) fn watch_picture(&self) -> watch::Receiver<Option<PictureInfo>> {
        self.picture_info.subscribe()
    }

    pub fn relay_state(&self) -> RelayState {
        self.relay.lock().unwrap_or_else(PoisonError::into_inner).1.clone()
    }

    /// Record the state of relay run `run` and say so. A run older than the
    /// newest one is ignored, so a link that is closing can't overwrite the
    /// one that replaced it.
    pub fn set_relay_state(&self, run: u64, state: RelayState) {
        {
            let mut current = self.relay.lock().unwrap_or_else(PoisonError::into_inner);
            if run < current.0 || (run == current.0 && current.1 == state) {
                return;
            }
            *current = (run, state.clone());
        }
        self.notify(Notice::Relay { run, state });
    }

    /// The snapshot `role` may see. Callers with no role are API scripts and
    /// see the operator's.
    pub(crate) fn snapshot_for(&self, role: Option<Role>) -> StatusSnapshot {
        self.status.borrow().for_role(role.unwrap_or(Role::Operator))
    }

    /// Stop acting on requests from now on, end every stream, and drop the
    /// code and the phone counts. Safe to call again.
    pub(crate) fn shut_down(&self) {
        self.gate.close();
        self.stopped.send_replace(true);
        for role in Role::BOTH {
            self.retire_code(role);
        }
        self.zero_clients();
        self.clear_picture();
    }

    /// Run a command from a phone, a script or the relay. A preacher is held
    /// to the policy in the latest snapshot. A 200 means Hark took the
    /// command; whether it ran comes back in the status under its request id.
    pub fn control(&self, role: Option<Role>, command: &RemoteCommand, asked: &Asked) -> Reply {
        let source = role.map_or(Source::Api, Role::source);
        if let Some(role) = role {
            let policy = self.status.borrow().policy;
            if !allowed(role, policy, command) {
                log::info!("Remote control ({}) refused: {command:?}", source.as_str());
                return Reply::new(403, json!({ "success": false, "error": "not_allowed" }));
            }
        }
        // The body can take a while to arrive. Remote may have been turned off
        // since the key check, and then the command must not run.
        let Some(result) = self.gate.run(|| self.sink.send_with_request(command, source, asked)) else {
            return Reply::off();
        };
        match result {
            Ok(()) => Reply::new(200, json!({ "success": true })),
            // A bad value, such as a confidence of 1e39, is the caller's
            // mistake. Anything else is Hark's.
            Err(e) => {
                let status = if matches!(e, CommandError::OutOfRange { .. }) { 400 } else { 500 };
                Reply::new(status, json!({ "success": false, "error": e.to_string() }))
            }
        }
    }

    /// Search songs or the Bible for an operator phone or a script. A preacher
    /// is refused, because Search leads to Preview and the room.
    pub async fn search(self: &Arc<Self>, role: Option<Role>, kind: &str, query: &str) -> Reply {
        if role == Some(Role::Preacher) {
            log::info!("Search (preacher) refused");
            return Reply::new(403, json!({ "success": false, "error": "not_allowed" }));
        }
        if self.gate.run(|| ()).is_none() {
            return Reply::off();
        }
        let Some(kind) = SearchKind::parse(kind) else {
            return Reply::new(400, json!({ "error": "bad_kind" }));
        };
        let Some(searcher) = self.searcher.clone() else {
            return Reply::new(503, json!({ "error": "search_unavailable" }));
        };
        let query = clean_query(query).to_string();
        if query.is_empty() {
            return Reply::new(200, empty_found(kind, &query));
        }
        let Ok(permit) = self.searching.clone().try_acquire_owned() else {
            return Reply::new(429, json!({ "error": "busy" }));
        };
        let started = Instant::now();
        let looked = {
            let query = query.clone();
            tokio::task::spawn_blocking(move || {
                let found = searcher.0.search(kind, &query);
                drop(permit);
                found
            })
            .await
        };
        // Remote may have been turned off while the lookup ran.
        if self.gate.run(|| ()).is_none() {
            return Reply::off();
        }
        match looked {
            Ok(Ok(found)) => {
                log::debug!(
                    "Search {} found {} in {} ms",
                    kind.as_str(),
                    found.results.len(),
                    started.elapsed().as_millis()
                );
                let mut body = json!(found);
                body["kind"] = json!(kind.as_str());
                body["query"] = json!(query);
                Reply::new(200, body)
            }
            Ok(Err(e)) => {
                log::warn!("Search {} failed: {e}", kind.as_str());
                Reply::new(500, json!({ "error": "search_failed" }))
            }
            Err(e) => {
                log::warn!("Search {} did not finish: {e}", kind.as_str());
                Reply::new(500, json!({ "error": "search_failed" }))
            }
        }
    }

    /// A phone tries a code. `address` is the phone's address, for the limits.
    /// The code says which role the phone gets, and the reply names it.
    pub fn pair(&self, code: &str, address: &str, via: Via) -> Reply {
        // The key is read under the codes lock, which Disconnect all also holds
        // while it swaps the keys, so a phone never gets a key newer than its code.
        let Some((attempt, keys)) = self.gate.run(|| {
            let mut codes = self.codes.lock().unwrap_or_else(PoisonError::into_inner);
            let attempt = codes.attempt(Instant::now(), address, code);
            // Told under the lock, so it can't land after a newer code.
            if let Attempt::Wrong { retired } = attempt {
                for role in Role::BOTH {
                    if *retired.get(role) {
                        self.code.send_modify(|codes| *codes.get_mut(role) = None);
                        self.notify(Notice::CodeRetired(role));
                    }
                }
            }
            (attempt, self.key.borrow().clone())
        }) else {
            return Reply::off();
        };
        match attempt {
            Attempt::Paired(role) => {
                log::info!("A {} phone paired with the code ({via:?})", role.as_str());
                self.notify(Notice::Paired(via, role));
                Reply::new(200, json!({ "key": keys.get(role).as_ref(), "role": role.as_str() }))
            }
            Attempt::Wrong { retired } => {
                if retired.preacher || retired.operator {
                    log::warn!("A pairing code was retired after too many wrong tries");
                }
                Reply::new(401, json!({ "error": "wrong_code" }))
            }
            Attempt::TooMany { retry_after } => {
                Reply::new(429, json!({ "error": "too_many", "retry_after": retry_after }))
            }
        }
    }
}

fn empty_found(kind: SearchKind, query: &str) -> Value {
    json!({ "kind": kind.as_str(), "query": query, "results": [], "next": [] })
}

/// One open event stream with a role, counted as a connected phone.
pub(crate) struct ClientGuard {
    hub: Arc<Hub>,
    role: Role,
    epoch: u64,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        self.hub.change_clients(|c| {
            if c.epoch == self.epoch {
                let slot = c.lan.slot(self.role);
                *slot = slot.saturating_sub(1);
            }
        });
    }
}

/// A fresh random key: two v4 UUIDs, 244 random bits, as 64 hex characters.
pub fn new_key() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

/// SHA-256 of `text` as lowercase hex, which is how the relay learns a key.
pub fn sha256_hex(text: &str) -> String {
    use std::fmt::Write;
    Sha256::digest(text.as_bytes()).iter().fold(String::with_capacity(64), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    })
}

pub(crate) fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Compare two secrets in time that does not depend on where they differ.
/// An empty secret never matches.
pub(crate) fn same_secret(given: &[u8], key: &[u8]) -> bool {
    if key.is_empty() || given.len() != key.len() {
        return false;
    }
    given.iter().zip(key).fold(0u8, |diff, (a, b)| diff | (a ^ b)) == 0
}

#[cfg(test)]
mod tests;
