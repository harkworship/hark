import { songActions } from "@/hooks/use-songs"

/**
 * The hymnal list and the first browse list, loaded once at startup. The
 * Hymns tab only reads them, so it shows the same list whether it is new,
 * back from another tab, or back on the desk.
 */
export function startSongs(): () => void {
  let stopped = false
  void songActions.loadHymnals().then(() => {
    if (!stopped) return songActions.search("")
  })
  return () => {
    stopped = true
  }
}
