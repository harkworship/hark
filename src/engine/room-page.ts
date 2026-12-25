/** Whether the room screen's page still answers, and the way to start it again when it doesn't. */
import { invoke } from "@tauri-apps/api/core"
import { ROOM_ANSWERED } from "@/lib/screens"
import { useOutputStore } from "@/stores/output-store"
import { notify } from "./notify"
import { keepClipPlace } from "./program-video"
import { on } from "./tauri"

/** How long the room gets to answer a frame. It answers after a second, and a busy computer is late. */
export const ANSWER_WAIT_MS = 5000

/** How long the room's page gets to be back once it was started again. */
export const RESTART_WAIT_MS = 10_000

/** The newest frame sent. */
let newest = 0
/** Runs out when the room leaves a frame unanswered. */
let late: ReturnType<typeof setTimeout> | undefined
/** Ends the restart under way: the page is back, or it isn't. */
let back: ((answered: boolean) => void) | null = null

function wait() {
  clearTimeout(late)
  late = setTimeout(() => {
    late = undefined
    if (useOutputStore.getState().outputOpen && !back) sayStopped()
  }, ANSWER_WAIT_MS)
}

/**
 * The room was sent a frame. A room page that locked up or crashed keeps its
 * last picture, so without an answer the operator would never know that the
 * room doesn't see the new one.
 */
export function expectAnswer(push: number) {
  newest = push
  if (late === undefined) wait()
}

function answered(push: number) {
  if (!back) notify.clear("room-stopped")
  if (push < newest) return wait()
  back?.(true)
  clearTimeout(late)
  late = undefined
}

function sayStopped() {
  notify.error("The room screen stopped answering", {
    id: "room-stopped",
    detail:
      "It may still show what was there before. Restart it, and what's on screen comes back after a moment of black.",
    action: { label: "Restart it", run: () => void pressRestart() },
  })
}

async function pressRestart() {
  if (!(await restartRoom()) && useOutputStore.getState().outputOpen) sayStopped()
}

/** The restart under way. The room screen can be turned off and on again before it ends. */
let restarting: Promise<boolean> | null = null

/**
 * Start the room's page again. It gets what is on screen from the backend as
 * it loads. True once it has that up.
 */
export function restartRoom(): Promise<boolean> {
  restarting ??= restart().finally(() => (restarting = null))
  return restarting
}

async function restart(): Promise<boolean> {
  const busy = notify.busy("Restarting the room screen", { id: "room-stopped" })
  const answer = new Promise<boolean>((resolve) => (back = resolve))
  const timer = setTimeout(() => back?.(false), RESTART_WAIT_MS)
  keepClipPlace()
    .then(() => invoke("restart_live_output"))
    .catch((e: unknown) => {
      console.error("[room] the room's page could not be started again", e)
      back?.(false)
    })
  const ok = await answer
  clearTimeout(timer)
  back = null
  busy.done()
  return ok
}

/** Listen for the room's answers. Returns the disposer. */
export function watchRoomPage(): () => void {
  const off = on<number>(ROOM_ANSWERED, answered)
  return () => {
    off()
    clearTimeout(late)
    late = undefined
  }
}
