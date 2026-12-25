/**
 * One way out for the Studio's Done and for closing Hark's main window. Both
 * write the latest deck and the schedule to disk first, and ask before leaving
 * work that did not reach the disk.
 *
 * Only this file may listen for the main window's close. Tauri destroys the
 * window after each handler that did not stop its own event, so a second
 * handler would close Hark before this one has saved and asked.
 */
import { invoke } from "@tauri-apps/api/core"
import type { Window } from "@tauri-apps/api/window"
import { ask } from "@tauri-apps/plugin-dialog"
import { notWritten, saveLatest } from "@/lib/save-latest"
import { flushDesks } from "@/desks/store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useBroadcastStore } from "@/stores"
import { isDirty as sceneThemeDirty } from "./theme/actions"
import { isDirty as presThemeDirty } from "./pres-theme/actions"

/** True while a Scripture, Song or Presentation theme Studio holds changes that are not saved. */
function themeDraftUnsaved(): boolean {
  const ps = usePresentationStore.getState()
  if (ps.themeEditingId !== null) return presThemeDirty()
  const bs = useBroadcastStore.getState()
  return (
    bs.isDesignerOpen &&
    bs.designerTab !== "presentation" &&
    bs.designerTab !== "summary" &&
    sceneThemeDirty()
  )
}

/** What a leave should ask about. A quit doesn't ask about a library that never loaded. */
function lost(what: keyof typeof ASK_ENDING) {
  const { library, schedule, unloaded } = notWritten()
  return { library: library && !(what === "quit" && unloaded), schedule }
}

/** What did not reach the disk, in the words the question uses. */
function failedWhat(what: keyof typeof ASK_ENDING): string {
  const { library, schedule } = lost(what)
  const subject =
    library && schedule
      ? "this deck and the schedule"
      : schedule && !library
        ? "the schedule"
        : "this deck"
  return what === "studio" ? subject : subject.replace("this deck", "your latest deck changes")
}

const ASK_ENDING = {
  studio: {
    ending:
      "If you close the Studio, your changes stay in Hark until it quits, but they are not saved.",
    okLabel: "Close anyway",
  },
  quit: {
    ending: "If you quit now, your latest changes are lost.",
    okLabel: "Quit without saving",
  },
} as const

/**
 * Ask whether to leave after the save failed. Resolves true to leave. If the
 * question itself can't be shown, leaving goes ahead so a broken dialog can't
 * trap the operator.
 */
async function askLeave(what: keyof typeof ASK_ENDING): Promise<boolean> {
  try {
    const { ending, okLabel } = ASK_ENDING[what]
    const { schedule, library } = lost(what)
    return await ask(`Hark couldn't write ${failedWhat(what)} to disk. ${ending}`, {
      title: schedule && !library ? "The schedule didn't save" : "The deck didn't save",
      kind: "warning",
      okLabel,
      cancelLabel: what === "quit" ? "Don't quit" : "Keep editing",
    })
  } catch (err) {
    console.error("[save] could not ask before leaving", err)
    return true
  }
}

/**
 * Save the latest deck. When that fails, ask whether to leave anyway.
 * Resolves true when it is fine to leave.
 */
export async function saveBeforeLeaving(what: keyof typeof ASK_ENDING): Promise<boolean> {
  return (await saveLatest()) || askLeave(what)
}

/** How long a close waits on the write before it offers to quit without saving. */
export const SAVE_STALL_MS = 5000

/** Ask whether to stop waiting on a slow write. Resolves true to quit now. */
async function askQuitWhileSaving(): Promise<boolean> {
  try {
    return await ask(
      "Hark is still writing your latest changes to disk. If you quit now, they may be lost.",
      {
        title: "Quit without saving?",
        kind: "warning",
        okLabel: "Quit without saving",
        cancelLabel: "Wait",
      },
    )
  } catch (err) {
    console.error("[save] could not ask while saving", err)
    return true
  }
}

/**
 * Save for a quit. When the write is still running after SAVE_STALL_MS, ask
 * once whether to quit without it. Resolves true when the window may close.
 */
async function saveForQuit(): Promise<boolean> {
  const saving = saveLatest()
  let timer: ReturnType<typeof setTimeout> | undefined
  const stalled = new Promise<"stalled">((resolve) => {
    timer = setTimeout(() => resolve("stalled"), SAVE_STALL_MS)
  })
  let saved = await Promise.race([saving, stalled]).finally(() => clearTimeout(timer))
  // Quit leaves now. Wait keeps waiting on the write, as does no answer yet.
  if (saved === "stalled") {
    saved = await Promise.race([saving, askQuitWhileSaving().then((quit) => quit || saving)])
  }
  const { library, schedule } = lost("quit")
  if (!saved && (library || schedule)) return askLeave("quit")
  return !themeDraftUnsaved() || askQuitWithThemeDraft()
}

/** Ask whether to quit with a theme draft that was never saved. Resolves true to quit. */
async function askQuitWithThemeDraft(): Promise<boolean> {
  try {
    return await ask(
      "A theme in the Studio has changes you haven't saved. If you quit now, they are lost.",
      {
        title: "The theme didn't save",
        kind: "warning",
        okLabel: "Quit without saving",
        cancelLabel: "Don't quit",
      },
    )
  } catch (err) {
    console.error("[save] could not ask about the theme draft", err)
    return true
  }
}

/** The longest a close waits on the desks, so a stuck disk never holds the window open. */
const CLOSE_WAIT_MS = 2000

/** Save the desks for a quit. A failed save says so in the island and doesn't hold the close. */
async function saveDesks(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<void>((resolve) => (timer = setTimeout(resolve, CLOSE_WAIT_MS)))
  try {
    await Promise.race([flushDesks(), waited])
  } catch (err) {
    console.error("[save] could not save the desks", err)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Save before the main window closes. Tauri waits for the handler and closes
 * the window unless it calls preventDefault. A handler that throws would
 * leave the window open, so errors are caught and the window closes. A close
 * requested again while the write runs is stopped, so the window stays until
 * the write lands. A write that stalls asks once whether to quit without it,
 * so it can't hold the window open.
 *
 * Hark ends a few seconds after a close is asked for unless it hears that the
 * page has it (src-tauri/src/quit.rs), so say that first.
 */
export function saveOnClose(win: Pick<Window, "onCloseRequested">): Promise<() => void> {
  let saving = false
  return win.onCloseRequested(async (event) => {
    invoke("close_heard").catch((e: unknown) =>
      console.warn("[save] could not answer the close", e),
    )
    if (saving) {
      event.preventDefault()
      return
    }
    saving = true
    const desks = saveDesks()
    try {
      if (!(await saveForQuit())) event.preventDefault()
    } catch (err) {
      console.error("[save] close handler failed", err)
    }
    await desks
    saving = false
  })
}
