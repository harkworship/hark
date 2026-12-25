// Hark phone relay.
//
// Hark keeps one outbound WebSocket to a HostRoom (one Durable Object per
// host id). Phones call this Worker over HTTPS. CodeDirectory is one global
// Durable Object that maps a 6 digit code to the host that owns it.
//
// HostRoom uses a plain WebSocket accept, not the Hibernation API. The
// phone event streams are open responses held in memory, so the object has
// to stay awake while they exist anyway. Only the token hash is saved to
// storage, so a later hello with a different token is still refused.

import { DurableObject } from "cloudflare:workers"
import page from "../../src-tauri/crates/api/src/remote.html"

type Role = "preacher" | "operator"
type Reply = { status: number; body: unknown }
// A message from Hark. Every field is checked before it is used.
type HarkMsg = Record<string, unknown>

const HOST_RE = /^[0-9a-f]{32}$/
const HEX64_RE = /^[0-9a-f]{64}$/
const CODE_RE = /^\d{6}$/
const MAX_BODY = 4096
const REPLY_TIMEOUT_MS = 10_000
// A search goes over the link as typed, cut to this much. Hark cuts it again.
const SEARCH_KIND_MAX = 16
const SEARCH_Q_MAX = 200
const HELLO_TIMEOUT_MS = 10_000
const PING_MS = 15_000
// How long phone streams wait for Hark to come back before they are ended.
const HOST_GRACE_MS = 5_000
// Wrong codes one address may try per window. IPv6 counts per /64, since a
// phone on IPv6 can pick any address in its prefix.
const MISS_LIMIT = 10
const MISS_WINDOW_MS = 10 * 60_000
// Wrong codes from anyone per window. Unknown codes never reach Hark, so its own
// 20-per-code limit can't stop someone walking the shared 6 digit space.
const GLOBAL_MISS_LIMIT = 100
// Hark pings every 10 s. Nothing for this long means the link is dead.
const HARK_SILENT_MS = 30_000
// A host that has been gone this long is treated as ended: phones are told to pair again.
const HOST_GONE_MS = 30 * 60_000
// A host that left without saying bye has its stored state deleted after this.
const ROOM_DELETE_MS = 24 * 60 * 60_000
// How long a code the relay makes lives.
const CODE_TTL_MS = 5 * 60_000
// Tries at a free code before giving up. A million codes, so a miss is rare.
const CODE_TRIES = 8
// The biggest picture kept, in bytes. Matches Hark's own limit, and sits well
// under the 1 MiB a Worker may receive in one WebSocket message.
const MAX_PICTURE = 768 * 1024
// Event streams one Hark may have open, as many as its own phone server takes.
const MAX_STREAMS = 128

// The limits above, unless a test overrides them with `wrangler dev --var NAME:ms`.
function tune(env: Env, name: string, fallback: number): number {
  const v = Number((env as unknown as Record<string, unknown>)[name])
  return Number.isFinite(v) && v > 0 ? v : fallback
}

// The key misses are counted under: the address, or the /64 for IPv6.
function missKey(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip
  const [head, tail = ""] = ip.toLowerCase().split("::")
  const a = head ? head.split(":") : []
  const b = tail ? tail.split(":") : []
  const groups = ip.includes("::") ? [...a, ...Array(8 - a.length - b.length).fill("0"), ...b] : a
  return (
    groups
      .slice(0, 4)
      .map((g) => g.padStart(4, "0"))
      .join(":") + "::/64"
  )
}

const enc = new TextEncoder()

function json(body: unknown, status = 200, extra: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extra },
  })
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// Read a JSON object body, at most 4 KB. Returns a Response when it is bad.
async function readBody(req: Request): Promise<Record<string, unknown> | Response> {
  const declared = Number(req.headers.get("content-length") ?? 0)
  if (declared > MAX_BODY) return json({ error: "too_large" }, 413)
  const text = await req.text()
  if (enc.encode(text).length > MAX_BODY) return json({ error: "too_large" }, 413)
  try {
    const value = JSON.parse(text)
    if (value && typeof value === "object" && !Array.isArray(value)) return value
  } catch {
    // fall through
  }
  return json({ error: "bad_request" }, 400)
}

