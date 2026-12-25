import { songActions } from "@/search/songs"

/**
 * The hymnal list and the first browse list, loaded once at startup. The
 * Hymns tab only reads them, so it shows the same list whether it is new,
 * back from another tab, or back on the desk.
 */
export function startSongs(): () => void {
  let stopped = false
  void songActions.loadHymnals().then(() => {
    // Words typed while the hymnals loaded are searched, not dropped.
    if (!stopped) return songActions.refresh()
  })
  return () => {
    stopped = true
  }
}
