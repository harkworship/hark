/** Blank, Clear and Logo: what they do to the screen, and how pressing them again brings the item back. */
import { notify } from "@/engine/notify"
import { useSettingsStore } from "@/stores/settings-store"
import { clears, countdownEnded, isCleared, isLogoUp, isOnAir, UNCOVERED } from "./on-air"
import { comeBack } from "./playback"
import type { BroadcastState, Cover, CoverState, Part } from "./state"

/**
 * The cover once the countdown under it is over. While verses show on their own
 * the screen stays blank, as the operator asked for that and nobody has shown
 * anything since. The logo stays up too: only the countdown under it is gone.
 */
export function countdownGone(
  s: BroadcastState,
): Pick<BroadcastState, "cover" | "preBlackCountdown"> {
  if (isLogoUp(s)) return { cover: "logo", preBlackCountdown: null }
  const covered = s.preBlackCountdown !== null || (isCleared(s) && s.programCountdown !== null)
  return { cover: covered ? coverOverNothing() : s.cover, preBlackCountdown: null }
}

/** With nothing under it, Blank only has automatic showing to hold. */
function coverOverNothing(): Cover {
  return useSettingsStore.getState().autoTake ? "black" : "none"
}

/** Take the item off Program and hold it. The room sees nothing until the cover says otherwise. */
function hold(s: BroadcastState) {
  return {
    preBlackCleared: isCleared(s),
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
  }
}

/** The item Blank or Logo holds, as Program shows it again. */
function heldItem(s: BroadcastState) {
  return {
    program: s.preBlackProgram,
    programMedia: comeBack(s.preBlackMedia, s.preBlackAt, s.preBlackEnded),
    programSlide: s.preBlackSlide,
    // A go-black countdown that ran out while blank has nothing left to show.
    programCountdown: countdownEnded(s.preBlackCountdown) ? null : s.preBlackCountdown,
    programKind: s.preBlackKind,
    programSource: s.preBlackSource,
    programBuildStep: s.preBlackBuildStep,
  }
}

/** Why Clear can't take words off, whether they are on screen or held. Null when it can. */
export function clearTrouble(s: BroadcastState): "nothing" | "no-words" | null {
  const item = isOnAir(s) ? s : heldItem(s)
  if (!isOnAir(item)) return "nothing"
  return clears(item) ? null : "no-words"
}

export const cover: Part<CoverState> = (set, get) => ({
  cover: "none",
  logoUp: null,
  preBlackProgram: null,
  preBlackMedia: null,
  preBlackAt: null,
  preBlackEnded: false,
  preBlackSlide: null,
  preBlackCountdown: null,
  preBlackKind: null,
  preBlackSource: null,
  preBlackBuildStep: 0,
  preBlackCleared: false,
  toggleBlack: () => {
    const s = get()
    const programRev = s.programRev + 1
    if (isOnAir(s)) {
      set({ ...hold(s), cover: "black", programRev })
    } else if (s.cover === "black") {
      set({ ...heldItem(s), programRev, ...UNCOVERED })
    } else {
      // Nothing to hide but the logo, or nothing at all, and the operator still asked for a dark screen.
      const cover = isOnAir(heldItem(s)) ? "black" : coverOverNothing()
      set({ cover, logoUp: null, programRev })
    }
    dropCards()
    void get().syncProgramToOutput()
  },
  toggleClear: (logo) => {
    const s = get()
    const programRev = s.programRev + 1
    const trouble = clearTrouble(s)
    if (isCleared(s)) {
      set({ cover: "none", programRev })
    } else if (isOnAir(s)) {
      if (trouble) {
        const blank = () => void (isOnAir(get()) && get().toggleBlack())
        return sayNothingToClear(s, blank, logo)
      }
      set({ cover: "clear", programRev })
    } else {
      if (trouble === "nothing") {
        return notify.info("There is nothing to clear", {
          id: NOTHING_TO_CLEAR,
          detail: "Show something first, then Clear takes its words off.",
        })
      }
      if (trouble) {
        return notify.info("There are no words to clear", {
          id: NOTHING_TO_CLEAR,
          detail: isLogoUp(s) ? "Your logo stays up." : "The screen stays blank.",
        })
      }
      set({ ...heldItem(s), programRev, ...UNCOVERED, cover: "clear" })
    }
    dropCards()
    void get().syncProgramToOutput()
  },
  showLogo: (logoUp) => {
    const s = get()
    set({
      ...(isOnAir(s) ? hold(s) : {}),
      cover: "logo",
      logoUp,
      programRev: s.programRev + 1,
    })
    dropCards()
    void get().syncProgramToOutput()
  },
  hideLogo: () => {
    const s = get()
    if (!isLogoUp(s)) return
    set({ ...heldItem(s), programRev: s.programRev + 1, ...UNCOVERED })
    dropCards()
    void get().syncProgramToOutput()
  },
  nextLogoSlide: () => {
    const { logoUp } = get()
    if (!logoUp || logoUp.slides.length < 2) return
    set({ logoUp: { ...logoUp, index: (logoUp.index + 1) % logoUp.slides.length } })
    void get().syncProgramToOutput()
  },
})

const NOTHING_TO_CLEAR = "nothing-to-clear"
/** The card that says why Next did nothing. */
export const STEP_OFF_AIR = "step-off-air"

/** Cards about the screen as it was before the press. */
function dropCards() {
  notify.clear(NOTHING_TO_CLEAR)
  notify.clear(STEP_OFF_AIR)
}

function sayNothingToClear(s: BroadcastState, blank: () => void, logo?: () => void) {
  const { title, detail } = s.programSlide
    ? {
        title: "This slide is one picture",
        detail: "Its words can't be cleared on their own. Blank hides it, and Logo covers it.",
      }
    : {
        title: `This is a ${s.programMedia?.kind === "video" ? "video" : "picture"}`,
        detail: "It has no words to clear. Blank hides it, and Logo covers it.",
      }
  notify.info(title, {
    id: NOTHING_TO_CLEAR,
    detail,
    action: { label: "Blank", run: blank, focus: ['[data-slot="cover-blank"]'] },
    alt: logo && { label: "Logo", run: logo, focus: ['[data-slot="cover-logo"]'] },
    requeue: false,
  })
}
