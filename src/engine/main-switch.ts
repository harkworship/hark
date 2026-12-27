import { useEffect, useRef } from "react"
import { create } from "zustand"
import { roomSees, useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { outputs } from "./outputs"

/**
 * Turning the main screen off hands the projector back to this computer's
 * desktop, so the room may see the operator's screen. The switch asks first
 * wherever it is, and one ask is shared by the Screens menu and the Set up
 * screens window, since only one of them is open.
 */
export const useMainAsk = create<{ asking: boolean }>(() => ({ asking: false }))

const ask = (asking: boolean) => useMainAsk.setState({ asking })

export const mainSwitch = {
  /** Turning Main on goes straight through. Turning it off while open asks. */
  change(on: boolean) {
    const open = useOutputStore.getState().outputOpen
    if (!on && open) return ask(true)
    ask(false)
    // Main may have changed since the switch was drawn, so only an actual
    // change goes through, never a flip the other way.
    if (on && !open) void outputs.toggle("live")
  },
  keepOn: () => ask(false),
  blankInstead() {
    useBroadcastStore.getState().toggleBlack()
    ask(false)
  },
  turnOff() {
    ask(false)
    if (useOutputStore.getState().outputOpen) void outputs.toggle("live")
  },
  /** The ask is up: asked, and Main is still open. */
  isAsking: () => useMainAsk.getState().asking && useOutputStore.getState().outputOpen,
}

/** What the Main switch shows and does, with the ask in front of turning it off. */
export function useMainSwitch() {
  const open = useOutputStore((s) => s.outputOpen)
  const asking = useMainAsk((s) => s.asking) && open
  const onAir = useBroadcastStore(roomSees)
  const switchRef = useRef<HTMLButtonElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)

  // Closing the menu or window while the ask is up drops it.
  useEffect(() => mainSwitch.keepOn, [])

  const backToSwitch = () => switchRef.current?.focus()
  return {
    open,
    asking,
    canBlank: onAir,
    switchRef,
    /** "Keep it on", the safe answer, which has focus while the ask is up. */
    keepRef,
    change: mainSwitch.change,
    keepOn() {
      mainSwitch.keepOn()
      backToSwitch()
    },
    blankInstead() {
      mainSwitch.blankInstead()
      backToSwitch()
    },
    turnOff() {
      // The ask goes with its buttons, so focus moves to the switch first.
      backToSwitch()
      mainSwitch.turnOff()
    },
  }
}