// What phones hear about a picture. The bytes are fetched, never pushed.
// A JPEG carries the screen_rev it was taken at, as Hark sends it.
function pictureEvent(p: Picture): string {
  const info =
    p.rev === null ? { seq: p.seq, state: p.state } : { seq: p.seq, state: p.state, rev: p.rev }
  return `event: picture\ndata:${JSON.stringify(info)}\n\n`
}

function roleOf(req: Request): Role | null {
  const r = req.headers.get("x-hark-role")
  return r === "preacher" || r === "operator" ? r : null
}

// A role that is there but isn't one of ours is an error, not an operator.
// No role at all still means operator.
function badRole(req: Request): boolean {
  const r = req.headers.get("x-hark-role")
  return r !== null && r !== "preacher" && r !== "operator"
}

// A role in a message from Hark. A message with none is from a Hark that has
// only an operator code, so it means operator.
function msgRole(value: unknown): Role | null {
  if (value === undefined) return "operator"
  return value === "preacher" || value === "operator" ? value : null
}

// A key hash from Hark, or "" when it sent none or a bad one.
function keyHashOf(value: unknown): string {
  return typeof value === "string" && HEX64_RE.test(value) ? value : ""
}

// ---------------------------------------------------------------- Worker

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    const path = url.pathname
    const method = req.method

    if (path === "/") {
      if (method !== "GET") return json({ error: "method_not_allowed" }, 405)
      return new Response(page, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "x-content-type-options": "nosniff",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
            "img-src 'self' data: blob:; font-src data:; connect-src 'self'; " +
            "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        },
      })
    }

    if (path === "/api/v1/health") {
      return json({ status: "ok", service: "hark-relay" })
    }

    if (path === "/host") {
      const host = url.searchParams.get("host") ?? ""
      if (!HOST_RE.test(host)) return json({ error: "bad_host" }, 400)
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: "upgrade_required" }, 426)
      }
      return room(env, host).fetch(req)
    }

    if (path === "/api/v1/pair") {
      if (method !== "POST") return json({ error: "method_not_allowed" }, 405)
      return pair(req, env)
    }

    if (
      path === "/api/v1/status" ||
      path === "/api/v1/events" ||
      path === "/api/v1/picture" ||
      path === "/api/v1/control" ||
      path === "/api/v1/search"
    ) {
      const want = path === "/api/v1/control" ? "POST" : "GET"
      if (method !== want) return json({ error: "method_not_allowed" }, 405)
      const host = req.headers.get("x-hark-host") ?? ""
      const key = req.headers.get("x-hark-key") ?? ""
      if (!HOST_RE.test(host) || !key) return json({ error: "wrong_key" }, 401)
      return room(env, host).fetch(req)
    }

    return json({ error: "not_found" }, 404)
  },
}

function room(env: Env, host: string) {
  return env.HOST_ROOM.get(env.HOST_ROOM.idFromName(host))
}

function directory(env: Env) {
  const ns = env.CODE_DIRECTORY as unknown as DurableObjectNamespace<CodeDirectory>
  return ns.get(ns.idFromName("codes"))
}

async function pair(req: Request, env: Env): Promise<Response> {
  const body = await readBody(req)
  if (body instanceof Response) return body
  const code = typeof body.code === "string" ? body.code.trim() : ""
  const ip = req.headers.get("cf-connecting-ip") ?? "unknown"
  const dir = directory(env)

  const found = await dir.lookup(CODE_RE.test(code) ? code : "", ip)
  if (found.kind === "limited")
    return json({ error: "too_many", retry_after: found.retry_after }, 429)
  if (found.kind === "unknown") return json({ error: "wrong_code" }, 401)

  const r = await room(env, found.host).fetch("https://room/pair", {
    method: "POST",
    headers: { "x-hark-host": found.host },
    body: JSON.stringify({ code, client: ip }),
  })
  if (r.status === 200) {
    const reply = (await r.json()) as { key?: string; role?: Role }
    return json({ key: reply.key, role: reply.role ?? found.role, host: found.host })
  }
  // Hark said no (wrong code on its side). That counts as a miss too.
  if (r.status === 401) await dir.miss(ip)
  return new Response(r.body, r)
}

// ----------------------------------------------------------- CodeDirectory

