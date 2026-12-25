/** Items for content cued from outside the schedule, and the row an item came from. */
import type {
  Verse,
  ScheduleSource,
  ScriptureScheduleItem,
  Song,
  SongScheduleItem,
  ScheduleSlide,
  MediaItem,
  MediaScheduleItem,
  Presentation,
  PresentationScheduleItem,
  ScheduleItem,
} from "@/types"
import { pairSections } from "@/lib/hymn-pairing"
import type { BroadcastTheme } from "@/types/broadcast"
import { currentFit, slidesForItem, type SlideFit } from "@/lib/schedule-slides"
import { visibleSlides } from "@/lib/presentation-migrate"
import type { SongDisplayOpts, CueSongOpts } from "./state"
import { songTheme } from "./slides"

export function verseItem(
  verse: Verse,
  reference: string,
  source: ScheduleSource = "manual",
): ScriptureScheduleItem {
  return {
    kind: "scripture",
    id: `v-${verse.book_number}-${verse.chapter}-${verse.verse}`,
    verses: [verse],
    reference,
    source,
    confidence: 1,
    addedAt: 0,
  }
}

export function passageItem(
  verses: Verse[],
  reference: string,
  source: ScheduleSource = "manual",
): ScriptureScheduleItem {
  const first = verses[0]
  return {
    kind: "scripture",
    id: `vp-${first?.book_number}-${first?.chapter}-${first?.verse}-${verses.length}`,
    verses,
    reference,
    source,
    confidence: 1,
    addedAt: 0,
  }
}

/**
 * The bilingual fields to spread onto a song schedule item, computed once from
 * the caller's display opts. For "primary", or when there is no sibling, the
 * spread is empty and the item has no `displayMode`, `pairedSections` or
 * `pairedLabel` keys. For "secondary" and "both" we snapshot the ordinal
 * pairing now. The live output never re-fetches the sibling, so deleting it
 * later is safe.
 */
export function bilingualSnapshot(
  song: Song,
  opts?: SongDisplayOpts,
): Pick<SongScheduleItem, "displayMode" | "pairedSections" | "pairedLabel"> {
  const mode = opts?.displayMode ?? "primary"
  const sibling = opts?.sibling ?? null
  if (mode === "primary" || !sibling) return {}
  return {
    displayMode: mode,
    pairedSections: pairSections(song.sections, sibling.sections).map((p) => p.paired),
    pairedLabel: sibling.collection,
  }
}

/**
 * The last item built for each open song. The Songs panel lists its slides
 * and a click then cues one; both get this item, so the song is split once.
 */
const songItems = new WeakMap<Song, { key: string; sibling: Song | null; item: SongScheduleItem }>()

export function songItem(song: Song, opts?: CueSongOpts): SongScheduleItem {
  const sibling = opts?.sibling ?? null
  const key = `${opts?.displayMode ?? "primary"}|${opts?.only?.join(".") ?? ""}|${opts?.source ?? "manual"}`
  const hit = songItems.get(song)
  if (hit?.key === key && hit.sibling === sibling) return hit.item
  const item = buildSongItem(song, opts)
  songItems.set(song, { key, sibling, item })
  return item
}

function buildSongItem(song: Song, opts?: CueSongOpts): SongScheduleItem {
  const snapshot = bilingualSnapshot(song, opts)
  // Pair on the whole song first, so a chosen few stanzas keep their own translation.
  const only = opts?.only
  const keep = <T>(list: T[]) => (only ? list.filter((_, i) => only.includes(i)) : list)
  return {
    kind: "song",
    id: only
      ? `s-${song.hymnalSlug}-${song.id}-${only.join(".")}`
      : `s-${song.hymnalSlug}-${song.id}`,
    songId: song.id,
    hymnalSlug: song.hymnalSlug,
    number: song.number,
    title: song.title,
    sections: keep(song.sections),
    ...snapshot,
    ...(snapshot.pairedSections && { pairedSections: keep(snapshot.pairedSections) }),
    source: opts?.source ?? "manual",
    confidence: 1,
    addedAt: 0,
  }
}

/**
 * The slides an open song cues, in the order Next steps through them. The
 * Songs panel lists these, so a click cues the slide it shows. Without a
 * theme, the active song theme decides the title slide and line splits.
 */
export function songSlides(
  song: Song,
  opts?: SongDisplayOpts,
  theme: BroadcastTheme | null | undefined = songTheme(),
  fit: SlideFit = currentFit(),
): ScheduleSlide[] {
  return slidesForItem(songItem(song, opts), undefined, theme, fit)
}

export function mediaItem(media: MediaItem): MediaScheduleItem {
  return {
    kind: "media",
    id: `m-${media.id}`,
    media,
    source: "manual",
    confidence: 1,
    addedAt: 0,
  }
}

export function presentationItem(p: Presentation): PresentationScheduleItem {
  return {
    kind: "presentation",
    id: `p-${p.id}`,
    presentationId: p.id,
    title: p.title,
    slides: visibleSlides(p.slides),
    master: p.master,
    size: p.size,
    source: "manual",
    confidence: 1,
    addedAt: 0,
  }
}

/**
 * Where an item sits in the schedule: its own row, or the row a stepped verse
 * came from. -1 when it is in neither.
 */
export function rowOf(items: readonly ScheduleItem[], item: ScheduleItem | null): number {
  if (!item) return -1
  const own = items.findIndex((i) => i.id === item.id)
  if (own >= 0 || item.kind !== "scripture" || !item.steppedFrom) return own
  return items.findIndex((i) => i.id === item.steppedFrom)
}

/** Whether `item` is the row `id`, or a verse stepped from it. */
export function cameFrom(item: ScheduleItem | null, id: string): boolean {
  return !!item && (item.id === id || (item.kind === "scripture" && item.steppedFrom === id))
}
