/**
 * Alerts: a line of words over whatever the room is seeing. The main window
 * works out how an alert runs and sends that to the room's screen, so the
 * operator's picture and the room always agree.
 */
import { isObject } from "@/lib/saved-shape"
import { number, oneOf, text } from "@/lib/saved-value"

/** `fit` moves only words too long for the screen. */
export type AlertMotion = "still" | "fit" | "always"
export type AlertPlace = "top" | "bottom"
export type AlertShape = "full" | "box"
export type AlertEnter = "fade" | "cut"

export interface AlertLook {
  font: string
  /** On a screen 1080 high. Other screens scale it. */
  size: number
  colour: string
  band: string
  /** How solid the band is, in percent. */
  strength: number
  shape: AlertShape
  motion: AlertMotion
  /** Seconds a moving word takes to cross the screen. */
  speed: number
  /** Times moving words go across. 0 is until the operator removes them. */
  times: number
  place: AlertPlace
  /** Seconds still words stay up. 0 is until the operator removes them. */
  leaves: number
  enter: AlertEnter
}

/** An alert as both windows hold it. Times are clock times, so a window that opens late joins in step. */
export interface AlertUp {
  id: string
  words: string
  /** The look with `size` already brought down for words too long to stay still. */
  look: AlertLook
  /** One trip across the screen, in milliseconds. Null when the words stay still. */
  passMs: number | null
  start: number
  /** Null stays until removed. */
  end: number | null
  /** The screen is blank or off. The time still runs. */
  hidden: boolean
}

export const MAX_WORDS = 120
export const MAX_SAVED_WORDS = 20
export const LEAVES = [15, 30, 60, 0]
export const TIMES = [1, 2, 3, 5, 0]
export const SPEED = { min: 5, max: 20 }
export const SIZE = { min: 40, max: 120 }
export const STRENGTH = { min: 30, max: 100 }
export const FADE_MS = 300

/** The screen height every size is written for. */
export const DESIGN_HEIGHT = 1080
export const ALERT_WEIGHT = 600
/** Clear space either side of still words, as a share of the screen's width. */
export const SIDE_SPACE = 0.04

export const HARK_LOOK: AlertLook = {
  font: "Barlow Condensed",
  size: 72,
  colour: "#ffffff",
  band: "#1b458f",
  strength: 100,
  shape: "full",
  motion: "fit",
  speed: 9,
  times: 3,
  place: "top",
  leaves: 30,
  enter: "fade",
}

export const READY_LOOKS: { name: string; colour: string; band: string }[] = [
  { name: "Blue", colour: "#ffffff", band: "#1b458f" },
  { name: "Night", colour: "#ffffff", band: "#000000" },
  { name: "Day", colour: "#000000", band: "#ffffff" },
  { name: "Sun", colour: "#000000", band: "#ffd23f" },
  { name: "Forest", colour: "#ffffff", band: "#1e5b3a" },
]

export const FIRST_WORDS = [
  "Parent of [number], please come to the nursery",
  "Car [number plate] is blocking the gate",
  "Lunch is ready in the hall",
]

/** The words on one line, without the spaces nobody sees. */
export const tidyWords = (words: string) => words.replace(/\s+/g, " ").trim().slice(0, MAX_WORDS)

/** The first blank still to fill, such as `[number]`. */
export function blankIn(words: string): { name: string; from: number; to: number } | null {
  const found = /\[([^[\]\n]+)\]/.exec(words)
  return found ? { name: found[1]!, from: found.index, to: found.index + found[0].length } : null
}

/** The words as a picture shows them, with a line where a blank is. */
export const wordsWithGaps = (words: string) => words.replace(/\[[^[\]\n]+\]/g, "____")

export const fontOf = (look: Pick<AlertLook, "font">, size: number) =>
  `${ALERT_WEIGHT} ${size}px "${look.font.replace(/["\\]/g, "")}"`

/**
 * How words run in this look on a screen `aspect` wide for its height.
 * `widthOf` measures them at a size on a screen 1080 high.
 */
export function planAlert(
  look: AlertLook,
  aspect: number,
  widthOf: (size: number) => number,
  still = false,
): { size: number; passMs: number | null } {
  const screen = DESIGN_HEIGHT * aspect
  const width = widthOf(look.size)
  const room = screen * (1 - 2 * SIDE_SPACE)
  const moves = !still && (look.motion === "always" || (look.motion === "fit" && width > room))
  if (moves) {
    return { size: look.size, passMs: Math.round(look.speed * 1000 * (1 + width / screen)) }
  }
  // Two lines at most. The words break at a space, so neither line fills up.
  const twoLines = room * 2 * 0.85
  const size = width > twoLines ? Math.floor(look.size * (twoLines / width)) : look.size
  return { size, passMs: null }
}

