import { chapterOf } from "@/search/data"
import { sendSong, sendVerses } from "@/search/actions"
import {
  clearTrouble,
  currentProgramRevision,
  isCleared,
  isLogoUp,
  useBroadcastStore,
} from "@/stores/broadcast-store"
import { useRemoteStore, type RemoteSource } from "@/stores/remote-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { island } from "../island"
import { showLogoFromAfar } from "../logo"
import {
  currentHeardId,
  isBlanked,
  previewHolds,
  previewRevision,
  recordOutcome,
} from "../remote-snapshot"
import { resumeWindowNow, sermon } from "../sermon"
import { on } from "../tauri"
import { live, type Transport } from "./runs"

const broadcast = () => useBroadcastStore.getState()

/** Why a command was refused, in words the operator can read, or null when it ran. */
type Refusal = string | null

const BLANKED = "Screen is blanked"
const CLEARED = "The words are cleared. Bring them back first."
const LOGO_UP = "Your logo is up. Take it down first."
const SCREEN_MOVED = "The screen changed. Look at it, then try again."

/** Run `act` unless Blank is on. */
function unlessBlanked(act: () => void): Refusal {
  if (isBlanked(broadcast())) return BLANKED
  act()
  return null
}

/** Next and Previous only move what the room can see. */
function step(delta: 1 | -1): Refusal {
  if (isCleared(broadcast())) return CLEARED
  if (isLogoUp(broadcast())) return LOGO_UP
  return unlessBlanked(() => scheduleActions.liveAdvance(delta))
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

/**
 * A phone's press on Blank, Clear or Logo while one of them is up can bring
 * something back, so it carries the screen it saw. One that arrives late then
 * can't bring back something the booth put up and hid meanwhile.
 */
function sawAnother(source: RemoteSource, rev: unknown): boolean {
  const phone = source === "operator" || source === "preacher"
  return phone && broadcast().cover !== "none" && rev !== currentProgramRevision()
}

const commands: Record<
  string,
  (p: Record<string, unknown>, source: RemoteSource, sent: Sent) => Refusal | Promise<Refusal>
> = {
  next: () => step(1),
  prev: () => step(-1),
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
  // True blanks, false brings the screen back, anything else toggles.
  blank: (p, source) => {
    const want = typeof p.value === "boolean" ? p.value : null
    const blanked = isBlanked(broadcast())
    if (want !== null && want === blanked) return null
    if (blanked && sawAnother(source, p.screen_rev)) return SCREEN_MOVED
    // Words cleared before Blank come back cleared, so a preacher who may
    // blank can't bring back words the booth took off.
    if (blanked && broadcast().preBlackCleared) {
      broadcast().toggleClear()
      return isCleared(broadcast()) ? null : SCREEN_MOVED
    }
    broadcast().toggleBlack()
    return null
  },
  clear: (p, source) => {
    const cleared = isCleared(broadcast())
    if (p.value === cleared) return null
    if (sawAnother(source, p.screen_rev)) return SCREEN_MOVED
    const trouble = cleared ? null : clearTrouble(broadcast())
    if (trouble === "nothing") return "There is nothing to clear"
    if (trouble) return "There are no words to clear. Blank or Logo hides it."
    broadcast().toggleClear()
    return null
  },
  logo: (p, source) => {
    const up = isLogoUp(broadcast())
    if (p.value === up) return null
    if (sawAnother(source, p.screen_rev)) return SCREEN_MOVED
    if (!up) return showLogoFromAfar()
    broadcast().hideLogo()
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

/** A remote command as the backend emits it, tagged with the server run it came through. */
interface RemoteEvent {
  transport: Transport
  generation: number
  source?: RemoteSource
  data: unknown
}

/**
 * Run what phones and control pads send. `push` sends the phones Hark's
 * status, with what came of each command in it.
 */
export function listenForCommands(push: () => void) {
  return Object.entries(commands).map(([name, run]) =>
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
      const failed = (e: unknown) => {
        console.warn(`[remote] ${name} failed`, e)
        done("Hark couldn't do that")
      }
      let result: ReturnType<typeof run>
      try {
        result = run(payload, from, sent)
      } catch (e) {
        return failed(e)
      }
      if (result instanceof Promise) void result.then(done, failed)
      else done(result)
    }),
  )
}
