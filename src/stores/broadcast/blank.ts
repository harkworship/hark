/** What Blank is holding, so pressing it again brings the same thing back. */
import { useAlerts } from "@/stores/alert-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { MediaItem } from "@/types"
import { countdownEnded, isHeld, NO_BLACK_SNAPSHOT } from "./on-air"
import { nextPlaybackToken } from "./program"
import type { Part, BlankState } from "./state"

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

export const blank: Part<BlankState> = (set, get) => ({
  holdAutomatic: false,
  preBlackProgram: null,
  preBlackMedia: null,
  preBlackAt: null,
  preBlackEnded: false,
  preBlackSlide: null,
  preBlackCountdown: null,
  preBlackKind: null,
  preBlackSource: null,
  preBlackBuildStep: 0,
  toggleBlack: () => {
    const s = get()
    const holdAutomatic = useSettingsStore.getState().autoTake
    if (
      s.program !== null ||
      s.programMedia !== null ||
      s.programSlide !== null ||
      s.programCountdown !== null
    ) {
      set({
        holdAutomatic,
        preBlackProgram: s.program,
        preBlackMedia: s.programMedia,
        preBlackAt: null,
        preBlackEnded: false,
        preBlackSlide: s.programSlide,
        preBlackCountdown: s.programCountdown,
        preBlackKind: s.programKind,
        preBlackSource: s.programSource,
        preBlackBuildStep: s.programBuildStep,
        program: null,
        programMedia: null,
        programSlide: null,
        programKind: null,
        programSource: null,
        programCountdown: null,
        programBuildStep: 0,
        programRev: s.programRev + 1,
      })
    } else if (isHeld(s)) {
      set({
        program: s.preBlackProgram,
        programMedia: comeBack(s.preBlackMedia, s.preBlackAt, s.preBlackEnded),
        programSlide: s.preBlackSlide,
        // A go-black countdown that ran out while blank has nothing left to show.
        programCountdown: countdownEnded(s.preBlackCountdown) ? null : s.preBlackCountdown,
        programKind: s.preBlackKind,
        programSource: s.preBlackSource,
        programBuildStep: s.preBlackBuildStep,
        programRev: s.programRev + 1,
        ...NO_BLACK_SNAPSHOT,
      })
    } else {
      // Nothing to hide but perhaps an alert, and the operator still asked for a dark screen.
      const alert = useAlerts.getState().up !== null
      set({ holdAutomatic: holdAutomatic || alert, programRev: s.programRev + 1 })
    }
    void get().syncProgramToOutput()
  },
})
