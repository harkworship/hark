import { invoke } from "@tauri-apps/api/core"
import { island } from "@/engine/island"
import { readSibling, sayOneLanguage } from "@/search/songs"
import { formatPassageReference } from "@/lib/reference-parser"
import { useBibleStore } from "@/stores/bible-store"
import { scheduleActions, songSlides, useScheduleStore } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import { slideOfSection } from "@/lib/song-slides"
import type {
  HymnalInfo,
  MediaItem,
  Presentation,
  ScheduleItem,
  Song,
  SongSummary,
  Verse,
} from "@/types"

/**
 * What the finder and the Bible picker do with a pick. Send puts it in
 * Preview, where Take puts it on air. Add puts it at the end of the schedule
 * and says so on the island.
 */

/** Say that something was added, or that the schedule, `before` rows long, had it already. */
export function sayAdded(title: string, before: number) {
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
  sayAdded(reference, before)
}

/**
 * Load a song and its family sibling, so a two-language hymn goes out
 * paired. The Songs selection is left alone: the action may go stale while
 * this loads, and a stale one must not change what the Songs tab shows. The
 * sibling needs the hymnal list, which the Songs tab may not have loaded yet.
 * `oneLanguage` is true when the hymn was wanted in another language and there
 * may be a sibling, but it couldn't be read.
 */
async function loadForSending(
  hit: SongSummary,
): Promise<{ song: Song | null; sibling: Song | null; oneLanguage: boolean }> {
  if (useSongStore.getState().hymnals.length === 0) {
    const hymnals = await invoke<HymnalInfo[]>("list_hymnals").catch((e) => {
      console.error("[search] the hymnals were not read", e)
      return []
    })
    if (useSongStore.getState().hymnals.length === 0) useSongStore.getState().setHymnals(hymnals)
  }
  const song = await invoke<Song | null>("get_song", { hymnal: hit.hymnalSlug, id: hit.id }).catch(
    () => null,
  )
  const sibling = song && (await readSibling(hit.hymnalSlug, song))
  const { hymnals, displayMode } = useSongStore.getState()
  const unread = sibling === undefined || (hymnals.length === 0 && song?.number != null)
  return { song, sibling: sibling ?? null, oneLanguage: unread && displayMode !== "primary" }
}

function sameStanzas(a: Song, b: Song): boolean {
  return (
    a.sections.length === b.sections.length &&
    a.sections.every((x, i) => x.text === b.sections[i]!.text)
  )
}

/** The action is current, so the Songs tab shows the song it sends or adds. */
function select(song: Song, sibling: Song | null) {
  useSongStore.getState().setSelectedSong(song)
  useSongStore.getState().setFamilySibling(sibling)
}

/**
 * Open the song and cue it. `only` sends just those stanzas, by index, as one
 * item. The family sibling is waited for, so a two-language hymn goes out
 * paired. Nothing happens once `live` says the send went stale while the song
 * loaded. With `shown`, the copy the stanzas were ticked in, a song that has
 * changed since is not sent. Resolves true when the song went to Preview.
 */
export async function sendSong(
  hit: SongSummary,
  only?: number[],
  live: () => boolean = () => true,
  shown?: Song | null,
): Promise<boolean> {
  const { song, sibling, oneLanguage } = await loadForSending(hit)
  if (!live()) return false
  if (!song || song.sections.length === 0) {
    island.notify({ tone: "error", title: "Couldn't open that song", detail: hit.title })
    return false
  }
  // The ticks are positions in the copy the operator saw. If the song was
  // edited since, the same positions would send other stanzas.
  if (only?.length && shown && !sameStanzas(shown, song)) {
    island.notify({
      tone: "warn",
      title: "That song changed. Open its verses again.",
      detail: hit.title,
    })
    return false
  }
  select(song, sibling)
  const { displayMode } = useSongStore.getState()
  const picked = only?.length ? [...only].sort((a, b) => a - b) : undefined
  scheduleActions.cueSong(song, 0, {
    displayMode,
    sibling,
    only: picked && picked.length < song.sections.length ? picked : undefined,
  })
  // The Songs panel marks the slide that was cued: the title slide when the
  // theme has one, or else the first slide of the first picked stanza.
  const all = songSlides(song, { displayMode, sibling })
  const first = all[0]?.section === -1 ? 0 : slideOfSection(all, picked?.[0] ?? 0)
  useSongStore.getState().setActiveSectionIndex(first)
  if (oneLanguage) sayOneLanguage(song)
  return true
}

export async function addSong(
  hit: SongSummary,
  again = false,
  live: () => boolean = () => true,
): Promise<void> {
  const { song, sibling, oneLanguage } = await loadForSending(hit)
  if (!live()) return
  if (!song) {
    island.notify({ tone: "error", title: "Couldn't open that song", detail: hit.title })
    return
  }
  select(song, sibling)
  const { displayMode } = useSongStore.getState()
  const before = count()
  useScheduleStore.getState().addSong(song, { displayMode, sibling, again })
  sayAdded(song.title, before)
  if (oneLanguage) sayOneLanguage(song)
}

export function sendMedia(item: MediaItem) {
  scheduleActions.cueMedia(item)
}

export function addMedia(item: MediaItem) {
  const before = count()
  useScheduleStore.getState().addMedia(item)
  sayAdded(item.name, before)
}

export function sendDeck(deck: Presentation) {
  scheduleActions.cuePresentation(deck, 0)
}

export function addDeck(deck: Presentation) {
  const before = count()
  useScheduleStore.getState().addPresentation(deck)
  sayAdded(deck.title, before)
}

/** Whether a song is already in the schedule. */
export function songIn(items: ScheduleItem[], hit: SongSummary): boolean {
  return items.some(
    (i) => i.kind === "song" && i.songId === hit.id && (i.hymnalSlug ?? "sda") === hit.hymnalSlug,
  )
}
