/**
 * Puts the operator's alert over the room's screen and takes it off again.
 * Only the Alert window calls `showAlert`: nothing Hark hears, no phone and no
 * remote can put one up.
 */
import { invoke } from "@tauri-apps/api/core"
import { isOver, readAlert, startAlert, tidyWords, type AlertLook, type AlertUp } from "@/lib/alert"
import { loadAlertFont, measureAlert } from "@/lib/alert-measure"
import { WIDE } from "@/lib/screen-geometry"
import { hydrateAlerts, useAlerts } from "@/stores/alert-store"
import { isHeld, isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { notify } from "./notify"
import { all } from "./tauri"

const NOTICE = "alert"

let ending: ReturnType<typeof setTimeout> | undefined
/** One at a time, so a remove never overtakes the show before it. */
let sending: Promise<unknown> = Promise.resolve()

function send(alert: AlertUp | null): Promise<unknown> {
  const sent = sending.then(() => invoke("set_alert", { alert }))
  sending = sent.catch(() => {})
  return sent
}

function hold(up: AlertUp | null) {
  clearTimeout(ending)
  useAlerts.setState({ up })
  if (up?.end != null) ending = setTimeout(removeAlert, Math.max(0, up.end - Date.now()))
}

const isUp = (id: string) => useAlerts.getState().up?.id === id

/** What keeps an alert from the room: a blank screen, or a main screen that is off. */
export function alertBlocked(
  s = useBroadcastStore.getState(),
  mainOn = useOutputStore.getState().outputOpen,
): "blank" | "off" | null {
  if (!mainOn) return "off"
  return !isOnAir(s) && isHeld(s) ? "blank" : null
}

/** The main screen's width for its height. */
export function roomAspect(display = useOutputStore.getState().shownOn.live): number {
  const { width, height } = display?.size ?? WIDE
  return width > 0 && height > 0 ? width / height : WIDE.width / WIDE.height
}

export async function showAlert(text: string, look: AlertLook): Promise<void> {
  const words = tidyWords(text)
  await loadAlertFont(look)
  if (!words || alertBlocked()) return
  const plan = measureAlert(words, look, roomAspect())
  const alert = startAlert(crypto.randomUUID(), words, look, plan, Date.now())
  const before = useAlerts.getState().up
  hold(alert)
  try {
    await send(alert)
    notify.clear(NOTICE)
  } catch (e) {
    // The one before it, if any, is what the room still has.
    if (isUp(alert.id)) {
      hold(before && !isOver(before, Date.now()) ? before : null)
      followScreen()
    }
    notify.error("The alert didn't go up", {
      id: NOTICE,
      detail: String(e),
      action: { label: "Try again", run: () => void showAlert(text, look) },
    })
  }
}

export function removeAlert(): void {
  const { up } = useAlerts.getState()
  if (!up) return
  hold(null)
  send(null).then(
    () => notify.clear(NOTICE),
    (e: unknown) => {
      // One whose time ran out leaves the room's screen without being told.
      if (useAlerts.getState().up || isOver(up, Date.now())) return
      hold(up)
      notify.error("The alert is still on the screen", {
        id: NOTICE,
        detail: String(e),
        action: { label: "Try again", run: removeAlert },
      })
    },
  )
}

/** An alert waits behind Blank and while the main screen is off. Its time keeps running. */
function followScreen() {
  const { up } = useAlerts.getState()
  const hidden = alertBlocked() !== null
  if (!up || up.hidden === hidden) return
  const next = { ...up, hidden }
  useAlerts.setState({ up: next })
  send(next).catch((e: unknown) => {
    notify.error(hidden ? "The alert is still on the screen" : "The alert didn't come back", {
      id: NOTICE,
      detail: String(e),
      action: { label: "Remove alert", run: removeAlert },
    })
  })
}

/** This window loaded again while an alert was up: take it back, so it can still be removed. */
async function adopt() {
  const left = readAlert(await invoke("get_alert"))
  if (!left || useAlerts.getState().up) return
  hold(left)
  followScreen()
}

export function startAlerts(): () => void {
  void hydrateAlerts()
  adopt().catch((e: unknown) => console.error("[alerts] could not ask what is up", e))
  return all([
    useBroadcastStore.subscribe(followScreen),
    useOutputStore.subscribe(followScreen),
    () => clearTimeout(ending),
  ])
}
