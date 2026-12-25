import { invoke } from "@tauri-apps/api/core"
import { notify } from "@/engine/notify"
import { useSongStore } from "@/stores/song-store"
import { scheduleActions, songSlides } from "@/stores/schedule-store"
import type { HymnalInfo, Song, SongSummary } from "@/types"
import { useSettingsStore } from "@/stores/settings-store"
import { primaryOfFamily, visibleHymnals } from "@/lib/hymnal-visibility"
import { nearestSongs } from "./rows"

const SEARCH_LIMIT = 50
// "All" mode merges every hymnal, about 900 songs plus imports. Load them all
// for browsing instead of paginating.
const BROWSE_LIMIT = 2000

const HYMNALS_FAILED = "hymnals-failed"

/** Numbers the list requests, and the newest one whose list went in. */
let listsAsked = 0
let listShown = 0

/**
 * Load the available hymnals and fix up the selection, or `choose` one that
 * is new to the list. If that slug doesn't exist or is turned off, and isn't
 * "All", fall back to "sda" when it's on, else the first hymnal still on,
 * else null (All). Says whether they loaded. A list asked for before one
 * already shown is older, so when it lands late it changes nothing.
 */
async function loadHymnals(choose?: string): Promise<boolean> {
  const list = ++listsAsked
  try {
    const hymnals = await invoke<HymnalInfo[]>("list_hymnals")
    if (list < listShown) return true
    listShown = list
    const { selectedHymnal, setHymnals, setSelectedHymnal } = useSongStore.getState()
    setHymnals(hymnals)
    notify.clear(HYMNALS_FAILED)
    const wanted = choose ?? selectedHymnal
    if (wanted !== null) {
      // Hidden language versions fold into their family primary, the only one
      // of them the chooser lists.
      const off = useSettingsStore.getState().hymnalsOff
      const shown = visibleHymnals(hymnals, off).map((h) => h.slug)
      const slug = [primaryOfFamily(hymnals, wanted, off), "sda", shown[0]].find(
        (s) => s !== undefined && shown.includes(s),
      )
      setSelectedHymnal(slug ?? null)
    }
    return true
  } catch (e) {
    // A newer list is in already, so nothing is missing. An older one stays to pick from.
    if (list < listShown) return true
    notify.error("The hymnals did not load", {
      detail: String(e),
      id: HYMNALS_FAILED,
      action: {
        label: "Try again",
        run: () => void loadHymnals().then(refresh),
      },
    })
    return false
  }
}

/**
 * A typed search waiting for typing to pause. It lives here, not in the Hymns
 * tab, so hiding the tab does not drop it.
 */
let typed: ReturnType<typeof setTimeout> | undefined

/** The newest search. An older one that answers late is dropped. */
let asked = 0

/**
 * Search by number, title or lyrics. An empty query browses the full list.
 * Both cases stay within the selected hymnal (null = all hymnals). It replaces
 * any typed search still waiting.
 */
async function search(query: string) {
  clearTimeout(typed)
  typed = undefined
  useSongStore.getState().setQuery(query)
  const ticket = ++asked
  const q = query.trim()
  const hymnal = useSongStore.getState().selectedHymnal
  try {
    const rows = q
      ? nearestSongs(
          await invoke<SongSummary[]>("search_songs", { query: q, hymnal, limit: SEARCH_LIMIT }),
          q,
        )
      : await invoke<SongSummary[]>("list_songs", { hymnal, limit: BROWSE_LIMIT })
    if (ticket === asked) useSongStore.getState().setResults(rows, query)
  } catch (e) {
    console.error("[songs] search failed", e)
    if (ticket === asked) useSongStore.getState().setSearchFailed()
  }
}

/** Search once typing pauses for 200 ms. */
function searchTyped(query: string) {
  useSongStore.getState().setQuery(query)
  clearTimeout(typed)
  typed = setTimeout(() => void search(query), 200)
}

/** Search for the words in the field again, after the hymnals change. */
function refresh() {
  return search(useSongStore.getState().query)
}

/** Plain functions over getState(), so the engine and components share them. */
export const songActions = { loadHymnals, search, searchTyped, refresh }

/**
 * The same-number hymn in the other language of the song's family, null when
 * it has none, or undefined when it couldn't be read. Then the hymn shows in
 * one language, and `sayOneLanguage` tells the operator.
 */
export async function readSibling(hymnal: string, song: Song): Promise<Song | null | undefined> {
  const family = useSongStore.getState().hymnals.find((h) => h.slug === hymnal)?.family
  if (song.number == null || family == null) return null
  try {
    return (
      (await invoke<Song | null>("get_family_sibling", { hymnal, number: song.number })) ?? null
    )
  } catch (e) {
    console.error("[songs] the hymn's other language was not read", e)
    return undefined
  }
}

export function sayOneLanguage(song: Song) {
  notify.warn(`Couldn't open Hymn ${song.number} in another language`, {
    id: "sibling-load",
    detail: "It shows in one language. Open it again to try once more.",
  })
}

/** The newest song asked for. An earlier one that arrives late is dropped. */
let opening = 0

/** Show `song` in the Songs tab now. A song still on its way won't open over it. */
export function showSong(song: Song | null) {
  opening++
  useSongStore.getState().setSelectedSong(song)
}

/** Go back to the list of songs. */
export const closeSong = () => showSong(null)

/**
 * Open a song with its sections for presentation. `setSelectedSong` clears
 * any stale family sibling. We don't wait for the hymn's other language, so
 * the song opens at once and the secondary block fills in when it arrives.
 */
export async function openSong(hymnalSlug: string, id: number): Promise<Song | null> {
  const ticket = ++opening
  let song: Song | null = null
  let why = "It isn't in the library any more."
  try {
    song = await invoke<Song | null>("get_song", { hymnal: hymnalSlug, id })
  } catch (e) {
    why = String(e)
  }
  if (ticket !== opening) return song
  useSongStore.getState().setSelectedSong(song)
  if (!song) {
    notify.error("Couldn't open that song", { id: "song-load", detail: why })
    return null
  }

  // While this awaits, the operator may open another song, or the same id in
  // another hymnal. Ids collide across hymnals, so compare slug and id, and
  // only apply the result if the selection hasn't changed.
  void readSibling(hymnalSlug, song).then((found) => {
    const current = useSongStore.getState().selectedSong
    if (current?.id !== id || current.hymnalSlug !== hymnalSlug) return
    useSongStore.getState().setFamilySibling(found ?? null)
    if (found === undefined) sayOneLanguage(song)
  })
  return song
}

/**
 * Cue the slide at `index` of the open song into Preview (Take to go live).
 * The index counts the song theme's slides, the same list the Songs panel shows.
 *
 * The chosen display mode and family sibling go into `cueSong`, which
 * snapshots them onto the cued schedule item. That snapshot drives Preview
 * here and, on Take, the live Program. `slidesForItem` rebuilds the bilingual
 * render data from it on every path, so the language modes work live too.
 */
export function presentSlide(index: number) {
  const { selectedSong: song, familySibling, displayMode } = useSongStore.getState()
  if (!song || !songSlides(song, { displayMode, sibling: familySibling })[index]) return

  scheduleActions.cueSong(song, index, { displayMode, sibling: familySibling })
  useSongStore.getState().setActiveSectionIndex(index)
}