// Six digits, each equally likely. Values past the last whole multiple of a
// million are thrown away so the low codes aren't favoured.
function randomCode(): string {
  const limit = 4_294_000_000
  const buf = new Uint32Array(1)
  do crypto.getRandomValues(buf)
  while (buf[0]! >= limit)
  return String(buf[0]! % 1_000_000).padStart(6, "0")
}

type Entry = { host: string; role: Role; expires_at: number }
type Misses = { n: number; until: number }
type Lookup =
  | { kind: "found"; host: string; role: Role }
  | { kind: "unknown" }
  | { kind: "limited"; retry_after: number }

export class CodeDirectory extends DurableObject<Env> {
  private lastPurge = 0

  private window(): number {
    return tune(this.env, "HARK_MISS_WINDOW_MS", MISS_WINDOW_MS)
  }

  // Find the host for a code. Every unknown code counts as a miss for the
  // address and for the directory as a whole.
  lookup(code: string, ip: string): Lookup {
    const now = Date.now()
    this.purge(now)
    const kv = this.ctx.storage.kv
    // Over the directory-wide budget, every lookup waits, right code or not.
    const all = kv.get<Misses>("g")
    if (all && all.until > now && all.n >= GLOBAL_MISS_LIMIT) {
      return { kind: "limited", retry_after: Math.ceil((all.until - now) / 1000) }
    }
    const m = kv.get<Misses>("m:" + missKey(ip))
    if (m && m.until > now && m.n >= MISS_LIMIT) {
      return { kind: "limited", retry_after: Math.ceil((m.until - now) / 1000) }
    }
    const e = code ? kv.get<Entry>("c:" + code) : undefined
    if (e && e.expires_at > now) return { kind: "found", host: e.host, role: e.role ?? "operator" }
    this.miss(ip)
    return { kind: "unknown" }
  }

  miss(ip: string): void {
    const now = Date.now()
    const kv = this.ctx.storage.kv
    for (const key of ["m:" + missKey(ip), "g"]) {
      const m = kv.get<Misses>(key)
      if (m && m.until > now) kv.put(key, { n: m.n + 1, until: m.until })
      else kv.put(key, { n: 1, until: now + this.window() })
    }
  }

  // Make a code for one of a host's roles: six random digits nobody else
  // holds, with leading zeros kept. That role's old code is dropped and the
  // other role's stays. Null if every try was taken. Hark never picks a code,
  // so it can't use this to find out which are live.
  assign(host: string, role: Role, ttl_ms: number): string | null {
    const now = Date.now()
    this.purge(now)
    const kv = this.ctx.storage.kv
    for (let i = 0; i < CODE_TRIES; i++) {
      const code = randomCode()
      const taken = kv.get<Entry>("c:" + code)
      if (taken && taken.expires_at > now) continue
      this.unregister(host, role)
      kv.put("c:" + code, { host, role, expires_at: now + ttl_ms })
      kv.put(`h:${host}:${role}`, code)
      return code
    }
    return null
  }

  // Drop a host's code for one role, or for both when no role is given.
  unregister(host: string, role?: Role): void {
    const kv = this.ctx.storage.kv
    for (const r of role ? [role] : (["preacher", "operator"] as const)) {
      const old = kv.get<string>(`h:${host}:${r}`)
      if (old === undefined) continue
      const e = kv.get<Entry>("c:" + old)
      if (e && e.host === host && e.role === r) kv.delete("c:" + old)
      kv.delete(`h:${host}:${r}`)
    }
  }

  // Drop dead entries, at most once a minute.
  private purge(now: number) {
    if (now - this.lastPurge < 60_000) return
    this.lastPurge = now
    const kv = this.ctx.storage.kv
    const dead: string[] = []
    for (const [k, v] of kv.list<Entry & Misses>()) {
      const end = k.startsWith("c:")
        ? v.expires_at
        : k === "g" || k.startsWith("m:")
          ? v.until
          : Infinity
      if (end <= now) dead.push(k)
    }
    for (const k of dead) kv.delete(k)
  }
}

// ---------------------------------------------------------------- HostRoom

type Stream = { role: Role | null; send: (text: string) => void; close: () => void }

// The latest picture of Hark's main screen. Only the newest is kept, in memory,
// and only while an operator phone is connected.
type Picture = {
  seq: number
  state: "ok" | "closed" | "failed"
  rev: number | null
  bytes: ArrayBuffer | null
}

