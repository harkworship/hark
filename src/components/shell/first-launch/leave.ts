/** The ways out of setup: open Hark, start the tour, or finish from somewhere else. */
import { tour } from "@/engine/tour"
import { useSettingsStore } from "@/stores/settings-store"
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"
import { flushSync } from "react-dom"
import { setup, useSetup } from "@/engine/first-launch"
import { useTranscriptStore } from "@/stores/transcript-store"
import { focusHome } from "./focus"

/** Starts the tour from a setup button. Taking it counts as the one offer. */
export function startTour() {
  if (tour.start(null)) useSettingsStore.getState().setTourOffered(true)
}

/**
 * Open Hark from Try it, straight into the tour, which counts as its one
 * offer. When something blocks the tour, the offer takes the screens' place
 * instead and focus moves to its Not now. Focus never drops to the page,
 * where the next Space is Take.
 */
export function openHark() {
  const held = focusHoldsKeys()
  flushSync(() => setup.open())
  const settings = useSettingsStore.getState()
  if (!settings.tourOffered && tour.start(focusHome())) {
    settings.setTourOffered(true)
    return
  }
  // The offer's first button is Not now, which is never disabled.
  const to = document.querySelector<HTMLElement>('[data-slot="tour-offer"] button') ?? focusHome()
  if (to) keepFocus(to, held)
}

/**
 * Hark started listening from somewhere else, such as the island, while an
 * early screen showed. That finishes setup as much as Try it would, so the
 * tour is still offered. Try it does its own listening, and settings loading
 * with setup already done, as for a copy of Hark from before setup, isn't
 * listening, so neither offers anything.
 */
export function finishFromElsewhere(card: HTMLElement | null) {
  if (!card) return
  return useSettingsStore.subscribe((s, prev) => {
    const t = useTranscriptStore.getState()
    const listening = t.isTranscribing && t.connectionStatus === "connected"
    if (s.setupDone && !prev.setupDone && listening && useSetup.getState().stage !== "try") {
      // Focus in the screens goes with them, so it moves to the offer that
      // takes their place. Left to drop to the page, the next Space is Take.
      const active = document.activeElement
      const lost = active === null || active === document.body || card.contains(active)
      const held = focusHoldsKeys()
      flushSync(() => useSetup.setState({ choosingMic: false, finished: true }))
      if (!lost) return
      const to =
        document.querySelector<HTMLElement>('[data-slot="tour-offer"] button') ?? focusHome()
      if (to) keepFocus(to, held)
    }
  })
}
