import { useCallback } from "react"
import { invoke } from "@tauri-apps/api/core"
import { useSongStore } from "@/stores/song-store"
import { scheduleActions } from "@/stores/schedule-store"
import type { HymnalInfo, Song, SongSummary } from "@/types"
import { primaryOfFamily } from "@/lib/hymnal-visibility"

const SEARCH_LIMIT = 50
// "All" mode merges every hymnal (~900 songs today and growing with imports); load
// the lot for browsing rather than paginating.
const BROWSE_LIMIT = 2000

export function useSongs() {
  const results = useSongStore((s) => s.results)
  const selectedSong = useSongStore((s) => s.selectedSong)
  const activeSectionIndex = useSongStore((s) => s.activeSectionIndex)

  /**
   * Load the available hymnals and reconcile the current selection: if the
   * selected slug no longer exists (and isn't "All"), fall back to "sda" when
   * present, else the first hymnal, else null/All.
   */
  const loadHymnals = useCallback(async () => {
    try {
      const hymnals = await invoke<HymnalInfo[]>("list_hymnals")
      const { selectedHymnal, setHymnals, setSelectedHymnal } =
        useSongStore.getState()
      setHymnals(hymnals)
      if (selectedHymnal !== null) {
        // Shadow slugs (hidden language versions) fold into their family primary;
        // a slug that vanished entirely falls back to sda → first → All.
        const resolved = primaryOfFamily(hymnals, selectedHymnal)
        if (resolved !== selectedHymnal) {
          setSelectedHymnal(resolved)
        } else if (!hymnals.some((h) => h.slug === selectedHymnal)) {
          const fallback = hymnals.some((h) => h.slug === "sda")
            ? "sda"
            : (hymnals[0]?.slug ?? null)
          setSelectedHymnal(fallback)
        }
      }
    } catch {
      useSongStore.getState().setHymnals([])
    }
  }, [])

  /**
   * Search by number or title/lyrics; empty query browses the full list. Both
   * branches are scoped to the selected hymnal (null = all hymnals).
   */
  const search = useCallback(async (query: string) => {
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
  }, [])

  /**
   * Open a song (with its sections) for presentation; hymnal slug is required.
   * `setSelectedSong` clears any stale family sibling. If this hymn has a number
   * and belongs to a family, we then fetch its same-number sibling from the
   * other language of that family — fire-and-forget, so opening the song is
   * instant and the secondary block fills in when it arrives.
   */
  const loadSong = useCallback(async (hymnalSlug: string, id: number) => {
    let song: Song | null = null
    try {
      song = await invoke<Song | null>("get_song", { hymnal: hymnalSlug, id })
    } catch {
      song = null
    }
    useSongStore.getState().setSelectedSong(song)
    if (!song || song.number == null) return

    const family = useSongStore
      .getState()
      .hymnals.find((h) => h.slug === hymnalSlug)?.family
    if (family == null) return

    // Race guard: between the await and resolution the operator may open a
    // different song (or the same id in another hymnal — ids collide across
    // hymnals, so compare slug AND id). Only apply if the selection is unchanged.
    void invoke<Song | null>("get_family_sibling", {
      hymnal: hymnalSlug,
      number: song.number,
    })
      .then((sibling) => {
        const current = useSongStore.getState().selectedSong
        if (current?.id === id && current?.hymnalSlug === hymnalSlug) {
          useSongStore.getState().setFamilySibling(sibling ?? null)
        }
      })
      .catch(() => {})
  }, [])

  /**
   * Cue the stanza at `index` of the open song into Preview (Take to go live).
   *
   * The chosen display mode + family sibling are forwarded into `cueSong`,
   * which snapshots them onto the cued schedule item. That single snapshot then
   * drives both Preview (here) AND, on Take, the live Program — `slidesForItem`
   * rebuilds the bilingual render data from the snapshot for every path, so the
   * language modes work live, not just in Preview.
   */
  const present = useCallback((index: number) => {
    const { selectedSong: song, familySibling, displayMode } = useSongStore.getState()
    if (!song?.sections[index]) return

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
