import { useCallback } from "react"
import { invoke } from "@tauri-apps/api/core"
import { notify } from "@/engine/notify"
import { useSongStore } from "@/stores/song-store"
import { scheduleActions, songSlides } from "@/stores/schedule-store"
import type { HymnalInfo, Song, SongSummary } from "@/types"
import { useSettingsStore } from "@/stores/settings-store"
import { primaryOfFamily, visibleHymnals } from "@/lib/hymnal-visibility"

const SEARCH_LIMIT = 50
// "All" mode merges every hymnal, about 900 songs plus imports. Load them all
// for browsing instead of paginating.
const BROWSE_LIMIT = 2000

const HYMNALS_FAILED = "hymnals-failed"

/**
 * Load the available hymnals and fix up the current selection. If the
 * selected slug no longer exists or is turned off, and isn't "All", fall back
 * to "sda" when it's on, else the first hymnal still on, else null (All). Says
 * whether they loaded.
 */
async function loadHymnals(): Promise<boolean> {
  try {
    const hymnals = await invoke<HymnalInfo[]>("list_hymnals")
    const { selectedHymnal, setHymnals, setSelectedHymnal } = useSongStore.getState()
    setHymnals(hymnals)
    notify.clear(HYMNALS_FAILED)
    if (selectedHymnal !== null) {
      // Hidden language versions fold into their family primary. A slug that
      // vanished or is off falls back to sda, then the first on, then All.
      const off = useSettingsStore.getState().hymnalsOff
      const shown = visibleHymnals(hymnals, off)
      const resolved = primaryOfFamily(hymnals, selectedHymnal, off)
      if (resolved !== selectedHymnal) {
        setSelectedHymnal(resolved)
      } else if (!shown.some((h) => h.slug === selectedHymnal)) {
        const fallback = shown.some((h) => h.slug === "sda") ? "sda" : (shown[0]?.slug ?? null)
        setSelectedHymnal(fallback)
      }
    }
    return true
  } catch (e) {
    useSongStore.getState().setHymnals([])
    notify.error("The hymnals did not load", {
      detail: String(e),
      id: HYMNALS_FAILED,
      action: {
        label: "Try again",
        run: () => void loadHymnals().then(() => search("")),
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

/** The last query searched, so a hymnal switch can run it again. */
let lastQuery = ""

/**
 * Search by number, title or lyrics. An empty query browses the full list.
 * Both cases stay within the selected hymnal (null = all hymnals). It replaces
 * any typed search still waiting.
 */
async function search(query: string) {
  clearTimeout(typed)
  typed = undefined
  lastQuery = query
  const q = query.trim()
  const hymnal = useSongStore.getState().selectedHymnal
  try {
    const rows = q
      ? await invoke<SongSummary[]>("search_songs", {
          query: q,
          hymnal,
          limit: SEARCH_LIMIT,
        })
      : await invoke<SongSummary[]>("list_songs", { hymnal, limit: BROWSE_LIMIT })
    useSongStore.getState().setResults(rows)
  } catch {
    useSongStore.getState().setResults([])
  }
}

/** Search once typing pauses for 200 ms. */
function searchTyped(query: string) {
  clearTimeout(typed)
  typed = setTimeout(() => void search(query), 200)
}

/** Run the last search again, after the hymnals that are on change. */
function refresh() {
  return search(lastQuery)
}

/** Plain functions over getState(), so the engine and components share them. */
export const songActions = { loadHymnals, search, searchTyped, refresh }

/**
 * Open a song with its sections for presentation. `setSelectedSong` clears
 * any stale family sibling. If the hymn has a number and a family, we then
 * fetch the same-number hymn from the family's other language. We don't wait
 * for it, so the song opens at once and the secondary block fills in when the
 * sibling arrives.
 */
export async function openSong(hymnalSlug: string, id: number): Promise<Song | null> {
  let song: Song | null = null
  try {
    song = await invoke<Song | null>("get_song", { hymnal: hymnalSlug, id })
  } catch {
    song = null
  }
  useSongStore.getState().setSelectedSong(song)
  if (!song || song.number == null) return song

  const family = useSongStore.getState().hymnals.find((h) => h.slug === hymnalSlug)?.family
  if (family == null) return song

  // While this awaits, the operator may open another song, or the same id in
  // another hymnal. Ids collide across hymnals, so compare slug and id, and
  // only apply the result if the selection hasn't changed.
  void invoke<Song | null>("get_family_sibling", {
    hymnal: hymnalSlug,
    number: song.number,
  })
    .then((found) => {
      const current = useSongStore.getState().selectedSong
      if (current?.id === id && current?.hymnalSlug === hymnalSlug) {
        useSongStore.getState().setFamilySibling(found ?? null)
      }
    })
    .catch(() => {})
  return song
}

export function useSongs() {
  const results = useSongStore((s) => s.results)
  const selectedSong = useSongStore((s) => s.selectedSong)
  const activeSectionIndex = useSongStore((s) => s.activeSectionIndex)

  const loadSong = useCallback((hymnalSlug: string, id: number) => openSong(hymnalSlug, id), [])

  /**
   * Cue the slide at `index` of the open song into Preview (Take to go live).
   * The index counts the song theme's slides, the same list the Songs panel shows.
   *
   * The chosen display mode and family sibling go into `cueSong`, which
   * snapshots them onto the cued schedule item. That snapshot drives Preview
   * here and, on Take, the live Program. `slidesForItem` rebuilds the bilingual
   * render data from it on every path, so the language modes work live too.
   */
  const present = useCallback((index: number) => {
    const { selectedSong: song, familySibling, displayMode } = useSongStore.getState()
    if (!song || !songSlides(song, { displayMode, sibling: familySibling })[index]) return

    scheduleActions.cueSong(song, index, { displayMode, sibling: familySibling })
    useSongStore.getState().setActiveSectionIndex(index)
  }, [])

  return {
    results,
    selectedSong,
    activeSectionIndex,
    loadHymnals,
    search,
    loadSong,
    present,
  }
}
