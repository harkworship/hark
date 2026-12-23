// Plays Hark and a phone against `wrangler dev --local`. Run: node relay-test.mjs [base]
//
// Start the relay with short limits so the waits fit in a minute (see README):
//   npx wrangler dev --port 8830 --var HARK_SILENT_MS:12000 --var HARK_GONE_MS:8000 \
//     --var HARK_DELETE_MS:15000 --var HARK_MISS_WINDOW_MS:30000
// The last check uses up the relay's whole wrong-code budget, so run the suite
// again only after the miss window (30 s here) has passed.
import { createHash, randomBytes } from "node:crypto"

const BASE = process.argv[2] ?? "http://127.0.0.1:8787"
const sha = (s) => createHash("sha256").update(s).digest("hex")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
function check(name, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`)
  if (!ok) failed++
}

const H = randomBytes(16).toString("hex")
const TOKEN = randomBytes(32).toString("hex")
const KEY = randomBytes(32).toString("hex") // the operator's key
const PKEY = randomBytes(32).toString("hex") // the preacher's key
let CODE = "" // the operator's code. The relay makes it, see askCode
let PCODE = "" // the preacher's code
let LIAR = "" // a preacher code that Hark answers with a preacher key but the word "operator"
const snap = (role, n) => ({ role, service: "Sunday", n })

// ---- fake Hark
const got = []
const waiters = []
function connectHark(host, token, keyHash, preacherKeyHash) {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/host?host=${host}`)
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data)
    got.push(m)
    for (const w of [...waiters])
      if (w.test(m)) {
        waiters.splice(waiters.indexOf(w), 1)
        w.resolve(m)
      }
    if (m.type === "pair") {
      const body =
        m.code === CODE
          ? { key: KEY, role: "operator" }
          : m.code === PCODE
            ? { key: PKEY, role: "preacher" }
            : m.code === LIAR
              ? { key: PKEY, role: "operator" }
              : null
      ws.send(
        JSON.stringify({
          type: "reply",
          id: m.id,
          status: body ? 200 : 401,
          body: body ?? { error: "wrong_code" },
        }),
      )
    }
    if (m.type === "control") {
      ws.send(JSON.stringify({ type: "reply", id: m.id, status: 200, body: { success: true } }))
    }
    if (m.type === "search") {
      // Like the real Hark: a preacher is refused, anyone else gets the lookup echoed.
      const refused = m.role === "preacher"
      ws.send(
        JSON.stringify({
          type: "reply",
          id: m.id,
          status: refused ? 403 : 200,
          body: refused
            ? { success: false, error: "not_allowed" }
            : { kind: m.kind, query: m.q, results: [], next: [] },
        }),
      )
    }
  })
  // Like the real Hark, ping now and then so the relay sees the link is alive.
  ws.addEventListener("open", () => {
    const t = setInterval(() => ws.readyState === 1 && ws.send('{"type":"ping"}'), 2000)
    ws.addEventListener("close", () => clearInterval(t))
  })
  const opened = new Promise((res, rej) => {
    ws.addEventListener("open", res)
    ws.addEventListener("error", rej)
  })
  const closed = new Promise((res) => ws.addEventListener("close", (e) => res(e.code)))
  return {
    ws,
    opened,
    closed,
    hello: () =>
      ws.send(
        JSON.stringify({
          type: "hello",
          host,
          token,
          key_hash: keyHash,
          ...(preacherKeyHash ? { preacher_key_hash: preacherKeyHash } : {}),
        }),
      ),
  }
}
function waitFor(test, ms = 3000) {
  const hit = got.find(test)
  if (hit) return Promise.resolve(hit)
  return new Promise((resolve, reject) => {
    const w = { test, resolve }
    waiters.push(w)
    setTimeout(() => reject(new Error("timeout waiting for message")), ms).unref?.()
  })
}

// Ask the relay for a code, as the real Hark does. Returns the whole reply.
// With no role the message has none, as an older Hark's has.
let askId = 1
function askCode(ws, role, ms = 3000) {
  const id = askId++
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("no code reply")), ms)
    const on = (e) => {
      const m = JSON.parse(e.data)
      if (m.type === "code" && m.id === id) {
        clearTimeout(t)
        ws.removeEventListener("message", on)
        resolve(m)
      }
    }
    ws.addEventListener("message", on)
    ws.send(JSON.stringify({ type: "new_code", id, ...(role ? { role } : {}) }))
  })
}

// ---- phone helpers
const hdr = (extra = {}) => ({ "x-hark-host": H, "x-hark-key": KEY, ...extra })
async function post(path, body, headers = {}) {
  const r = await fetch(BASE + path, { method: "POST", headers, body: JSON.stringify(body) })
  return [r.status, await r.json().catch(() => null)]
}
async function openEvents(role, key = KEY, host = H) {
  const r = await fetch(BASE + "/api/v1/events", {
    headers: {
      "x-hark-host": host,
      "x-hark-key": key,
      ...(role ? { "x-hark-role": role } : {}),
    },
  })
  const reader = r.body.getReader()
  const dec = new TextDecoder()
  let buf = ""
  const events = []
  const done = (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }))
      if (done) return
      buf += dec.decode(value)
      let i
      while ((i = buf.indexOf("\n\n")) >= 0) {
        events.push(buf.slice(0, i))
        buf = buf.slice(i + 2)
      }
    }
  })()
  return { r, events, done, cancel: () => reader.cancel() }
}

