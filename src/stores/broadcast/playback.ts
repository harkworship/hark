/** Telling the live clip where to play from. */
import type { MediaItem } from "@/types"

/**
 * Numbers every seek and restart of the live clip. It never goes back down,
 * so a fresh copy of a clip never reuses a token the output has applied: the
 * output would take the new seek for one it already made and skip it.
 */
let playbackToken = 0
export const nextPlaybackToken = () => ++playbackToken

/**
 * A clip that a player has to load again, set to start where it was. One with no
 * known place starts from the top. One that had ended comes back paused, since
 * WebKitGTK plays a clip that stands at its end from the top again.
 */
export function comeBack(
  media: MediaItem | null,
  at: number | null,
  ended: boolean,
): MediaItem | null {
  if (media?.kind !== "video") return media
  const over = ended && at !== null
  return {
    ...media,
    paused: over || media.paused,
    seekToken: at === null ? undefined : nextPlaybackToken(),
    seekTime: at ?? undefined,
    restartToken: undefined,
    ended: over || undefined,
  }
}