export function startAlert(
  id: string,
  words: string,
  look: AlertLook,
  plan: { size: number; passMs: number | null },
  start: number,
): AlertUp {
  const lasts = plan.passMs === null ? look.leaves * 1000 : look.times * plan.passMs
  return {
    id,
    words,
    look: { ...look, size: plan.size },
    passMs: plan.passMs,
    start,
    end: lasts > 0 ? start + lasts : null,
    hidden: false,
  }
}

export const isOver = (alert: Pick<AlertUp, "end">, now: number) =>
  alert.end !== null && now >= alert.end

/** How far moving words are across, from 0 off the right side to 1 off the left. */
export function acrossAt(alert: Pick<AlertUp, "passMs" | "start">, now: number): number {
  if (!alert.passMs) return 0
  return (Math.max(0, now - alert.start) % alert.passMs) / alert.passMs
}

/** "24 s", "2 min 5 s", or how long it has been up when nothing ends it. */
export function timeLeft(alert: Pick<AlertUp, "start" | "end">, now: number): string {
  if (alert.end !== null) return spell(Math.max(0, Math.ceil((alert.end - now) / 1000)))
  const up = Math.max(0, Math.floor((now - alert.start) / 1000))
  return up < 60 ? `Up ${up} s` : `Up ${Math.floor(up / 60)} min`
}

export function spell(seconds: number): string {
  if (seconds < 60) return `${seconds} s`
  const rest = seconds % 60
  return rest ? `${Math.floor(seconds / 60)} min ${rest} s` : `${seconds / 60} min`
}

export const leavesLabel = (seconds: number) => (seconds ? spell(seconds) : "Till I remove it")

const MOTION_WORDS: Record<AlertMotion, string> = {
  still: "Still",
  fit: "Scrolls if long",
  always: "Scrolls",
}

/** The look in a few words, such as "Scrolls if long · Top". */
export const describeLook = (look: AlertLook) =>
  `${MOTION_WORDS[look.motion]} · ${look.place === "top" ? "Top" : "Bottom"}`

export const lookName = (look: AlertLook) =>
  READY_LOOKS.find((r) => r.colour === look.colour && r.band === look.band)?.name ?? "Your own"

const hex = (v: unknown) =>
  typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : undefined

const within = (v: unknown, { min, max }: { min: number; max: number }) => {
  const n = number(v)
  return n === undefined ? undefined : Math.min(max, Math.max(min, n))
}

const choice = (v: unknown, choices: number[]) => choices.find((c) => c === v)

/** A saved look. Anything in it that can't be right goes back to Hark's own. */
export function readLook(saved: unknown): AlertLook {
  const s = isObject(saved) ? saved : {}
  const d = HARK_LOOK
  return {
    font: text(s.font)?.trim() || d.font,
    size: within(s.size, SIZE) ?? d.size,
    colour: hex(s.colour) ?? d.colour,
    band: hex(s.band) ?? d.band,
    strength: within(s.strength, STRENGTH) ?? d.strength,
    shape: oneOf("full", "box")(s.shape) ?? d.shape,
    motion: oneOf("still", "fit", "always")(s.motion) ?? d.motion,
    speed: within(s.speed, SPEED) ?? d.speed,
    times: choice(s.times, TIMES) ?? d.times,
    place: oneOf("top", "bottom")(s.place) ?? d.place,
    leaves: choice(s.leaves, LEAVES) ?? d.leaves,
    enter: oneOf("fade", "cut")(s.enter) ?? d.enter,
  }
}

/** Saved words. A list that can't be read is the first three. */
export function readWords(saved: unknown): string[] {
  if (!Array.isArray(saved)) return FIRST_WORDS
  const words = saved.flatMap((w) => (typeof w === "string" ? [tidyWords(w)] : []))
  return [...new Set(words.filter(Boolean))].slice(0, MAX_SAVED_WORDS)
}

/** An alert the backend still holds, or null when it isn't one. */
export function readAlert(sent: unknown): AlertUp | null {
  if (!isObject(sent)) return null
  const id = text(sent.id)
  const words = tidyWords(text(sent.words) ?? "")
  const start = number(sent.start)
  if (!id || !words || start === undefined) return null
  const look = readLook(sent.look)
  const size = isObject(sent.look) ? number(sent.look.size) : undefined
  const passMs = number(sent.passMs)
  return {
    id,
    words,
    look: { ...look, size: size && size > 0 ? Math.min(size, SIZE.max) : look.size },
    passMs: passMs && passMs > 0 ? passMs : null,
    start,
    end: number(sent.end) ?? null,
    hidden: sent.hidden === true,
  }
}
