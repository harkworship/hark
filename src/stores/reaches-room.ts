import { feedCarries, isCleared, useBroadcastStore } from "./broadcast-store"
import { useNdiFeeds, useNdiStore } from "./ndi-store"
import { useOutputStore } from "./output-store"

/** Whether the NDI feed has anything of what is on screen. A see-through feed has no background to leave under Clear. */
export function useFeedCarries(): boolean {
  const seeThrough = useNdiStore((s) => s.audience.alphaMode !== "noneOpaque")
  return useBroadcastStore((s) => feedCarries(s) && !(isCleared(s) && seeThrough))
}

/**
 * Whether what is on screen reaches the room, on Main or on its NDI feed. With
 * both off it reaches nobody, so its marks go amber: red says the room sees it.
 */
export function useReachesRoom(): boolean {
  const mainOn = useOutputStore((s) => s.outputOpen)
  const feedRuns = useNdiFeeds((s) => s.audience.on || s.audience.unknown)
  const carries = useFeedCarries()
  return mainOn || (feedRuns && carries)
}
