import { invoke } from "@tauri-apps/api/core"
import { onChapterLoaded } from "@/lib/chapters"
import { onFontsLoaded } from "@/lib/measure-canvas"
import { stageKey } from "@/lib/screen-geometry"
import { openSettings, useSettingsDialogStore } from "@/lib/settings-dialog"
import { useStageStore } from "@/lib/stage-sync"
import { currentProgramRevision, useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { usePresentationStore } from "@/stores/presentation-store"
import {
  NO_CLIENTS,
  NO_CODES,
  NO_HOLD,
  REMOTE_ROLES,
  RELAY_OFF,
  useRemoteStore,
  type CodeHold,
  type PhoneLink,
  type RelayStatus,
  type RemoteClients,
  type RemoteCode,
  type RemoteRole,
  type RemoteServers,
  type RemoteSource,
} from "@/stores/remote-store"
import { chapterOf } from "@/search/data"
import { sendSong, sendVerses } from "@/search/actions"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { island } from "./island"
import { NOT_RUNNING } from "./not-running"
import { notify } from "./notify"
import {
  currentHeardId,
  isBlanked,
  previewHolds,
  previewRevision,
  recordOutcome,
  snapshot,
  videoJumped,
} from "./remote-snapshot"
import { subscribeProgress } from "./program-progress"
import { watchSermon } from "./remote-sermon"
import { resumeWindowNow, sermon } from "./sermon"
import { all, on } from "./tauri"

/** OSC and HTTP payloads arrive as JSON strings or objects. */
function parse(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const v: unknown = JSON.parse(raw)
      return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {}
}

const broadcast = () => useBroadcastStore.getState()

/** Why a command was refused, in words the operator can read, or null when it ran. */
type Refusal = string | null

const BLANKED = "Screen is blanked"
const SCREEN_MOVED = "The screen changed. Check what Blank is holding, then try again."

/** Run `act` unless Blank is on. */
function unlessBlanked(act: () => void): Refusal {
  if (isBlanked(broadcast())) return BLANKED
  act()
  return null
}

/** A song from the phone's Search: "<hymnal>:<id>". */
function songOfId(raw: unknown) {
  const [hymnalSlug, id] =
    typeof raw === "string" ? (raw.split(/:(?=[^:]*$)/) as [string, string?]) : []
  const number = /^\d+$/.test(id ?? "") ? Number(id) : NaN
  if (!hymnalSlug || Number.isNaN(number)) return null
  return { id: number, hymnalSlug, number: null, title: "", collection: "" }
}

/** A verse or a run of verses: "<translation>:<book>:<chapter>:<verse>" or "...:<from>-<to>". */
function verseOfId(raw: unknown) {
  const m = typeof raw === "string" ? /^(\d+):(\d+):(\d+):(\d+)(?:-(\d+))?$/.exec(raw) : null
  if (!m) return null
  const [translationId, book, chapter, from] = [m[1], m[2], m[3], m[4]].map(Number) as [
    number,
    number,
    number,
    number,
  ]
  return { translationId, book, chapter, from, to: m[5] === undefined ? from : Number(m[5]) }
}

const LOADING_MOVED = "Preview changed while that loaded. Pick it again if you still want it."
const PICKED_AGAIN = "A newer pick took its place"

/** Counts Search picks from phones, so the newest one wins whichever loads first. */
let picks = 0

/**
 * Whether a Search pick may still land in Preview once it has loaded. Blank
 * may have gone on, the booth or another phone may have put something else
 * in Preview, a newer pick may be on its way, or the server that sent it may
 * have gone.
 */
function stillWanted(rev: number, sent: () => boolean): () => Refusal | undefined {
  const pick = ++picks
  return () => {
    if (!sent()) return "Remote was turned off"
    if (isBlanked(broadcast())) return BLANKED
    if (pick !== picks) return PICKED_AGAIN
    if (previewRevision() !== rev) return LOADING_MOVED
    return undefined
  }
}

async function cueVerse(
  place: NonNullable<ReturnType<typeof verseOfId>>,
  check: () => Refusal | undefined,
): Promise<Refusal> {
  const verses = (await chapterOf(place.translationId, place.book, place.chapter)).filter(
    (v) => v.verse >= place.from && v.verse <= place.to,
  )
  const late = check()
  if (late !== undefined) return late
  if (verses.length === 0) {
    island.notify({ tone: "error", title: "Couldn't open that verse" })
    return "Couldn't open that verse"
  }
  sendVerses(verses)
  return null
}

const PREVIEW_MOVED = "Preview changed. Check it and press Show again."
const NOT_TAKEN = "Hark didn't show it. Check Preview, then press Show again."

/**
 * Take Preview to the room. A phone sends the revision of the Preview it
 * saw, and a different or missing one is refused, so a Show can't put up
 * something the operator hasn't looked at. Stream Deck and OSC have no
 * screen to look at, so they carry none and are let through.
 */
function show(source: RemoteSource | undefined, rev: unknown): Refusal {
  if (isBlanked(broadcast())) return BLANKED
  if (!previewHolds(broadcast())) return "Preview is empty"
  if ((source === "operator" || source === "preacher") && rev !== previewRevision()) {
    return PREVIEW_MOVED
  }
  return scheduleActions.commitLive() ? null : NOT_TAKEN
}

/** The heard card is the one the island shows now, not an older one a phone remembers. */
function withHeardCard(id: unknown, act: () => Refusal): Refusal {
  if (isBlanked(broadcast())) return BLANKED
  if (typeof id !== "string" || id !== currentHeardId()) return "That card has gone"
  return act()
}

/** Whether the server run a command came through is still the current one. */
type Sent = () => boolean

const commands: Record<
  string,
  (p: Record<string, unknown>, source: RemoteSource, sent: Sent) => Refusal | Promise<Refusal>
> = {
  next: () => unlessBlanked(() => scheduleActions.liveAdvance(1)),
  prev: () => unlessBlanked(() => scheduleActions.liveAdvance(-1)),
  show: (p, source) => show(source, p.preview_rev),
  hide: () => {
    broadcast().clearProgram()
    return null
  },
  // A phone's on_air can't carry a revision, so it can't turn the screen on.
  on_air: (p, source) => {
    if (p.active === true) return show(source, undefined)
    if (p.active === false) broadcast().clearProgram()
    return null
  },
  theme: (p) => {
    const name = typeof p.name === "string" ? p.name.toLowerCase() : null
    const theme = broadcast().themes.find((t) => t.name.toLowerCase() === name)
    if (!theme) return "No scripture theme with that name"
    broadcast().setDefaultTheme("scripture", theme.id)
    return null
  },
  // The store keeps it between 0.80 and 1.
  confidence: (p) => {
    if (typeof p.value !== "number" || !Number.isFinite(p.value)) return "That isn't a number"
    useSettingsStore.getState().setConfidenceThreshold(p.value)
    return null
  },
  // True blanks, false brings the screen back, anything else toggles. A
  // phone's unblank carries the screen it saw, so one that arrives late can't
  // bring back something the booth put up and hid meanwhile.
  blank: (p, source) => {
    const want = typeof p.value === "boolean" ? p.value : null
    const blanked = isBlanked(broadcast())
    if (want !== null && want === blanked) return null
    const phone = source === "operator" || source === "preacher"
    if (blanked && phone && p.screen_rev !== currentProgramRevision()) return SCREEN_MOVED
    broadcast().toggleBlack()
    return null
  },
  cue_item: (p) => {
    if (isBlanked(broadcast())) return BLANKED
    const id = typeof p.id === "string" ? p.id : ""
    if (!useScheduleStore.getState().items.some((i) => i.id === id)) return "Not in the schedule"
    return scheduleActions.selectItem(id) ? null : "That item has nothing to show"
  },
  cue_song: (p, _source, sent) => {
    if (isBlanked(broadcast())) return BLANKED
    const hit = songOfId(p.id)
    if (!hit) return "Not a song Hark knows"
    const check = stillWanted(previewRevision(), sent)
    return sendSong(hit, undefined, () => check() === undefined).then((cued) =>
      cued ? null : (check() ?? "Couldn't open that song"),
    )
  },
  cue_verse: (p, _source, sent) => {
    if (isBlanked(broadcast())) return BLANKED
    const place = verseOfId(p.id)
    if (!place) return "Not a verse Hark knows"
    return cueVerse(place, stillWanted(previewRevision(), sent))
  },
  // A press while Sermon is already in that state does nothing, so a late or
  // doubled tap can't end a sermon it meant to start.
  sermon_start: () => {
    if (!useSermonSummaryStore.getState().enabled) sermon.toggle()
    return null
  },
  sermon_end: () => {
    if (useSermonSummaryStore.getState().enabled) sermon.toggle()
    return null
  },
  sermon_resume: () => {
    if (useSermonSummaryStore.getState().enabled) return null
    if (!resumeWindowNow()) return "The ten minutes to resume are over"
    sermon.toggle()
    return null
  },
  preview_heard: (p) =>
    withHeardCard(p.id, () => {
      island.previewHeard()
      return null
    }),
  show_heard: (p) =>
    withHeardCard(p.id, () => (island.showHeard() ? null : "That card just appeared. Try again.")),
}

/** The ports Hark asks for. When one is taken, the backend picks a free one. */
const HTTP_PORT = 8080
const OSC_PORT = 8000

interface RemoteAddress {
  ip: string | null
  /** The Operator phone page, with that role's key for this run of the server in it. */
  phoneUrl: string | null
  qrSvg: string | null
  /** The Operator phone link through the relay, while it is connected. */
  relayUrl?: string | null
  /** The same three for a Preacher phone. */
  preacher?: PhoneLink | null
  /** The relay's name, such as remote-hark.jtechinnovations.tech. */
  relayHost?: string
}

const setServers = (patch: Partial<RemoteServers>) =>
  useRemoteStore.setState((s) => ({ servers: { ...s.servers, ...patch } }))

const PHONE_OFF = {
  running: false,
  httpPort: null,
  phoneUrl: null,
  qrSvg: null,
  preacher: null,
  finding: false,
  relayUrl: null,
}

export type Transport = "http" | "osc"

/** What a server start returns: its port, and the number its events carry. */
interface RemoteStart {
  port: number
  generation: number
}

/** A remote command as the backend emits it, tagged with the server run it came through. */
interface RemoteEvent {
  transport: Transport
  generation: number
  source?: RemoteSource
  data: unknown
}

/**
 * The server run whose commands Hark acts on, per transport. Null from the
 * moment a switch goes off: Tauri can still deliver events the stopped
 * server sent, and those must not reach the broadcast.
 */
const live: Record<Transport, number | null> = { http: null, osc: null }

/**
 * The latest switch change per transport. A start or stop that finishes
 * after a newer change does not touch that switch, its error or `live`.
 */
const latest: Record<Transport, number> = { http: 0, osc: 0 }

/** A switch changed. Its old server's commands stop counting right away. */
function request(transport: Transport): number {
  live[transport] = null
  return ++latest[transport]
}

/**
 * Stop a server. Null once the backend confirms it stopped or was not
 * running. Otherwise why the stop failed: it may not have reached the
 * backend, so the server may still run.
 */
async function stopServer(transport: Transport): Promise<string | null> {
  try {
    await invoke(transport === "http" ? "stop_http" : "stop_osc")
    return null
  } catch (e) {
    const msg = String(e)
    return msg === NOT_RUNNING[transport] ? null : msg
  }
}

/** The island notice for a server Hark couldn't stop at launch. */
const STOP_FAILED = "remote-stop-failed"

/**
 * Settings may be closed at launch, so a server left from before a reload
 * that can't be stopped is also said in the island. A paired phone may still
 * read the on-air state, so the notice does not time out. It stays until
 * the operator closes it, a newer notice replaces it, or both stops go
 * through.
 */
function launchStopFailed(detail: string): void {
  notify.error("Hark couldn't stop remote control", {
    detail,
    id: STOP_FAILED,
    ms: 0,
    action: { label: "Open Settings", run: () => openSettings("remote") },
  })
}

/** Take the launch notice down once both servers' stops have gone through. */
function stopsConfirmed(): void {
  const { stopError, oscStopError } = useRemoteStore.getState().servers
  if (stopError === null && oscStopError === null) island.clearNotice(STOP_FAILED)
}

/**
 * Server starts and stops run one after another, so a quick off and on
 * cannot leave a server half started.
 */
let applying: Promise<void> = Promise.resolve()
function queue(step: () => Promise<void>): Promise<void> {
  applying = applying.then(step)
  return applying
}

/**
 * Start or stop the phone server to match its switch. The server is stopped
 * first either way: after the window reloads, the one from before can still
 * be running. When it can't start, the switch goes back off and the error
 * stays until the switch is turned on again.
 *
 * When a stop fails, the server may still run, so nothing starts over it.
 * `stopError` says so until a stop goes through, and Settings offers the stop
 * again. Turning the switch back off sends that stop once more.
 */
function applyHttp(on: boolean, launch = false): Promise<void> {
  const req = request("http")
  const current = () => req === latest.http
  return queue(async () => {
    setServers(on ? { busy: true, error: null } : { busy: true })
    const stopError = await stopServer("http")
    setServers({ ...PHONE_OFF, stopError })
    phoneGone()
    if (stopError === null) stopsConfirmed()
    else if (launch) launchStopFailed(stopError)
    if (on && stopError !== null) {
      if (current()) useSettingsStore.getState().setRemoteControl(false)
    } else if (on) {
      try {
        const { port, generation } = await invoke<RemoteStart>("start_http", { port: HTTP_PORT })
        setServers({ running: true, httpPort: port })
        if (current()) {
          live.http = generation
          relayAsked = false
          void syncRelay()
          ensureCode()
          setServers({ finding: true })
          lookUpPhoneAddress(req)
        }
      } catch (e) {
        setServers({ ...PHONE_OFF, stopError: await stopServer("http") })
        phoneGone()
        // A newer change is already queued and decides the switch.
        if (current()) {
          setServers({ error: String(e) })
          useSettingsStore.getState().setRemoteControl(false)
        }
      }
    }
    setServers({ busy: false })
  })
}

/** Start or stop the control pad server to match its switch, as `applyHttp` does. */
function applyOsc(on: boolean, launch = false): Promise<void> {
  const req = request("osc")
  const current = () => req === latest.osc
  return queue(async () => {
    setServers(on ? { oscBusy: true, oscError: null } : { oscBusy: true })
    const oscStopError = await stopServer("osc")
    setServers({ oscPort: null, oscFinding: false, oscStopError })
    if (oscStopError === null) stopsConfirmed()
    else if (launch) launchStopFailed(oscStopError)
    if (on && oscStopError !== null) {
      if (current()) useSettingsStore.getState().setOscControl(false)
    } else if (on) {
      try {
        const { port, generation } = await invoke<RemoteStart>("start_osc", { port: OSC_PORT })
        setServers({ oscPort: port })
        if (current()) {
          live.osc = generation
          setServers({ oscFinding: true })
          lookUpPadAddress(req)
        }
      } catch (e) {
        setServers({ oscPort: null })
        // A newer change is already queued and decides the switch.
        if (current()) {
          setServers({ oscError: String(e) })
          useSettingsStore.getState().setOscControl(false)
        }
      }
    }
    setServers({ oscBusy: false })
  })
}

/*
 * The address lookups after a start stay out of the start and stop queue, so
 * a switch turned off meanwhile stops its server without waiting for them. A
 * newer change to the switch makes the reply out of date, so it is dropped.
 *
 * Lookups are numbered as they are sent and can reply out of order. Settings
 * keeps the address, and the phone link, from the newest lookup that set
 * them, so an older reply that lands later is dropped.
 */

/** The number the last lookup was sent with. */
let asked = 0

/** The newest lookups whose address and phone link Settings shows. */
const shown = { ip: 0, phone: 0 }

/** The parts of lookup `n`'s reply that are newer than what Settings shows. */
function newer(n: number, address: RemoteAddress, phone: boolean): Partial<RemoteServers> {
  const patch: Partial<RemoteServers> = {}
  if (n > shown.ip) {
    shown.ip = n
    patch.ip = address.ip
    if (address.relayHost) patch.relayHost = address.relayHost
  }
  if (phone && n > shown.phone) {
    shown.phone = n
    patch.phoneUrl = address.phoneUrl
    patch.qrSvg = address.qrSvg
    patch.relayUrl = address.relayUrl ?? null
    patch.preacher = address.preacher ?? null
  }
  return patch
}

/**
 * The phone link and QR code for the phone server run `req` started. When
 * they can't be read, phones can't connect, so the switch goes back off,
 * unless a newer lookup has already found them.
 */
function lookUpPhoneAddress(req: number): void {
  const n = ++asked
  invoke<RemoteAddress>("get_remote_address").then(
    (address) => {
      if (latest.http === req) setServers({ ...newer(n, address, true), finding: false })
    },
    (e: unknown) => {
      if (latest.http !== req) return
      if (shown.phone > n) {
        setServers({ finding: false })
        return
      }
      setServers({ error: String(e), finding: false })
      useSettingsStore.getState().setRemoteControl(false)
    },
  )
}

/**
 * Pads need the address too. Without one, Settings says to connect. The
 * reply also carries a phone link, but it may have been read before the
 * phone server started or after it stopped, so only the address is kept.
 */
function lookUpPadAddress(req: number): void {
  const n = ++asked
  invoke<RemoteAddress>("get_remote_address").then(
    (address) => {
      if (latest.osc === req) setServers({ ...newer(n, address, false), oscFinding: false })
    },
    () => {
      if (latest.osc === req) setServers({ oscFinding: false })
    },
  )
}

/**
 * Read the network address again, in case the computer moved networks. It
 * stays out of the start and stop queue, so a switch turned off meanwhile
 * stops its server without waiting for the lookup. The phone link is kept
 * only when the phone server run it was read from is still the one running.
 * Otherwise the address is kept unless the pad switch changed meanwhile.
 */
function refreshAddress(): void {
  const { running, oscPort } = useRemoteStore.getState().servers
  if (!running && oscPort === null) return
  const http = live.http
  const osc = latest.osc
  const n = ++asked
  invoke<RemoteAddress>("get_remote_address").then(
    (address) => {
      if (http !== null && live.http === http) setServers(newer(n, address, true))
      else if (latest.osc === osc) setServers(newer(n, address, false))
    },
    // On failure the old address stays.
    () => {},
  )
}

/**
 * Send a server's failed stop again. Its switch is already off, so this
 * queues the same stop the switch sends.
 */
export function stopRemoteAgain(transport: Transport): Promise<void> {
  return transport === "http" ? applyHttp(false) : applyOsc(false)
}

const viewingRemote = () => {
  const d = useSettingsDialogStore.getState()
  return d.isOpen && d.activeSection === "remote"
}

/** What a phone server run leaves behind goes with it. */
function phoneGone(): void {
  for (const role of REMOTE_ROLES) codeWork[role].generation += 1
  relayAsked = false
  useRemoteStore.setState({
    clients: NO_CLIENTS,
    codes: NO_CODES,
    codeHold: NO_HOLD,
    relay: RELAY_OFF,
  })
}

/*
 * The relay link lets phones off this network reach Hark. It belongs to a
 * phone server run, so it starts only while that run is up and its switch is
 * on. `relayAsked` is what the backend was last told for the current run.
 */
let relayAsked = false
let relayChain: Promise<void> = Promise.resolve()
/** The newest relay run Hark has heard from. Notices from older runs are stale. */
let relayRun = 0

/** One start or stop at a time, so a quick off and on lands in order. */
function syncRelay(): Promise<void> {
  relayChain = relayChain.then(syncRelayNow)
  return relayChain
}

async function syncRelayNow(): Promise<void> {
  const want =
    useSettingsStore.getState().remoteRelay &&
    useRemoteStore.getState().servers.running &&
    live.http !== null
  if (want === relayAsked) return
  relayAsked = want
  if (want) {
    useRemoteStore.setState({ relay: { state: "connecting" } })
    try {
      await invoke("start_relay")
    } catch (e) {
      // Turned off, or the run ended, while the start was out.
      if (!relayAsked) return
      relayAsked = false
      useRemoteStore.setState({ relay: { state: "failed", error: String(e) } })
      useSettingsStore.getState().setRemoteRelay(false)
    }
  } else {
    await invoke("stop_relay").catch(() => {})
    useRemoteStore.setState({ relay: RELAY_OFF })
  }
}

const ROLE_NAME: Record<RemoteRole, string> = { preacher: "Preacher", operator: "Operator" }

/** A code with less than this left is replaced when Settings is looking at it. */
const CODE_MIN_MS = 30_000

/*
 * The backend tells us every code change, in order, through `remote:code` and
 * `remote:code_retired`. Those events are the only thing that sets a code.
 * A request's reply only says whether it worked. Each role has its own code,
 * so each keeps its own bookkeeping.
 */
interface CodeWork {
  busy: boolean
  /** A code event came in while a request was out, so look again when it ends. */
  dirty: boolean
  /**
   * Goes up on every code event and when the server stops. A failed request
   * only marks the code failed if nothing newer came in while it was out.
   */
  generation: number
}

const codeWork: Record<RemoteRole, CodeWork> = {
  preacher: { busy: false, dirty: false, generation: 0 },
  operator: { busy: false, dirty: false, generation: 0 },
}
let codeTimer: ReturnType<typeof setTimeout> | undefined

const setCode = (role: RemoteRole, code: RemoteCode | null) =>
  useRemoteStore.setState((s) => ({ codes: { ...s.codes, [role]: code } }))

const setHold = (role: RemoteRole, hold: CodeHold) =>
  useRemoteStore.setState((s) => ({ codeHold: { ...s.codeHold, [role]: hold } }))

/** Choose which role's code and QR Settings shows. Only that role's code is kept fresh. */
export function chooseRemoteRole(role: RemoteRole): void {
  useRemoteStore.setState({ role })
}

/**
 * While Settings shows Remote control and the phone server runs, keep a code
 * phones can type for the role Settings shows. Codes are never made while
 * Settings is closed. The timer fires when the code runs out, so the card
 * never shows a dead one.
 */
function ensureCode(): void {
  clearTimeout(codeTimer)
  const { servers, role, codes, codeHold } = useRemoteStore.getState()
  if (!viewingRemote() || !servers.running || live.http === null || codeHold[role]) return
  const code = codes[role]
  if (code) {
    const left = code.expiresAt - Date.now()
    if (left >= CODE_MIN_MS) {
      codeTimer = setTimeout(ensureCode, left + 50)
      return
    }
  }
  const work = codeWork[role]
  if (work.busy) return
  work.busy = true
  work.dirty = false
  const mine = work.generation
  invoke<RemoteCode>("new_remote_code", { role })
    .catch(() => {
      if (mine === work.generation) setHold(role, "failed")
    })
    .finally(() => {
      work.busy = false
      // Disconnect all or a retirement while this was out left no code.
      if (work.dirty) ensureCode()
    })
}

/** Make a new code for one role now, for the New code button. The other role's code stays. */
export async function newRemoteCode(role: RemoteRole): Promise<void> {
  const mine = codeWork[role].generation
  try {
    await invoke<RemoteCode>("new_remote_code", { role })
  } catch (e) {
    if (mine === codeWork[role].generation) setHold(role, "failed")
    notify.error("Hark couldn't make a new code", { detail: String(e) })
  }
}

/** Sign every phone out. They pair again with a new code. */
export async function disconnectAllPhones(): Promise<void> {
  try {
    await invoke("remote_disconnect_all")
  } catch (e) {
    notify.error("Hark couldn't disconnect the phones", { detail: String(e) })
    return
  }
  notify.info("Phones disconnected", { detail: "They can connect again with a new code." })
  // The key changed, so the QR and phone link did too.
  refreshAddress()
}

/** Whether a snapshot input changed, so a push is worth working out. */
function differs<T extends object>(now: T, before: T, keys: readonly (keyof T)[]): boolean {
  return keys.some((k) => now[k] !== before[k])
}

const BROADCAST_INPUTS = [
  // Phones send it back with an unblank, so a change must reach them.
  "programRev",
  "program",
  "programMedia",
  "programSlide",
  "programCountdown",
  "programSource",
  "programKind",
  "preBlackProgram",
  "preBlackMedia",
  "preBlackSlide",
  "preBlackCountdown",
  "preBlackSource",
  "preview",
  "previewMedia",
  "previewSlide",
  "themes",
  "scriptureThemeId",
  "songThemeId",
] as const

const SCHEDULE_INPUTS = [
  "items",
  "cuedItem",
  "cuedIndex",
  "liveItem",
  "liveSlideIndex",
  "liveGap",
] as const

const SETTINGS_INPUTS = [
  "confidenceThreshold",
  "preacherCanShowHeard",
  "preacherCanBlank",
  // Passages and hymns split by these, so they can change the next slide.
  "keepWordsLarge",
  "wordSize",
] as const

/** The heard card the island shows is what the snapshot carries, not its timers. */
const heardCardOf = () => {
  const { heard, page } = island.get()
  return heard[page]
}

/**
 * Remote commands from the OSC and HTTP servers, the phone page's state and
 * the events the backend sends about phones. Status is pushed when something
 * it is built from changes, not on a timer. Each server runs while its switch
 * in Settings is on, and every switch starts off each time Hark opens.
 */
export function startRemote(): () => void {
  // Off at launch stops servers left over from before a window reload.
  const settings = useSettingsStore.getState()
  // The relay belongs to a phone server run, so it starts off with it.
  if (!settings.remoteControl && settings.remoteRelay) settings.setRemoteRelay(false)
  void applyHttp(settings.remoteControl, true)
  void applyOsc(settings.oscControl, true)
  let last = ""
  let queued = false
  // One write at a time, so an older status can never land after a newer one.
  // Only the newest status waits while a write is out.
  let waiting: ReturnType<typeof snapshot> | null = null
  let sending = false
  const send = async () => {
    sending = true
    while (waiting) {
      const status = waiting
      waiting = null
      // The HTTP server may not be running.
      await invoke("update_remote_status", { status }).catch(() => {})
    }
    sending = false
  }
  const push = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      // Nothing reads status while the phone server is off, so don't build it.
      if (!useRemoteStore.getState().servers.running) {
        last = ""
        return
      }
      const next = snapshot()
      const key = JSON.stringify(next)
      if (key === last) return
      last = key
      waiting = next
      if (!sending) void send()
    })
  }

  const listeners = Object.entries(commands).map(([name, run]) =>
    on<RemoteEvent>(`remote:${name}`, ({ transport, generation, source, data }) => {
      // Sent by a server that has since been turned off or replaced.
      if (live[transport] !== generation) return
      const from = source ?? (transport === "osc" ? "pad" : "api")
      const payload = parse(data)
      const req = typeof payload.req === "string" ? payload.req : null
      const done = (reason: Refusal) => {
        useRemoteStore.getState().record({
          command: name,
          source: from,
          outcome: reason === null ? "done" : "refused",
          ...(reason !== null && { reason }),
        })
        // The phone that sent it reads what came of it in its next status.
        if (req !== null) {
          recordOutcome(req, reason)
          push()
        }
      }
      const sent = () => live[transport] === generation
      const result = run(payload, from, sent)
      if (result instanceof Promise) {
        void result.then(done, (e: unknown) => {
          console.warn(`[remote] ${name} failed`, e)
          done("Hark couldn't do that")
        })
      } else done(result)
    }),
  )

  push()
  let shownCard = heardCardOf()
  let viewing = viewingRemote()
  // The network can come back while Hark has no address. Read it again when
  // the computer goes online or the operator comes back to Hark, not on a timer.
  window.addEventListener("online", refreshAddress)
  window.addEventListener("focus", refreshAddress)
  return all([
    ...listeners,
    watchSermon(push),
    on<RemoteClients>("remote:clients", (clients) => {
      useRemoteStore.setState({
        clients: { preacher: clients?.preacher ?? 0, operator: clients?.operator ?? 0 },
      })
    }),
    on<{ role?: RemoteRole; code: RemoteCode | null }>("remote:code", ({ role, code }) => {
      if (role !== "preacher" && role !== "operator") return
      const work = codeWork[role]
      work.generation += 1
      if (work.busy) work.dirty = true
      if (code && typeof code.code === "string") {
        useRemoteStore.setState((s) => ({
          codes: { ...s.codes, [role]: code },
          codeHold: { ...s.codeHold, [role]: null },
        }))
      } else setCode(role, null)
    }),
    on<RelayStatus & { url?: string; run?: number }>("remote:relay", ({ state, error, run }) => {
      // A late notice from a run that a newer one replaced says nothing true.
      if (typeof run === "number") {
        if (run < relayRun) return
        relayRun = run
      }
      const before = useRemoteStore.getState().relay.state
      useRemoteStore.setState({ relay: { state, ...(error ? { error } : {}) } })
      // The QR and phone link switch between the relay and this network.
      if (state === "connected" || before === "connected") refreshAddress()
    }),
    on<{ role?: RemoteRole }>("remote:code_retired", ({ role }) => {
      if (role !== "preacher" && role !== "operator") return
      codeWork[role].generation += 1
      useRemoteStore.setState((s) => ({
        codes: { ...s.codes, [role]: null },
        codeHold: { ...s.codeHold, [role]: "guessing" },
      }))
      notify.warn(`Hark stopped the ${ROLE_NAME[role]} phone code`, {
        id: `remote-code-retired-${role}`,
        detail: "Someone typed too many wrong codes. Press New code in Settings when you need one.",
      })
    }),
    on<{ role?: RemoteRole }>("remote:paired", ({ role }) => {
      if (role !== "preacher" && role !== "operator") return
      notify.info(`${role === "operator" ? "An" : "A"} ${ROLE_NAME[role]} phone connected.`, {
        id: "remote-paired",
        ms: 5000,
      })
    }),
    useBroadcastStore.subscribe((b, prev) => {
      if (differs(b, prev, BROADCAST_INPUTS)) push()
    }),
    subscribeProgress(() => {
      if (videoJumped()) push()
    }),
    useScheduleStore.subscribe((s, prev) => {
      if (differs(s, prev, SCHEDULE_INPUTS)) push()
    }),
    usePresentationStore.subscribe((p, prev) => {
      if (p.items !== prev.items) push()
    }),
    useStageStore.subscribe((s, prev) => {
      if (s.message !== prev.message) push()
    }),
    useOutputStore.subscribe((o, prev) => {
      // The main screen's shape splits passages and hymns, so it can change
      // the next slide.
      if (
        o.outputOpen !== prev.outputOpen ||
        stageKey(o.monitor?.size) !== stageKey(prev.monitor?.size)
      )
        push()
    }),
    onChapterLoaded(push),
    // A font that finishes loading can split a hymn or passage again.
    onFontsLoaded(push),
    island.subscribe(() => {
      const card = heardCardOf()
      if (card !== shownCard) {
        shownCard = card
        push()
      }
    }),
    useSettingsStore.subscribe((s, prev) => {
      if (s.remoteControl !== prev.remoteControl) {
        void applyHttp(s.remoteControl)
        if (!s.remoteControl && s.remoteRelay) s.setRemoteRelay(false)
      }
      if (s.oscControl !== prev.oscControl) void applyOsc(s.oscControl)
      if (s.remoteRelay !== prev.remoteRelay) void syncRelay()
      if (differs(s, prev, SETTINGS_INPUTS)) push()
    }),
    useSettingsDialogStore.subscribe(() => {
      const now = viewingRemote()
      if (now && !viewing) {
        // Each visit starts on Preacher, the role most phones need.
        chooseRemoteRole("preacher")
        refreshAddress()
      }
      viewing = now
      ensureCode()
    }),
    useRemoteStore.subscribe((s, prev) => {
      if (
        s.codes !== prev.codes ||
        s.role !== prev.role ||
        s.servers.running !== prev.servers.running
      ) {
        ensureCode()
      }
      if (s.servers.running && !prev.servers.running) push()
    }),
    () => {
      window.removeEventListener("online", refreshAddress)
      window.removeEventListener("focus", refreshAddress)
      clearTimeout(codeTimer)
    },
    // Queued behind any start still in flight, so that start cannot leave a server on.
    () => {
      void applyHttp(false)
      void applyOsc(false)
    },
  ])
}
