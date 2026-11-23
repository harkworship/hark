import type { ActionId } from "@/lib/hotkeys"

/**
 * The Keys step in setup: a pretend schedule, a Preview and a practice screen,
 * so the operator can press the real keys and watch what each one does.
 * Nothing here reaches a real output. The finder keys only say what they open,
 * since the finder can't open over setup.
 */

export interface PracticeItem {
  title: string
  parts: string[]
}

export const SCHEDULE: PracticeItem[] = [
  { title: "Psalm 23", parts: ["Psalm 23:1", "Psalm 23:2", "Psalm 23:3"] },
  { title: "John 3:16–17", parts: ["John 3:16", "John 3:17"] },
  {
    title: "Amazing Grace",
    parts: ["Amazing Grace, verse 1", "Amazing Grace, verse 2", "Amazing Grace, verse 3"],
  },
]

/** What the pretend sermon was heard saying, for Shift Enter. */
export const HEARD: PracticeItem = { title: "Romans 8:28", parts: ["Romans 8:28"] }

/** The tiles on the Keys step. Each counts as tried once any of its keys is pressed. */
export type Tile =
  | "take"
  | "blank"
  | "heard"
  | "preview"
  | "screen"
  | "schedule"
  | "findSong"
  | "openBible"
  | "openLibrary"

export const TILES: Tile[] = [
  "take",
  "blank",
  "heard",
  "preview",
  "screen",
  "schedule",
  "findSong",
  "openBible",
  "openLibrary",
]

interface Showing {
  item: PracticeItem
  part: number
}

export interface Practice {
  /** In Preview, from the pretend schedule. */
  preview: { at: number; part: number }
  /** On the practice screen, or null when nothing has been shown. */
  screen: Showing | null
  blank: boolean
  tried: ReadonlySet<Tile>
  /** What the last key did, read out to a screen reader. */
  said: string
}

export const START: Practice = {
  preview: { at: 0, part: 0 },
  screen: { item: SCHEDULE[1], part: 0 },
  blank: false,
  tried: new Set(),
  said: "",
}

/** A key the Keys step answers: Take, or an action that can be rebound. */
export type PracticeKey = "take" | ActionId

const TILE_OF: Partial<Record<PracticeKey, Tile>> = {
  take: "take",
  blank: "blank",
  showHeard: "heard",
  showTopHeard: "heard",
  prevSlide: "preview",
  nextSlide: "preview",
  livePrev: "screen",
  liveNext: "screen",
  firstSlide: "screen",
  lastSlide: "screen",
  prevItem: "schedule",
  nextItem: "schedule",
  findSong: "findSong",
  openBible: "openBible",
  openLibrary: "openLibrary",
}

/** The part in Preview, by name. */
export function previewPart(p: Practice): string {
  return SCHEDULE[p.preview.at].parts[p.preview.part]
}

/** The part on the practice screen, by name, or null when there is none. */
export function screenPart(p: Practice): string | null {
  return p.screen ? p.screen.item.parts[p.screen.part] : null
}

function clamp(n: number, hi: number): number {
  return Math.max(0, Math.min(n, hi))
}

/** What a key does on the Keys step. Keys it doesn't use change nothing. */
export function press(p: Practice, key: PracticeKey): Practice {
  const tile = TILE_OF[key]
  if (!tile) {
    if (key === "help") return { ...p, said: "In Hark, ? shows every key." }
    return p
  }
  const tried = p.tried.has(tile) ? p.tried : new Set(p.tried).add(tile)
  const next = { ...p, tried }
  const item = SCHEDULE[p.preview.at]
  switch (key) {
    case "take": {
      // Like the real desk, Preview moves on to the next item once its part
      // is shown. After the last item it stays.
      const name = previewPart(p)
      const at = p.preview.at + 1
      const shown = { ...next, screen: { item, part: p.preview.part }, blank: false }
      if (at >= SCHEDULE.length) return { ...shown, said: `${name} is on the practice screen.` }
      return {
        ...shown,
        preview: { at, part: 0 },
        said: `${name} is on the practice screen. ${SCHEDULE[at].title} is cued in Preview.`,
      }
    }
    case "blank":
      if (!p.screen) return { ...next, said: "Nothing to blank yet." }
      return p.blank
        ? { ...next, blank: false, said: `${screenPart(p)} is back.` }
        : { ...next, blank: true, said: "Blanked. Press it again to bring it back." }
    case "showHeard":
    case "showTopHeard":
      return {
        ...next,
        screen: { item: HEARD, part: 0 },
        blank: false,
        said: `${HEARD.title}, which Hark heard, is on the practice screen.`,
      }
    case "prevSlide":
    case "nextSlide": {
      const part = clamp(p.preview.part + (key === "nextSlide" ? 1 : -1), item.parts.length - 1)
      return {
        ...next,
        preview: { at: p.preview.at, part },
        said: `${item.parts[part]} in Preview.`,
      }
    }
    case "livePrev":
    case "liveNext":
    case "firstSlide":
    case "lastSlide": {
      if (!p.screen) return { ...next, said: "Nothing on the practice screen yet." }
      // Like the real screen: a blanked screen doesn't move under the operator.
      if (p.blank) return { ...next, said: "The screen is blanked. Press Blank to bring it back." }
      const last = p.screen.item.parts.length - 1
      const part =
        key === "firstSlide"
          ? 0
          : key === "lastSlide"
            ? last
            : clamp(p.screen.part + (key === "liveNext" ? 1 : -1), last)
      const screen = { item: p.screen.item, part }
      return { ...next, screen, said: `${screen.item.parts[part]} on the practice screen.` }
    }
    case "prevItem":
    case "nextItem": {
      const at = clamp(p.preview.at + (key === "nextItem" ? 1 : -1), SCHEDULE.length - 1)
      return {
        ...next,
        preview: { at, part: 0 },
        said: `${SCHEDULE[at].title} is cued in Preview.`,
      }
    }
    case "findSong":
      return { ...next, said: "In Hark, this opens the finder for hymns and songs." }
    case "openBible":
      return { ...next, said: "In Hark, this opens the Bible." }
    case "openLibrary":
      return { ...next, said: "In Hark, this opens the library of songs, media and slides." }
  }
  return next
}
