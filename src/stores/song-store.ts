import { create } from "zustand"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import type { HymnalInfo, Song, SongSummary } from "@/types"
import type { HymnDisplayMode } from "@/lib/hymn-pairing"

interface SongState {
  /** Hymnals available to browse/search (builtin-first, then sortOrder, then name). */
  hymnals: HymnalInfo[]
  /** The hymnal slug to scope browse/search to; null = All hymnals. */
  selectedHymnal: string | null
  /** The words in the search field. Empty browses the whole list. */
  query: string
  /** The words `results` answers. It trails `query` until a search comes back. */
  answered: string
  /** Current search/browse results. */
  results: SongSummary[]
  /**
   * A search or browse has answered. Until then an empty list says nothing
   * about the library.
   */
  listed: boolean
  /** The last search or browse failed, which is not the same as finding nothing. */
  failed: boolean
  /** The song the operator has opened for presentation. */
  selectedSong: Song | null
  /**
   * The slide of `selectedSong` last cued, as an index into its slides
   * (`songSlides`), which can add a title slide and split long sections.
   * Null when none is.
   */
  activeSectionIndex: number | null
  /**
   * The same hymn from the other language of `selectedSong`'s family (e.g. the
   * Twi sibling of an English SDA hymn), or null when there is none or it
   * hasn't loaded yet. Never persisted. Each song open re-fetches it.
   */
  familySibling: Song | null
  /** Which language(s) of a paired hymn to push to the live output. */
  displayMode: HymnDisplayMode

  setHymnals: (hymnals: HymnalInfo[]) => void
  setSelectedHymnal: (slug: string | null) => void
  setQuery: (query: string) => void
  /** Show what the search for `answered` found. */
  setResults: (results: SongSummary[], answered: string) => void
  setSearchFailed: () => void
  setSelectedSong: (song: Song | null) => void
  setActiveSectionIndex: (index: number | null) => void
  setFamilySibling: (sibling: Song | null) => void
  setDisplayMode: (mode: HymnDisplayMode) => void
}

export const useSongStore = create<SongState>((set) => ({
  hymnals: [],
  // Default to the bundled SDA Hymnal until the real list loads / the operator chooses.
  selectedHymnal: "sda",
  query: "",
  answered: "",
  results: [],
  listed: false,
  failed: false,
  selectedSong: null,
  activeSectionIndex: null,
  familySibling: null,
  displayMode: "primary",

  setHymnals: (hymnals) => set({ hymnals }),
  setSelectedHymnal: (selectedHymnal) => set({ selectedHymnal }),
  setQuery: (query) => set({ query }),
  setResults: (results, answered) => set({ results, answered, listed: true, failed: false }),
  setSearchFailed: () => set({ results: [], listed: true, failed: true }),
  // Opening a different song clears the active-section highlight and the stale
  // sibling (loadSong re-fetches the correct one for the new song).
  setSelectedSong: (selectedSong) =>
    set({ selectedSong, activeSectionIndex: null, familySibling: null }),
  setActiveSectionIndex: (activeSectionIndex) => set({ activeSectionIndex }),
  setFamilySibling: (familySibling) => set({ familySibling }),
  setDisplayMode: (displayMode) => set({ displayMode }),
}))

// Only the bilingual display mode persists to songs.json. The selected song,
// results and family sibling are session state and start clear on boot. Same
// pattern as output-store: lazy hydrate, subscribe on change, tolerate errors.

let songStore: Store | null = null
let hydrated = false

export async function hydrateSongPrefs(): Promise<void> {
  if (hydrated) return
  hydrated = true
  songStore = await openStore("songs.json")
  const saved = await songStore.get<HymnDisplayMode>("displayMode")
  if (saved === "primary" || saved === "secondary" || saved === "both") {
    useSongStore.setState({ displayMode: saved })
  }
  useSongStore.subscribe((state, prev) => {
    if (state.displayMode === prev.displayMode) return
    void saveOrReport("songs.json", "song display", async () => {
      await songStore?.set("displayMode", state.displayMode)
      await songStore?.save()
    })
  })
}
