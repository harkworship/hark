/** Checks saved items, and brings old ones to the current shape. */
import type { ScheduleItem } from "@/types"
import { isObject, arrayOf, isSlide, isMaster } from "@/lib/saved-shape"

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

const isVerse = (v: unknown) =>
  isObject(v) &&
  typeof v.book_number === "number" &&
  typeof v.chapter === "number" &&
  typeof v.verse === "number" &&
  typeof v.text === "string"
const isSection = (s: unknown) => isObject(s) && typeof s.text === "string"
const isMedia = (m: unknown) =>
  isObject(m) &&
  typeof m.id === "string" &&
  (m.kind === "image" || m.kind === "video") &&
  typeof m.src === "string" &&
  typeof m.name === "string"

/**
 * Check a migrated item has the fields the schedule panel and the slide
 * builder read. Anything else would crash the panel on its first render.
 */
export function isScheduleItem(x: unknown): x is ScheduleItem {
  if (!isObject(x) || typeof x.id !== "string") return false
  switch (x.kind) {
    case "scripture":
      return arrayOf(x.verses, isVerse)
    case "song":
      return typeof x.title === "string" && arrayOf(x.sections, isSection)
    case "media":
      return isMedia(x.media)
    case "presentation":
      return typeof x.title === "string" && arrayOf(x.slides, isSlide) && isMaster(x.master)
    default:
      return false
  }
}
