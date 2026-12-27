import { emit } from "@tauri-apps/api/event"
import { create } from "zustand"
import { roomSees, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { IDENTIFY_EVENT, type IdentifyPayload } from "@/lib/identify-event"
import { notify } from "./notify"

export const IDENTIFY_MS = 5000

export interface IdentifyInput {
  mainOpen: boolean
  stageOpen: boolean
  /** Program, or a frame the room kept, reaches the room. Blanked is not on air. */
  roomHasPicture: boolean
}

export interface IdentifyPlan {
  /** Null when no screen gets a number, and then nothing is sent. */
  payload: IdentifyPayload | null
  title: string
  detail: string
}

const SECONDS = IDENTIFY_MS / 1000

/**
 * Which screens get a number, and what to tell the operator. Main is left
 * alone while anything reaches the room, so a number never covers a verse.
 */
export function planIdentify({ mainOpen, stageOpen, roomHasPicture }: IdentifyInput): IdentifyPlan {
  const main = mainOpen && !roomHasPicture
  const skipped = mainOpen && roomHasPicture
  const payload = (live: number | null, stage: number | null): IdentifyPayload => ({
    live,
    stage,
    ms: IDENTIFY_MS,
  })

  if (main && stageOpen) {
    return {
      payload: payload(1, 2),
      title: `Numbers are on the screens for ${SECONDS} seconds`,
      detail: "1 is the main screen and 2 is the stage screen.",
    }
  }
  if (main) {
    return {
      payload: payload(1, null),
      title: `Number 1 is on the main screen for ${SECONDS} seconds`,
      detail: "The stage screen is off.",
    }
  }
  if (stageOpen) {
    return {
      payload: payload(null, 2),
      title: `Number 2 is on the stage screen for ${SECONDS} seconds`,
      detail: skipped
        ? "Main is on air, so Hark left it alone. Press Blank first to number it too."
        : "The main screen is off.",
    }
  }
  if (skipped) {
    return {
      payload: null,
      title: "Main is on air, so Hark left it alone",
      detail: "Press Blank first to number it, or turn the stage screen on.",
    }
  }
  return {
    payload: null,
    title: "Turn a screen on first",
    detail: "Identify numbers the screens Hark is showing on.",
  }
}

/** Whole seconds of numbers still showing, or 0 when idle. */
export const useIdentify = create<{ left: number }>(() => ({ left: 0 }))

let timer: ReturnType<typeof setInterval> | null = null

function stopCountdown() {
  if (timer) clearInterval(timer)
  timer = null
  useIdentify.setState({ left: 0 })
}

function startCountdown() {
  stopCountdown()
  useIdentify.setState({ left: SECONDS })
  timer = setInterval(() => {
    const left = useIdentify.getState().left - 1
    if (left <= 0) stopCountdown()
    else useIdentify.setState({ left })
  }, 1000)
}

/** Number the open screens for a few seconds and say what was numbered. */
export async function identifyScreens(): Promise<void> {
  const plan = planIdentify({
    mainOpen: useOutputStore.getState().outputOpen,
    stageOpen: useOutputStore.getState().stageOpen,
    roomHasPicture:
      roomSees(useBroadcastStore.getState()) || roomShowsRetained(useOutputStore.getState()),
  })
  if (!plan.payload) {
    notify.info(plan.title, { id: "identify", detail: plan.detail })
    return
  }
  try {
    await emit(IDENTIFY_EVENT, plan.payload)
  } catch (e) {
    notify.error("Hark couldn't number the screens", { id: "identify", detail: String(e) })
    return
  }
  startCountdown()
  notify.info(plan.title, { id: "identify", detail: plan.detail, ms: IDENTIFY_MS })
}