export class HostRoom extends DurableObject<Env> {
  private hostId = ""
  private ws: WebSocket | null = null
  // The hash of each role's key. A phone's role is the one its key matches.
  // A Hark with no preacher key leaves the preacher's empty, so no key opens it.
  private keyHash = ""
  private preacherKeyHash = ""
  private status: Partial<Record<Role, unknown>> = {}
  private picture: Picture | null = null
  private streams = new Set<Stream>()
  private pending = new Map<number, (r: Reply | null) => void>()
  private nextId = 1
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private lastClients = ""
  private graceTimer: ReturnType<typeof setTimeout> | null = null
  // Hark said bye, or was gone for a day. This host id never comes back.
  private ended: boolean

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.ended = ctx.storage.kv.get("ended") !== undefined
  }

  // Phones with a link to a host that is gone for good are told to pair again.
  private isGone(): boolean {
    if (this.ended) return true
    if (this.ws) return false
    const left = this.ctx.storage.kv.get<number>("left")
    return left !== undefined && Date.now() - left > tune(this.env, "HARK_GONE_MS", HOST_GONE_MS)
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname === "/host") return this.accept(req, url.searchParams.get("host") ?? "")
    this.hostId = req.headers.get("x-hark-host") ?? this.hostId
    if (url.pathname === "/pair") return this.pair(req)
    if (this.isGone()) return json({ error: "wrong_key" }, 401)
    if (!this.ws) return json({ error: "hark_offline" }, 503)
    const keyHash = await sha256Hex(req.headers.get("x-hark-key") ?? "")
    const keyRole = this.keyRole(keyHash)
    if (!keyRole) return json({ error: "wrong_key" }, 401)
    if (badRole(req)) return json({ error: "wrong_role" }, 400)
    // The key decides. A preacher key is a preacher whatever the header says.
    // An operator key may say it is a preacher, or nothing, as a script does.
    const role = keyRole === "preacher" ? "preacher" : roleOf(req)
    if (url.pathname === "/api/v1/status") return this.statusReply(role)
    if (url.pathname === "/api/v1/events") return this.events(role)
    if (url.pathname === "/api/v1/picture") return this.pictureReply(role)
    if (url.pathname === "/api/v1/search") return this.search(url, keyHash, role)
    return this.control(req, keyHash, role)
  }

  // Which role's key this is, or null. Both are compared whatever the answer.
  private keyRole(hash: string): Role | null {
    const preacher = HEX64_RE.test(this.preacherKeyHash) && sameText(hash, this.preacherKeyHash)
    const operator = HEX64_RE.test(this.keyHash) && sameText(hash, this.keyHash)
    return preacher ? "preacher" : operator ? "operator" : null
  }

  // ---- Hark side

  private accept(req: Request, host: string): Response {
    this.hostId = host
    const [client, server] = Object.values(new WebSocketPair())
    server.accept()
    let hello = false
    let heard = Date.now()
    const timer = setTimeout(() => {
      if (!hello) server.close(4002, "hello timeout")
    }, HELLO_TIMEOUT_MS)
    // Hark pings every 10 s. A link that says nothing for much longer is dead
    // even if TCP hasn't noticed, so drop it and let the grace period run.
    const silent = tune(this.env, "HARK_SILENT_MS", HARK_SILENT_MS)
    const watch = setInterval(
      () => {
        if (!hello || Date.now() - heard < silent) return
        this.left(server, timer, watch)
        server.close(4006, "silent")
      },
      Math.max(500, silent / 4),
    )

    server.addEventListener("message", async (ev) => {
      heard = Date.now()
      // Binary is a picture. Everything else Hark says is JSON text.
      if (typeof ev.data !== "string") {
        if (hello && this.ws === server && ev.data instanceof ArrayBuffer)
          this.pictureFrame(ev.data)
        return
      }
      let msg: HarkMsg
      try {
        msg = JSON.parse(String(ev.data))
      } catch {
        return
      }
      if (!msg || typeof msg !== "object") return
      if (!hello) {
        if (msg.type !== "hello") return server.close(4000, "hello first")
        hello = await this.hello(server, msg)
        if (hello) clearTimeout(timer)
        return
      }
      if (this.ws === server) await this.fromHark(msg)
    })
    server.addEventListener("close", () => this.left(server, timer, watch))
    server.addEventListener("error", () => server.close(1011, "error"))
    return new Response(null, { status: 101, webSocket: client })
  }

  // Hark's socket is gone. Safe to call twice.
  private left(
    server: WebSocket,
    hello: ReturnType<typeof setTimeout>,
    watch: ReturnType<typeof setInterval>,
  ) {
    clearTimeout(hello)
    clearInterval(watch)
    if (this.ws !== server) return
    this.ws = null
    for (const done of [...this.pending.values()]) done(null)
    this.pending.clear()
    this.lastClients = ""
    // A blip keeps the phones. If Hark stays away, end their streams so they
    // don't sit on a status that still pings but will never change. Ended,
    // they retry, get hark_offline and say they can't reach Hark.
    if (this.graceTimer) clearTimeout(this.graceTimer)
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null
      if (this.ws) return
      this.status = {}
      this.picture = null
      this.endStreams()
    }, HOST_GRACE_MS)
    void directory(this.env).unregister(this.hostId)
    // Remember when it left, for the 30 minute rule, and clean up after a day.
    this.ctx.storage.kv.put("left", Date.now())
    void this.ctx.storage.setAlarm(Date.now() + tune(this.env, "HARK_DELETE_MS", ROOM_DELETE_MS))
  }

  // Hark said bye: it is stopping on purpose and this host id is finished.
  // Phones are ended now, the token and state are deleted, and every call from
  // here on answers wrong_key, so phones pair again instead of waiting.
  private async bye() {
    this.ended = true
    const ws = this.ws
    this.ws = null
    if (this.graceTimer) clearTimeout(this.graceTimer)
    this.graceTimer = null
    for (const done of [...this.pending.values()]) done(null)
    this.pending.clear()
    this.status = {}
    this.picture = null
    this.keyHash = ""
    this.preacherKeyHash = ""
    this.endStreams()
    await directory(this.env).unregister(this.hostId)
    await this.ctx.storage.deleteAll()
    this.ctx.storage.kv.put("ended", 1)
    ws?.close(1000, "bye")
  }

  // A day after the host left without bye, drop what is stored for it. The
  // ended mark stays, so the host id can't be taken over later.
  async alarm() {
    if (this.ws) return
    const left = this.ctx.storage.kv.get<number>("left")
    if (left === undefined || Date.now() - left < tune(this.env, "HARK_DELETE_MS", ROOM_DELETE_MS))
      return
    await this.ctx.storage.deleteAll()
    this.ctx.storage.kv.put("ended", 1)
    this.ended = true
  }

  private async hello(ws: WebSocket, msg: HarkMsg): Promise<boolean> {
    if (this.ended) {
      ws.close(4005, "ended")
      return false
    }
    if (
      msg.host !== this.hostId ||
      typeof msg.token !== "string" ||
      typeof msg.key_hash !== "string" ||
      !HEX64_RE.test(msg.key_hash)
    ) {
      ws.close(4003, "bad hello")
      return false
    }
    const tokenHash = await sha256Hex(msg.token)
    const kv = this.ctx.storage.kv
    const saved = kv.get<string>("token")
    if (saved !== undefined && !sameText(saved, tokenHash)) {
      ws.close(4001, "wrong token")
      return false
    }
    if (saved === undefined) kv.put("token", tokenHash)
    kv.delete("left")
    void this.ctx.storage.deleteAlarm()

    if (this.ws && this.ws !== ws) this.ws.close(4004, "replaced")
    this.ws = ws
    // A new socket starts with no counts. Hark zeroes its own when a link
    // drops, and the old socket's left() won't clear this once it's replaced.
    this.lastClients = ""
    if (this.graceTimer) clearTimeout(this.graceTimer)
    this.graceTimer = null
    const preacherHash = keyHashOf(msg.preacher_key_hash)
    if (
      (this.keyHash && this.keyHash !== msg.key_hash) ||
      (this.preacherKeyHash && this.preacherKeyHash !== preacherHash)
    ) {
      this.endStreams()
    }
    this.keyHash = msg.key_hash
    this.preacherKeyHash = preacherHash
    ws.send(JSON.stringify({ type: "ready" }))
    this.sendClients()
    return true
  }

  private async fromHark(msg: HarkMsg) {
    switch (msg.type) {
      case "status":
        for (const role of ["preacher", "operator"] as const) {
          if (msg[role] === undefined) continue
          this.status[role] = msg[role]
          const text = `event: status\ndata:${JSON.stringify(msg[role])}\n\n`
          for (const s of this.streams) if ((s.role ?? "operator") === role) s.send(text)
        }
        break
      case "picture":
        if (msg.state === "closed" || msg.state === "failed")
          this.keepPicture(msg.seq, msg.state, null, null)
        break
      // Hark can clear a code but never choose one. A chosen code would let
      // a fake Hark learn which codes are live from the answer.
      case "code": {
        const role = msgRole(msg.role)
        if (msg.code === null && role) await directory(this.env).unregister(this.hostId, role)
        break
      }
      case "new_code": {
        const id = msg.id
        const role = msgRole(msg.role)
        if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0 || !role) return
        const code = await directory(this.env).assign(this.hostId, role, CODE_TTL_MS)
        this.ws?.send(
          JSON.stringify(
            code === null
              ? { type: "code", id, role, code: null }
              : { type: "code", id, role, code, ttl_ms: CODE_TTL_MS },
          ),
        )
        break
      }
      case "ping":
        this.ws?.send(JSON.stringify({ type: "pong" }))
        break
      case "bye":
        await this.bye()
        break
      case "key":
        if (typeof msg.key_hash === "string" && HEX64_RE.test(msg.key_hash)) {
          this.keyHash = msg.key_hash
          this.preacherKeyHash = keyHashOf(msg.preacher_key_hash)
          this.endStreams()
        }
        break
      case "reply": {
        const done = this.pending.get(Number(msg.id))
        if (done) {
          this.pending.delete(Number(msg.id))
          done({ status: Number(msg.status) || 500, body: msg.body ?? null })
        }
        break
      }
    }
  }

  // A picture from Hark: eight bytes of sequence number, eight of the
  // screen_rev it was taken at, then the JPEG.
  private pictureFrame(data: ArrayBuffer) {
    if (data.byteLength <= 16 || data.byteLength > 16 + MAX_PICTURE) return
    const view = new DataView(data)
    const seq = view.getBigUint64(0)
    const rev = view.getBigUint64(8)
    const max = BigInt(Number.MAX_SAFE_INTEGER)
    if (seq > max || rev > max) return
    this.keepPicture(Number(seq), "ok", Number(rev), data.slice(16))
  }

  // Keep the newest picture and tell operator phones it changed. Nothing is
  // kept while no operator is connected, so a still room costs nothing here.
  private keepPicture(
    seq: unknown,
    state: Picture["state"],
    rev: number | null,
    bytes: ArrayBuffer | null,
  ) {
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return
    if (!this.hasOperator()) return
    this.picture = { seq, state, rev, bytes }
    const text = pictureEvent(this.picture)
    for (const s of this.streams) if ((s.role ?? "operator") === "operator") s.send(text)
  }

  private hasOperator(): boolean {
    for (const s of this.streams) if ((s.role ?? "operator") === "operator") return true
    return false
  }

  // Send a request to Hark and wait for its reply. Null means no answer.
  private ask(msg: Record<string, unknown>): Promise<Reply | null> {
    const ws = this.ws
    if (!ws) return Promise.resolve(null)
    const id = this.nextId++
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve(null)
      }, REPLY_TIMEOUT_MS)
      this.pending.set(id, (r) => {
        clearTimeout(timer)
        resolve(r)
      })
      ws.send(JSON.stringify({ ...msg, id }))
    })
  }

  // ---- phone side

  private async pair(req: Request): Promise<Response> {
    if (!this.ws) return json({ error: "hark_offline" }, 503)
    const { code, client } = (await req.json()) as { code: string; client: string }
    const r = await this.ask({ type: "pair", code, client })
    if (!r) return json({ error: "hark_unreachable" }, 504)
    // The key Hark hands out says which role it opens. If Hark's word and the
    // key disagree, the key wins.
    const reply = r.body as { key?: unknown; role?: unknown } | null
    if (r.status === 200 && reply && typeof reply.key === "string") {
      const role = this.keyRole(await sha256Hex(reply.key)) ?? msgRole(reply.role)
      return json({ ...reply, role }, 200)
    }
    return json(r.body, r.status)
  }

  // The picture bytes, for an operator or a script. 204 when there is none.
  private pictureReply(role: Role | null): Response {
    if (role === "preacher") return json({ error: "not_allowed" }, 403)
    const bytes = this.picture?.bytes
    if (!this.picture || !bytes)
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } })
    // The number says which picture this is, so a phone told about 7 that gets 8 does not fetch 8 again.
    // The rev says which screen it shows.
    return new Response(bytes, {
      headers: {
        "content-type": "image/jpeg",
        "cache-control": "no-store",
        "x-hark-picture": String(this.picture.seq),
        "x-hark-picture-rev": String(this.picture.rev ?? 0),
      },
    })
  }

  private statusReply(role: Role | null): Response {
    const snap = this.status[role ?? "operator"]
    if (snap === undefined) return json({ error: "no_status" }, 503)
    return json(snap)
  }

  // The body can arrive after Disconnect all has changed the key, so the key is
  // checked again here, and Hark checks it once more against its own.
  private async control(req: Request, keyHash: string, role: Role | null): Promise<Response> {
    const body = await readBody(req)
    if (body instanceof Response) return body
    if (!this.keyRole(keyHash)) return json({ error: "wrong_key" }, 401)
    const r = await this.ask({ type: "control", role, body, key_hash: keyHash })
    if (!r)
      return this.ws
        ? json({ error: "hark_unreachable" }, 504)
        : json({ error: "hark_offline" }, 503)
    return json(r.body, r.status)
  }

  // Hark runs the lookup and decides who may ask, so a preacher's search comes
  // back as Hark's own 403. Only the length is capped here, so a pasted page
  // is not carried over the link.
  private async search(url: URL, keyHash: string, role: Role | null): Promise<Response> {
    const kind = (url.searchParams.get("kind") ?? "").slice(0, SEARCH_KIND_MAX)
    const q = (url.searchParams.get("q") ?? "").slice(0, SEARCH_Q_MAX)
    const r = await this.ask({ type: "search", role, kind, q, key_hash: keyHash })
    if (!r)
      return this.ws
        ? json({ error: "hark_unreachable" }, 504)
        : json({ error: "hark_offline" }, 503)
    return json(r.body, r.status)
  }

  private events(role: Role | null): Response {
    const encoder = new TextEncoder()
    let stream: Stream
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        stream = {
          role,
          send: (text) => {
            try {
              controller.enqueue(encoder.encode(text))
            } catch {
              this.dropStream(stream)
            }
          },
          close: () => {
            try {
              controller.close()
            } catch {
              // already closed
            }
          },
        }
        this.streams.add(stream)
        this.makeRoom()
        const snap = this.status[role ?? "operator"]
        if (snap !== undefined) stream.send(`event: status\ndata:${JSON.stringify(snap)}\n\n`)
        if (this.picture && role !== "preacher") stream.send(pictureEvent(this.picture))
        this.pingTimer ??= setInterval(() => {
          for (const s of this.streams) s.send(": ping\n\n")
        }, PING_MS)
        this.sendClients()
      },
      cancel: () => this.dropStream(stream),
    })
    return new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
    })
  }

  // Over the limit, end the oldest stream and never refuse the new one: a phone
  // that lost its signal leaves its old stream behind and has to get back in.
  // A phone that was still there connects again by itself.
  private makeRoom() {
    if (this.streams.size <= MAX_STREAMS) return
    const [oldest] = this.streams
    if (!oldest) return
    this.dropStream(oldest)
    oldest.close()
  }

  private dropStream(s: Stream) {
    if (!this.streams.delete(s)) return
    if (!this.hasOperator()) this.picture = null
    if (this.streams.size === 0 && this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    this.sendClients()
  }

  private endStreams() {
    const all = [...this.streams]
    this.streams.clear()
    this.picture = null
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
    for (const s of all) s.close()
    this.sendClients()
  }

  // Tell Hark how many phones have a stream open, when the numbers change.
  private sendClients() {
    let preacher = 0
    let operator = 0
    for (const s of this.streams) {
      if (s.role === "preacher") preacher++
      else if (s.role === "operator") operator++
    }
    const text = JSON.stringify({ type: "clients", preacher, operator })
    if (text === this.lastClients) return
    if (!this.ws) return
    this.lastClients = text
    this.ws.send(text)
  }
}
