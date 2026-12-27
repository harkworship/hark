/** Checks saved items, and brings old ones to the current shape. */
import type { ScheduleItem } from "@/types"
import { isObject, isFilled, arrayOf, isSlide, isMaster } from "@/lib/saved-shape"

/**
 * Coerce persisted schedule items to the current shape. Scripture items saved
 * before the passage model have a single `verse: Verse`, but the app needs
 * `verses: Verse[]`. Without this, `item.verses` is undefined, the first render
 * throws and the app white-screens. Migrating on hydrate also re-persists the
 * fixed shape, so the data heals itself. `isScheduleItem` decides which are sound.
 */
export function migrateScheduleItems(items: readonly unknown[]): unknown[] {
  return items.map((raw) => {
    if (!isObject(raw)) return raw
    if (raw.kind === "scripture" && !Array.isArray(raw.verses)) {
      const { verse, ...item } = raw
      return { ...item, verses: verse ? [verse] : [] }
    }
    // Back-fill hymnalSlug on legacy song items created before multi-hymnal
    // support. All built-in songs shipped before that feature were SDA Hymnal.
    if (raw.kind === "song" && typeof raw.hymnalSlug !== "string") {
      return { ...raw, hymnalSlug: "sda" }
    }
    return raw
  })
}

const someOf = (x: unknown, check: (y: unknown) => boolean) =>
  Array.isArray(x) && x.length > 0 && x.every(check)

const isVerse = (v: unknown) =>
  isObject(v) &&
  typeof v.book_number === "number" &&
  typeof v.book_name === "string" &&
  typeof v.chapter === "number" &&
  typeof v.verse === "number" &&
  typeof v.text === "string"
const isSection = (s: unknown) =>
  isObject(s) && typeof s.label === "string" && typeof s.text === "string"
const isMedia = (m: unknown) =>
  isObject(m) &&
  typeof m.id === "string" &&
  (m.kind === "sound" || ((m.kind === "image" || m.kind === "video") && isFilled(m.src))) &&
  typeof m.name === "string"

/**
 * Check a migrated item has the fields the schedule panel and the slide
 * builder read. Anything else would crash the panel on its first render, or
 * sit there as a blank row that shows the room an empty background. A deck may
 * have no slides, since one with every slide hidden is saved that way, and no
 * title, since its name can be cleared.
 */
export function isScheduleItem(x: unknown): x is ScheduleItem {
  if (!isObject(x) || typeof x.id !== "string") return false
  switch (x.kind) {
    case "scripture":
      return isFilled(x.reference) && someOf(x.verses, isVerse)
    case "song":
      return (
        isFilled(x.title) &&
        someOf(x.sections, isSection) &&
        (x.pairedSections == null || arrayOf(x.pairedSections, (s) => s === null || isSection(s)))
      )
    case "media":
      return isMedia(x.media)
    case "presentation":
      return typeof x.title === "string" && arrayOf(x.slides, isSlide) && isMaster(x.master)
    default:
      return false
  }
}
