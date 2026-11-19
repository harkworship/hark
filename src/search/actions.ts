import { invoke } from "@tauri-apps/api/core"
import { island } from "@/engine/island"
import { openSong } from "@/hooks/use-songs"
import { formatPassageReference } from "@/lib/reference-parser"
import { useBibleStore } from "@/stores/bible-store"
import { scheduleActions, songSlides, useScheduleStore } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import { slideOfSection } from "@/lib/song-slides"
import type { HymnalInfo, MediaItem, Presentation, ScheduleItem, SongSummary, Verse } from "@/types"

/**
 * What the finder and the Bible picker do with a pick. Send puts it in
 * Preview, where Take puts it on air. Add puts it at the end of the schedule
 * and says so on the island.
 */

function added(title: string, before: number) {
  const grew = useScheduleStore.getState().items.length > before
  island.notify({
    id: "search-added",
    tone: grew ? "success" : "info",
    title: grew ? "Added to the schedule" : "Already in the schedule",
    detail: title,
  })
}

const count = () => useScheduleStore.getState().items.length

/** One verse goes as a verse, several as one passage that reflows over slides. */
export function sendVerses(verses: Verse[]) {
  if (verses.length === 0) return
  if (verses.length === 1) {
    const v = verses[0]!
    useBibleStore.getState().selectVerse(v)
    scheduleActions.cueVerse(v, `${v.book_name} ${v.chapter}:${v.verse}`)
    return
  }
  useBibleStore.getState().selectVerse(verses[0]!)
  scheduleActions.cuePassage(verses, formatPassageReference(verses))
}

export function addVerses(verses: Verse[]) {
  if (verses.length === 0) return
  const before = count()
  const reference = formatPassageReference(verses)
  useScheduleStore.getState().addScripture(verses, reference, { source: "manual", confidence: 1 })
  added(reference, before)
}

/** The family sibling needs the hymnal list, which the Songs tab may not have loaded yet. */
async function openForSending(hit: SongSummary) {
  if (useSongStore.getState().hymnals.length === 0) {
    const hymnals = await invoke<HymnalInfo[]>("list_hymnals").catch(() => [])
    if (useSongStore.getState().hymnals.length === 0) useSongStore.getState().setHymnals(hymnals)
  }
  return openSong(hit.hymnalSlug, hit.id, { waitForSibling: true })
}

/**
 * Open the song and cue it. `only` sends just those stanzas, by index, as one
 * item. The family sibling is waited for, so a two-language hymn goes out
 * paired.
 */
export async function sendSong(hit: SongSummary, only?: number[]): Promise<void> {
  const song = await openForSending(hit)
  if (!song || song.sections.length === 0) {
    island.notify({ tone: "error", title: "Couldn't open that song", detail: hit.title })
    return
  }
  const { displayMode, familySibling } = useSongStore.getState()
  const picked = only?.length ? [...only].sort((a, b) => a - b) : undefined
  scheduleActions.cueSong(song, 0, {
    displayMode,
    sibling: familySibling,
    only: picked && picked.length < song.sections.length ? picked : undefined,
  })
  // The Songs panel marks the slide that was cued: the title slide when the
  // theme has one, or else the first slide of the first picked stanza.
  const all = songSlides(song, { displayMode, sibling: familySibling })
  const first = all[0]?.section === -1 ? 0 : slideOfSection(all, picked?.[0] ?? 0)
  useSongStore.getState().setActiveSectionIndex(first)
}

export async function addSong(hit: SongSummary, again = false): Promise<void> {
  const song = await openForSending(hit)
  if (!song) {
    island.notify({ tone: "error", title: "Couldn't open that song", detail: hit.title })
    return
  }
  const { displayMode, familySibling } = useSongStore.getState()
  const before = count()
  useScheduleStore.getState().addSong(song, { displayMode, sibling: familySibling, again })
  added(song.title, before)
}

export function sendMedia(item: MediaItem) {
  scheduleActions.cueMedia(item)
}

export function addMedia(item: MediaItem) {
  const before = count()
  useScheduleStore.getState().addMedia(item)
  added(item.name, before)
}

export function sendDeck(deck: Presentation) {
  scheduleActions.cuePresentation(deck, 0)
}

export function addDeck(deck: Presentation) {
  const before = count()
  useScheduleStore.getState().addPresentation(deck)
  added(deck.title, before)
}

/** Whether a song is already in the schedule. */
export function songIn(items: ScheduleItem[], hit: SongSummary): boolean {
  return items.some(
    (i) => i.kind === "song" && i.songId === hit.id && (i.hymnalSlug ?? "sda") === hit.hymnalSlug,
  )
}