async function main() {
  // page and health
  const page = await fetch(BASE + "/")
  check(
    "GET / is html, no-store",
    page.status === 200 &&
      page.headers.get("content-type").startsWith("text/html") &&
      page.headers.get("cache-control") === "no-store" &&
      page.headers.get("referrer-policy") === "no-referrer",
  )
  const health = await fetch(BASE + "/api/v1/health")
  check("health ok", (await health.json()).status === "ok")
  check("no CORS header", page.headers.get("access-control-allow-origin") === null)

  // offline host
  let [s, b] = await (async () => {
    const r = await fetch(BASE + "/api/v1/status", { headers: hdr() })
    return [r.status, await r.json()]
  })()
  check("status before host connects -> 503 hark_offline", s === 503 && b.error === "hark_offline")

  // host connects
  const hark = connectHark(H, TOKEN, sha(KEY), sha(PKEY))
  await hark.opened
  hark.hello()
  await waitFor((m) => m.type === "ready")
  check("hello -> ready", true)
  hark.ws.send(
    JSON.stringify({
      type: "status",
      preacher: snap("preacher", 1),
      operator: snap("operator", 1),
    }),
  )
  // The relay makes the code. Hark only asks.
  const made = await askCode(hark.ws)
  CODE = made.code
  check(
    "new_code -> six-digit code, ttl_ms and the echoed id",
    /^\d{6}$/.test(made.code) && made.ttl_ms > 0 && made.ttl_ms <= 600000 && made.id === askId - 1,
    JSON.stringify(made),
  )
  check("new_code with no role is the operator's, and says so", made.role === "operator")

  // Two roles, two codes. Each new_code replaces only its own role's code.
  const madeP = await askCode(hark.ws, "preacher")
  PCODE = madeP.code
  check(
    "new_code for the preacher -> its own code, role echoed",
    /^\d{6}$/.test(PCODE) && PCODE !== CODE && madeP.role === "preacher",
    JSON.stringify(madeP),
  )
  ;[s, b] = await post("/api/v1/pair", { code: PCODE }, { "cf-connecting-ip": "203.0.113.20" })
  check(
    "the preacher code pairs with the preacher key and says preacher",
    s === 200 && b.key === PKEY && b.role === "preacher" && b.host === H,
    JSON.stringify(b).slice(0, 80),
  )
  ;[s, b] = await post("/api/v1/pair", { code: CODE }, { "cf-connecting-ip": "203.0.113.20" })
  check(
    "the operator code still pairs after the preacher's was made",
    s === 200 && b.key === KEY && b.role === "operator",
    JSON.stringify(b).slice(0, 80),
  )
  const madeP2 = await askCode(hark.ws, "preacher")
  ;[s] = await post("/api/v1/pair", { code: PCODE }, { "cf-connecting-ip": "203.0.113.21" })
  check(
    "a second preacher code replaces the first (old one 401)",
    s === 401 && madeP2.code !== PCODE,
  )
  ;[s] = await post("/api/v1/pair", { code: CODE }, { "cf-connecting-ip": "203.0.113.21" })
  check("... and leaves the operator's code alone", s === 200)
  PCODE = madeP2.code
  // Hark names the wrong role for a key, and the key wins.
  const madeL = await askCode(hark.ws, "preacher")
  LIAR = madeL.code
  ;[s, b] = await post("/api/v1/pair", { code: LIAR }, { "cf-connecting-ip": "203.0.113.22" })
  check(
    "the key decides the role: a preacher key Hark calls operator pairs as preacher",
    s === 200 && b.key === PKEY && b.role === "preacher",
    JSON.stringify(b).slice(0, 80),
  )
  PCODE = LIAR
  hark.ws.send(JSON.stringify({ type: "code", role: "preacher", code: null }))
  await sleep(300)
  ;[s] = await post("/api/v1/pair", { code: PCODE }, { "cf-connecting-ip": "203.0.113.23" })
  check("code null for the preacher clears only the preacher's code", s === 401)
  ;[s] = await post("/api/v1/pair", { code: CODE }, { "cf-connecting-ip": "203.0.113.23" })
  check("... the operator's still pairs", s === 200)
  await sleep(300)
  check(
    "ping -> pong",
    await waitFor((m) => m.type === "pong", 4000).then(
      () => true,
      () => false,
    ),
  )

  // A code Hark chooses itself is not registered, and nothing comes back, so
  // a fake Hark can't use it to find out which codes are live.
  const H2 = randomBytes(16).toString("hex")
  const hark2 = connectHark(H2, TOKEN, sha(KEY))
  await hark2.opened
  hark2.hello()
  await sleep(300)
  const replies2 = []
  hark2.ws.addEventListener("message", (e) => replies2.push(JSON.parse(e.data)))
  hark2.ws.send(JSON.stringify({ type: "code", code: CODE, ttl_ms: 300000 }))
  hark2.ws.send(JSON.stringify({ type: "code", code: "123456", ttl_ms: 300000 }))
  await sleep(500)
  check(
    "a code Hark chooses gets no answer at all (no oracle)",
    !replies2.some((m) => m.type === "code" || m.type === "code_taken"),
    JSON.stringify(replies2),
  )
  ;[s] = await post("/api/v1/pair", { code: "123456" }, { "cf-connecting-ip": "203.0.113.6" })
  check("a code Hark chose is not registered (pair -> 401)", s === 401)
  // Another host's new_code never returns a code that is already live.
  const second = await askCode(hark2.ws)
  check("another host gets a different code", /^\d{6}$/.test(second.code) && second.code !== CODE)
  ;[s, b] = await post("/api/v1/pair", { code: second.code }, { "cf-connecting-ip": "203.0.113.7" })
  check(
    "its code is routed to its own Hark (the fake answers 401)",
    s === 401 && got.some((m) => m.type === "pair" && m.code === second.code),
    String(s),
  )
  // A second new_code replaces the first.
  const third = await askCode(hark2.ws)
  ;[s] = await post("/api/v1/pair", { code: second.code }, { "cf-connecting-ip": "203.0.113.8" })
  check(
    "a second new_code replaces the first (old code 401)",
    s === 401 && third.code !== second.code,
  )
  // null clears.
  hark2.ws.send(JSON.stringify({ type: "code", role: "operator", code: null }))
  await sleep(300)
  ;[s] = await post("/api/v1/pair", { code: third.code }, { "cf-connecting-ip": "203.0.113.9" })
  check(
    "code null clears the code (pair -> 401, never reaches Hark)",
    s === 401 && !got.some((m) => m.type === "pair" && m.code === third.code),
  )
  hark2.ws.close()

  // same host id, different token
  const evil = connectHark(H, randomBytes(32).toString("hex"), sha(KEY))
  await evil.opened
  evil.hello()
  const evilCode = await evil.closed
  check("hello with different token closed 4001", evilCode === 4001, `code=${evilCode}`)

  // pair
  const phoneHdr = { "cf-connecting-ip": "203.0.113.5" }
  ;[s, b] = await post("/api/v1/pair", { code: "000000" }, phoneHdr)
  check("pair wrong code -> 401 wrong_code", s === 401 && b.error === "wrong_code")
  ;[s, b] = await post("/api/v1/pair", { code: CODE }, phoneHdr)
  check(
    "pair right code -> 200 {key, role, host}",
    s === 200 && b.key === KEY && b.role === "operator" && b.host === H,
    JSON.stringify(b).slice(0, 40),
  )
  const pairMsg = got.find((m) => m.type === "pair" && m.code === CODE)
  check(
    "Hark saw pair with code and client",
    pairMsg?.code === CODE && typeof pairMsg.client === "string",
    JSON.stringify(pairMsg),
  )
  ;[s, b] = await post("/api/v1/pair", { code: "x".repeat(5000) }, phoneHdr)
  check("pair body over 4 KB -> 413", s === 413)

  // keyed calls
  let r = await fetch(BASE + "/api/v1/status", {
    headers: { ...hdr(), "x-hark-key": "0".repeat(64) },
  })
  check(
    "status with wrong key -> 401 wrong_key",
    r.status === 401 && (await r.json()).error === "wrong_key",
  )
  r = await fetch(BASE + "/api/v1/status", { headers: { "x-hark-host": H } })
  check("status with no key -> 401", r.status === 401)
  r = await fetch(BASE + "/api/v1/status", { headers: hdr({ "x-hark-role": "preacher" }) })
  b = await r.json()
  check("status preacher snapshot", r.status === 200 && b.role === "preacher")
  r = await fetch(BASE + "/api/v1/status", { headers: hdr() })
  b = await r.json()
  check("status no role -> operator snapshot", b.role === "operator")

  // The preacher key is a preacher whatever the header says, and a script's
  // operator key with no header is told apart from a phone.
  r = await fetch(BASE + "/api/v1/status", { headers: hdr({ "x-hark-key": PKEY }) })
  b = await r.json()
  check("preacher key, no role -> preacher snapshot", r.status === 200 && b.role === "preacher")
  r = await fetch(BASE + "/api/v1/status", {
    headers: hdr({ "x-hark-key": PKEY, "x-hark-role": "operator" }),
  })
  b = await r.json()
  check(
    "preacher key claiming operator still gets the preacher snapshot",
    r.status === 200 && b.role === "preacher",
    JSON.stringify(b),
  )
  r = await fetch(BASE + "/api/v1/status", {
    headers: hdr({ "x-hark-key": PKEY, "x-hark-role": "admin" }),
  })
  check("preacher key with a role that isn't one -> 400 wrong_role", r.status === 400)
  r = await fetch(BASE + "/api/v1/status", { headers: hdr({ "x-hark-key": "2".repeat(64) }) })
  check("a key that is neither -> 401", r.status === 401)
  let sent = got.filter((m) => m.type === "control").length
  ;[s] = await post(
    "/api/v1/control",
    { command: "show" },
    hdr({ "x-hark-key": PKEY, "x-hark-role": "operator" }),
  )
  let ctl2 = got.filter((m) => m.type === "control")[sent]
  check(
    "control with the preacher key claiming operator reaches Hark as a preacher",
    s === 200 && ctl2?.role === "preacher" && ctl2.key_hash === sha(PKEY),
    JSON.stringify(ctl2),
  )
  sent = got.filter((m) => m.type === "control").length
  await post("/api/v1/control", { command: "next" }, hdr())
  await post("/api/v1/control", { command: "next" }, hdr({ "x-hark-role": "operator" }))
  const [asScript, asPhone] = got.filter((m) => m.type === "control").slice(sent)
  check(
    "operator key: no role is a script (null), a role is kept",
    asScript?.role === null && asScript.key_hash === sha(KEY) && asPhone?.role === "operator",
    JSON.stringify([asScript, asPhone]),
  )

  // events. This stream is the preacher key's, with no role header.
  const ev = await openEvents(null, PKEY)
  check(
    "events content type",
    ev.r.headers.get("content-type") === "text/event-stream" &&
      ev.r.headers.get("cache-control") === "no-store",
  )
  await sleep(300)
  check(
    "events sends status at once",
    ev.events[0]?.startsWith("event: status") && ev.events[0].includes('"role":"preacher"'),
    ev.events[0],
  )
  const ev2 = await openEvents("operator")
  const ev3 = await openEvents(null)
  await sleep(300)
  hark.ws.send(
    JSON.stringify({
      type: "status",
      preacher: snap("preacher", 2),
      operator: snap("operator", 2),
    }),
  )
  await sleep(400)
  check("events gets the update", ev.events[1]?.includes('"n":2'), ev.events[1])
  check(
    "operator stream gets operator snapshot",
    ev2.events[1]?.includes('"role":"operator"') && ev2.events[1].includes('"n":2'),
  )
  const clients = [...got].reverse().find((m) => m.type === "clients")
  check(
    "clients message counts roles only",
    clients?.preacher === 1 && clients?.operator === 1,
    JSON.stringify(clients),
  )
  ev3.cancel()
  await sleep(300)
  ev2.cancel()
  // The runtime only notices a gone phone when the next ping write fails (up to 15 s).
  for (let i = 0; i < 40; i++) {
    const c = [...got].reverse().find((m) => m.type === "clients")
    if (c.operator === 0) break
    await sleep(1000)
  }
  const last = [...got].reverse().find((m) => m.type === "clients")
  check(
    "clients drops when a stream closes",
    last?.preacher === 1 && last?.operator === 0,
    JSON.stringify(last),
  )

  // the live picture: binary frames from Hark, kept only for operator phones
  // Eight bytes of seq, eight of the screen_rev it was taken at, then the JPEG.
  const frame = (seq, bytes, rev = 0) => {
    const out = new Uint8Array(16 + bytes.length)
    new DataView(out.buffer).setBigUint64(0, BigInt(seq))
    new DataView(out.buffer).setBigUint64(8, BigInt(rev))
    out.set(bytes, 16)
    return out
  }
  const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x80, 0xff, 0x01])
  const picGet = (extra = {}, key = KEY) =>
    fetch(BASE + "/api/v1/picture", {
      headers: { "x-hark-host": H, "x-hark-key": key, ...extra },
    })
  hark.ws.send(frame(1, JPEG))
  await sleep(300)
  r = await picGet()
  check("picture with no operator phone is not kept (204)", r.status === 204)
  const evp = await openEvents("operator")
  await sleep(300)
  hark.ws.send(frame(7, JPEG, 4))
  await sleep(400)
  check(
    "an operator stream hears a picture event with seq, state and the screen it shows",
    evp.events.some(
      (e) => e.startsWith("event: picture") && e.includes('data:{"seq":7,"state":"ok","rev":4}'),
    ),
    JSON.stringify(evp.events.map((e) => e.slice(0, 60))),
  )
  r = await picGet({ "x-hark-role": "operator" })
  let got1 = new Uint8Array(await r.arrayBuffer())
  check(
    "GET picture gives an operator the JPEG, no-store",
    r.status === 200 &&
      r.headers.get("content-type") === "image/jpeg" &&
      r.headers.get("cache-control") === "no-store" &&
      r.headers.get("x-hark-picture") === "7" &&
      r.headers.get("x-hark-picture-rev") === "4" &&
      got1.length === JPEG.length &&
      got1.every((v, i) => v === JPEG[i]),
    `${r.status} ${got1.length}`,
  )
  r = await picGet()
  check(
    "a script with no role gets it too",
    r.status === 200 && (await r.arrayBuffer()).byteLength === JPEG.length,
  )
  r = await picGet({ "x-hark-role": "preacher" })
  b = await r.json().catch(() => null)
  check("a preacher gets 403 not_allowed", r.status === 403 && b?.error === "not_allowed")
  r = await picGet({}, "0".repeat(64))
  check("picture with a wrong key -> 401", r.status === 401)
  r = await picGet({ "x-hark-role": "admin" })
  check("picture with an unknown role -> 400", r.status === 400)
  r = await fetch(BASE + "/api/v1/picture", { method: "POST", headers: hdr() })
  check("POST picture -> 405", r.status === 405)
  check(
    "the preacher stream never heard of a picture",
    !ev.events.some((e) => e.includes("picture")),
    JSON.stringify(ev.events),
  )

  // A picture that is not valid is ignored: too short, too big, a text one that claims ok.
  hark.ws.send(new Uint8Array([1, 2, 3]))
  hark.ws.send(frame(8, new Uint8Array(0)))
  hark.ws.send(frame(8, new Uint8Array(768 * 1024 + 1)))
  hark.ws.send(JSON.stringify({ type: "picture", seq: 9, state: "ok" }))
  hark.ws.send(JSON.stringify({ type: "picture", seq: -1, state: "closed" }))
  await sleep(400)
  r = await picGet()
  check(
    "short, oversize and bad picture messages change nothing",
    r.status === 200 && evp.events.filter((e) => e.startsWith("event: picture")).length === 1,
    `${r.status} ${evp.events.length}`,
  )

  hark.ws.send(JSON.stringify({ type: "picture", seq: 10, state: "closed" }))
  await sleep(400)
  r = await picGet()
  check(
    "closed is an event and then 204",
    r.status === 204 && evp.events.some((e) => e.includes('data:{"seq":10,"state":"closed"}')),
  )
  hark.ws.send(frame(11, JPEG))
  await sleep(300)
  const evp2 = await openEvents("operator")
  await sleep(300)
  check(
    "a phone that joins is told of the picture at once, after the status",
    evp2.events[0]?.startsWith("event: status") &&
      evp2.events[1]?.includes('data:{"seq":11,"state":"ok","rev":0}'),
    JSON.stringify(evp2.events.map((e) => e.slice(0, 60))),
  )

  // The last operator leaving drops the picture.
  evp.cancel()
  evp2.cancel()
  for (let i = 0; i < 40; i++) {
    const c = [...got].reverse().find((m) => m.type === "clients")
    if (c.operator === 0) break
    await sleep(1000)
  }
  r = await picGet()
  check("with no operator phone left the picture is gone (204)", r.status === 204)

  // control
  ;[s, b] = await post("/api/v1/control", { command: "next" }, hdr({ "x-hark-role": "preacher" }))
  check("control round trip", s === 200 && b.success === true)
  const ctl = got.find(
    (m) => m.type === "control" && m.body.command === "next" && m.role === "preacher",
  )
  check(
    "Hark saw control with role and body",
    ctl?.role === "preacher" && ctl.body.command === "next" && ctl.key_hash === sha(KEY),
    JSON.stringify(ctl),
  )
  ;[s, b] = await post(
    "/api/v1/control",
    { command: "next" },
    { ...hdr(), "x-hark-key": "1".repeat(64) },
  )
  check("control wrong key -> 401", s === 401)

  // search: the relay carries it to Hark and Hark's answer comes back as it is.
  const find = (query, headers = hdr()) =>
    fetch(BASE + "/api/v1/search?" + new URLSearchParams(query), { headers }).then(async (x) => [
      x.status,
      await x.json().catch(() => null),
    ])
  ;[s, b] = await find({ kind: "songs", q: "amazing grace" })
  check("search round trip", s === 200 && b.kind === "songs" && b.query === "amazing grace")
  const sea = got.findLast((m) => m.type === "search")
  check(
    "Hark saw search with role, kind, query and key",
    sea?.role === null &&
      sea.kind === "songs" &&
      sea.q === "amazing grace" &&
      sea.key_hash === sha(KEY),
    JSON.stringify(sea),
  )
  ;[s, b] = await find({ kind: "bible", q: "john 3:16" }, hdr({ "x-hark-role": "operator" }))
  check("search as operator", s === 200 && b.kind === "bible")
  ;[s, b] = await find({ kind: "songs", q: "100" }, hdr({ "x-hark-role": "preacher" }))
  check("search as preacher -> Hark's 403", s === 403 && b.error === "not_allowed")
  ;[s, b] = await find({ kind: "songs", q: "x".repeat(5000) })
  check(
    "a long query is cut on the way",
    s === 200 && b.query.length === 200,
    String(b?.query?.length),
  )
  ;[s, b] = await find({ kind: "k".repeat(100), q: "x" })
  check("a long kind is cut on the way", s === 200 && b.kind.length === 16)
  ;[s, b] = await find({ kind: "songs", q: "x" }, { ...hdr(), "x-hark-key": "1".repeat(64) })
  check("search wrong key -> 401", s === 401)
  ;[s, b] = await find({ kind: "songs", q: "x" }, { "x-hark-host": H })
  check("search with no key -> 401", s === 401)
  ;[s, b] = await find({ kind: "songs", q: "x" }, hdr({ "x-hark-role": "admin" }))
  check("search with a role that is not one -> 400", s === 400 && b.error === "wrong_role")
  ;[s, b] = await post("/api/v1/search", {}, hdr())
  check("search must be a GET -> 405", s === 405)

  // A role that is there but not ours is refused, as on the LAN. No role is operator.
  for (const role of ["admin", "Operator", ""]) {
    const bad = hdr({ "x-hark-role": role })
    r = await fetch(BASE + "/api/v1/status", { headers: bad })
    check(
      `role "${role}": status -> 400 wrong_role`,
      r.status === 400 && (await r.json()).error === "wrong_role",
    )
    r = await fetch(BASE + "/api/v1/events", { headers: bad })
    check(
      `role "${role}": events -> 400 wrong_role`,
      r.status === 400 && (await r.json()).error === "wrong_role",
    )
    ;[s, b] = await post("/api/v1/control", { command: "next" }, bad)
    check(`role "${role}": control -> 400 wrong_role`, s === 400 && b.error === "wrong_role")
  }
  r = await fetch(BASE + "/api/v1/status", { headers: hdr() })
  check("no role at all still means operator (200)", r.status === 200)

  // host drops for a moment: streams stay, status 503, then it comes back
  hark.ws.close()
  await sleep(500)
  r = await fetch(BASE + "/api/v1/status", { headers: hdr() })
  check(
    "host closed -> status 503 hark_offline",
    r.status === 503 && (await r.json()).error === "hark_offline",
  )
  ;[s, b] = await post("/api/v1/pair", { code: CODE }, phoneHdr)
  check("host closed -> its code is gone (401)", s === 401)
  let back = connectHark(H, TOKEN, sha(KEY), sha(PKEY))
  await back.opened
  back.hello()
  await sleep(500)
  r = await fetch(BASE + "/api/v1/status", { headers: hdr() })
  check(
    "host back with same token, status answers again",
    r.status === 200 || (r.status === 503 && (await r.json()).error === "no_status"),
    String(r.status),
  )
  const stillOpen = await Promise.race([ev.done.then(() => false), sleep(200).then(() => true)])
  check("stream stayed open across host reconnect", stillOpen)

  // Hark gives up on a half-dropped link before the relay does, so its new
  // socket replaces one the relay still holds. Hark zeroed its phone counts,
  // so the relay must send them again even though they haven't changed.
  {
    const before = [...got].reverse().find((m) => m.type === "clients")
    const swap = connectHark(H, TOKEN, sha(KEY), sha(PKEY))
    const seen = []
    swap.ws.addEventListener("message", (e) => seen.push(JSON.parse(e.data)))
    await swap.opened
    swap.hello()
    await sleep(500)
    const counts = seen.find((m) => m.type === "clients")
    check(
      "a replacing socket gets the phone counts again",
      counts?.preacher === before?.preacher && counts?.operator === before?.operator,
      `${JSON.stringify(before)} ${JSON.stringify(counts)}`,
    )
    check(
      "the replaced socket is closed",
      (await Promise.race([back.closed, sleep(1000)])) === 4004,
    )
    back = swap
  }

  // key change ends streams
  const NEWKEY = randomBytes(32).toString("hex")
  back.ws.send(JSON.stringify({ type: "key", key_hash: sha(NEWKEY) }))
  await Promise.race([ev.done, sleep(2000)])
  const ended = await Promise.race([ev.done.then(() => true), sleep(1000).then(() => false)])
  check("key message ends the event stream", ended)
  r = await fetch(BASE + "/api/v1/status", { headers: hdr() })
  check("old key now 401", r.status === 401)
  r = await fetch(BASE + "/api/v1/status", { headers: hdr({ "x-hark-key": PKEY }) })
  check("a key message with no preacher hash leaves no preacher key (401)", r.status === 401)

  // A command whose body is still arriving when the key changes is refused,
  // and Hark never sees it.
  {
    let finish
    const slow = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"command":'))
        finish = () => {
          c.enqueue(new TextEncoder().encode('"next"}'))
          c.close()
        }
      },
    })
    const seen = got.filter((m) => m.type === "control").length
    const pending = fetch(BASE + "/api/v1/control", {
      method: "POST",
      headers: { ...hdr(), "x-hark-key": NEWKEY, "content-type": "application/json" },
      body: slow,
      duplex: "half",
    })
    await sleep(500)
    back.ws.send(JSON.stringify({ type: "key", key_hash: sha(randomBytes(32).toString("hex")) }))
    await sleep(300)
    finish()
    const res = await pending
    const after = got.filter((m) => m.type === "control").length
    check(
      "key changed while the body was arriving -> 401, Hark never asked",
      res.status === 401 && after === seen,
      `${res.status} ${after - seen}`,
    )
  }

  // hello with a new key also ends streams
  const ev4 = await openEvents("operator")
  await sleep(200)
  back.ws.send(JSON.stringify({ type: "hello", host: H, token: TOKEN, key_hash: sha(KEY) }))
  // (a second hello on a live socket is ignored; reconnect for the real case)
  back.ws.close()
  await sleep(300)
  const again = connectHark(H, TOKEN, sha(KEY))
  await again.opened
  again.hello()
  const ended2 = await Promise.race([ev4.done.then(() => true), sleep(2000).then(() => false)])
  check("new hello with a new key ends streams", ended2)

  // host stays away: after 5 s the streams end, so phones stop showing a frozen status
  const ev5 = await openEvents("preacher")
  await sleep(200)
  again.ws.close()
  const early = await Promise.race([ev5.done.then(() => true), sleep(3000).then(() => false)])
  check("host gone 3 s -> stream still open", !early)
  const late = await Promise.race([ev5.done.then(() => true), sleep(4000).then(() => false)])
  check("host gone over 5 s -> stream ended", late)
  r = await fetch(BASE + "/api/v1/status", { headers: hdr() })
  check("host gone -> status 503 hark_offline", r.status === 503)

  // rate limit: 10 misses then 429
  const ip = "198.51.100." + (1 + Math.floor(Math.random() * 250))
  const codes = []
  for (let i = 0; i < 11; i++)
    codes.push(
      (await post("/api/v1/pair", { code: "99999" + (i % 10) }, { "cf-connecting-ip": ip }))[0],
    )
  check(
    "10 wrong codes -> 401, the 11th -> 429",
    codes.slice(0, 10).every((c) => c === 401) && codes[10] === 429,
    codes.join(","),
  )
  ;[s, b] = await post("/api/v1/pair", { code: CODE }, { "cf-connecting-ip": ip })
  check(
    "429 body has retry_after",
    s === 429 && b.error === "too_many" && b.retry_after > 0 && b.retry_after <= 600,
    JSON.stringify(b),
  )
  ;[s] = await post(
    "/api/v1/pair",
    { code: "000000" },
    { "cf-connecting-ip": "203.0.113." + (1 + Math.floor(Math.random() * 250)) },
  )
  check("another IP is not limited", s === 401)

  // 504 when Hark does not answer: a host that never replies
  const H3 = randomBytes(16).toString("hex")
  const mute = connectHark(H3, TOKEN, sha(KEY))
  await mute.opened
  mute.ws.addEventListener("message", (e) => e.stopImmediatePropagation?.())
  // swap in a socket that ignores pair: simplest is a real silent client
  mute.ws.close()
  const silent = new WebSocket(`${BASE.replace("http", "ws")}/host?host=${H3}`)
  await new Promise((r) => silent.addEventListener("open", r))
  silent.send(JSON.stringify({ type: "hello", host: H3, token: TOKEN, key_hash: sha(KEY) }))
  await sleep(300)
  const code3 = (await askCode(silent)).code
  await sleep(300)
  const t0 = Date.now()
  ;[s, b] = await post("/api/v1/pair", { code: code3 }, { "cf-connecting-ip": "192.0.2.9" })
  check(
    "silent Hark -> 504 hark_unreachable after ~10 s",
    s === 504 && b.error === "hark_unreachable" && Date.now() - t0 >= 9500,
    `${Date.now() - t0}ms`,
  )
  const silentClosed = new Promise((res) => silent.addEventListener("close", (e) => res(e.code)))
  const silentCode = await Promise.race([silentClosed, sleep(10000).then(() => "open")])
  check(
    "Hark silent past the limit -> relay closes its socket (4006)",
    silentCode === 4006,
    String(silentCode),
  )
  again.ws.close()

  // IPv6 misses count per /64
  const p64 = "2001:db8:" + Math.floor(Math.random() * 65535).toString(16) + ":1"
  const v6 = []
  for (let i = 0; i < 11; i++)
    v6.push(
      (
        await post(
          "/api/v1/pair",
          { code: "88888" + (i % 10) },
          { "cf-connecting-ip": `${p64}::${i + 1}` },
        )
      )[0],
    )
  check(
    "IPv6: 10 misses from one /64 -> 401, the 11th from another address in it -> 429",
    v6.slice(0, 10).every((c) => c === 401) && v6[10] === 429,
    v6.join(","),
  )
  ;[s] = await post(
    "/api/v1/pair",
    { code: "000000" },
    { "cf-connecting-ip": "2001:db8:ffff:2::1" },
  )
  check("IPv6: another /64 is not limited", s === 401)
  ;[s] = await post("/api/v1/pair", { code: "000000" }, { "cf-connecting-ip": `${p64}:0:0:0:0:9` })
  check("IPv6: the same /64 written in full is limited too", s === 429)

  // bye: phones are ended at once and told to pair again
  const H5 = randomBytes(16).toString("hex")
  const KEY5 = randomBytes(32).toString("hex")
  const h5 = connectHark(H5, TOKEN, sha(KEY5))
  await h5.opened
  h5.hello()
  await waitFor((m) => m.type === "ready")
  h5.ws.send(
    JSON.stringify({
      type: "status",
      preacher: snap("preacher", 1),
      operator: snap("operator", 1),
    }),
  )
  const CODE5 = (await askCode(h5.ws)).code
  await sleep(300)
  const h5hdr = { "x-hark-host": H5, "x-hark-key": KEY5 }
  const ev5b = await fetch(BASE + "/api/v1/events", {
    headers: { ...h5hdr, "x-hark-role": "operator" },
  })
  const reader5 = ev5b.body.getReader()
  await reader5.read()
  h5.ws.send('{"type":"bye"}')
  const endedAtOnce = await Promise.race([
    (async () => {
      for (;;) if ((await reader5.read().catch(() => ({ done: true }))).done) return true
    })(),
    sleep(2000).then(() => false),
  ])
  check("bye ends the phone streams at once", endedAtOnce)
  r = await fetch(BASE + "/api/v1/status", { headers: h5hdr })
  check(
    "after bye, status -> 401 wrong_key",
    r.status === 401 && (await r.json()).error === "wrong_key",
  )
  ;[s, b] = await post("/api/v1/control", { command: "next" }, h5hdr)
  check("after bye, control -> 401", s === 401)
  ;[s] = await post("/api/v1/pair", { code: CODE5 }, { "cf-connecting-ip": "192.0.2.77" })
  check("after bye, its code is gone", s === 401)
  const h5b = connectHark(H5, TOKEN, sha(KEY5))
  await h5b.opened
  h5b.hello()
  check("after bye, the host id refuses a new hello (4005)", (await h5b.closed) === 4005)

  // Gone without bye: 503 first, then 401 after the gone limit, then deleted for good
  const H6 = randomBytes(16).toString("hex")
  const KEY6 = randomBytes(32).toString("hex")
  const h6 = connectHark(H6, TOKEN, sha(KEY6))
  await h6.opened
  h6.hello()
  await sleep(500)
  h6.ws.close()
  await sleep(6000)
  const h6hdr = { "x-hark-host": H6, "x-hark-key": KEY6 }
  r = await fetch(BASE + "/api/v1/status", { headers: h6hdr })
  check(
    "gone without bye, a while -> 503 hark_offline",
    r.status === 503 && (await r.json()).error === "hark_offline",
  )
  await sleep(3500)
  r = await fetch(BASE + "/api/v1/status", { headers: h6hdr })
  check(
    "gone past the limit -> 401 wrong_key",
    r.status === 401 && (await r.json()).error === "wrong_key",
  )
  await sleep(7000)
  const h6b = connectHark(H6, TOKEN, sha(KEY6))
  await h6b.opened
  h6b.hello()
  check(
    "gone past the delete time -> state deleted, host id refused (4005)",
    (await h6b.closed) === 4005,
  )

  // More streams than one host may hold: the newest gets in and the oldest is ended.
  {
    const H8 = randomBytes(16).toString("hex")
    const h8 = connectHark(H8, TOKEN, sha(KEY), sha(PKEY))
    let phones = 0
    h8.ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data)
      if (m.type === "clients") phones = m.preacher + m.operator
    })
    await h8.opened
    h8.hello()
    h8.ws.send(
      JSON.stringify({
        type: "status",
        preacher: snap("preacher", 1),
        operator: snap("operator", 1),
      }),
    )
    const reaches = async (test) => {
      for (let i = 0; i < 100 && !test(); i++) await sleep(50)
      return test()
    }
    const open = (role, key) => openEvents(role, key, H8)
    const oldest = await open("operator", KEY)
    let oldestEnded = false
    void oldest.done.then(() => (oldestEnded = true))
    const next = await open("operator", KEY)
    let nextEnded = false
    void next.done.then(() => (nextEnded = true))
    const rest = await Promise.all(Array.from({ length: 126 }, () => open("preacher", PKEY)))
    check(
      "128 phones on one host all keep their stream",
      (await reaches(() => phones === 128)) && !oldestEnded,
      String(phones),
    )
    const extra = await open("operator", KEY)
    check(
      "one more is let in and told the status at once",
      extra.r.status === 200 && (await reaches(() => extra.events.length > 0)),
    )
    check("... the oldest is ended to make room", await reaches(() => oldestEnded))
    check("... nobody else is, and Hark is told 128", !nextEnded && phones === 128, String(phones))
    const again = await open("operator", KEY)
    check(
      "the phone that lost its place gets straight back in",
      again.r.status === 200 && (await reaches(() => again.events.length > 0)),
    )
    for (const s of [next, extra, again, ...rest]) s.cancel()
    h8.ws.send('{"type":"bye"}')
    await h8.closed
  }

  // Last: the directory-wide budget. It uses up every phone's tries for the miss window.
  const H7 = randomBytes(16).toString("hex")
  const h7 = connectHark(H7, TOKEN, sha(KEY))
  await h7.opened
  h7.hello()
  await sleep(500)
  // The misses above were at least 16 s ago. Let their window pass, or it could end
  // part way through this one and start the count again.
  await sleep(15000)
  const CODE7 = (await askCode(h7.ws)).code
  await sleep(300)
  let tripped = -1
  // Ten at a time, so they all land inside one miss window on a busy machine too.
  for (let i = 0; i < 250 && tripped < 0; i += 10) {
    const answers = await Promise.all(
      Array.from({ length: 10 }, (_, k) =>
        post(
          "/api/v1/pair",
          { code: "000001" },
          { "cf-connecting-ip": `10.${(i + k) >> 8}.${(i + k) & 255}.1` },
        ),
      ),
    )
    const first = answers.findIndex(([status]) => status === 429)
    if (first >= 0) tripped = i + first
  }
  check(
    "many addresses, one wrong code each -> 429 after about 100 misses",
    tripped > 50 && tripped <= 110,
    String(tripped),
  )
  ;[s, b] = await post("/api/v1/pair", { code: CODE7 }, { "cf-connecting-ip": "172.16.9.9" })
  check(
    "over the budget, even the right code from a new address -> 429 with retry_after",
    s === 429 && b.error === "too_many" && b.retry_after > 0 && b.retry_after <= 30,
    JSON.stringify(b),
  )
  h7.ws.close()
}

main()
  .catch((e) => {
    console.log("ERROR", e)
    failed++
  })
  .finally(() => {
    console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED")
    process.exit(failed ? 1 : 0)
  })
