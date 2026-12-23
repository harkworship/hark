/**
 * One way out for the Studio's Done and for closing Hark's main window. Both
 * write the latest deck and the schedule to disk first and ask before leaving work that did
 * not reach the disk.
 */
import { invoke } from "@tauri-apps/api/core"
import type { Window } from "@tauri-apps/api/window"
import { ask } from "@tauri-apps/plugin-dialog"
import { flushPresentations, usePresentationStore } from "@/stores/presentation-store"
import { flushSchedule, useScheduleStore } from "@/stores/schedule-store"
import { flushNdi } from "@/stores/ndi-store"
import { flushSettings } from "@/stores/settings-store"
import { flushSermonSummary } from "@/stores/sermon-summary-persist"
import { useBroadcastStore } from "@/stores"
import { isDirty as sceneThemeDirty } from "@/components/studio/theme/actions"
import { isDirty as presThemeDirty } from "@/components/studio/pres-theme/actions"

/**
 * Fields such as the deck name commit when they lose focus. Blur the focused
 * one, so an edit still in it is in the deck before the write.
 */
function commitFocusedField(): void {
  const el = globalThis.document?.activeElement as HTMLElement | null | undefined
  if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) {
    el.blur()
  }
}

/** What the last save could not write: the deck library, the schedule, or both. */
let failed = { library: false, schedule: false }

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

/** The save running now. Done and a quit that overlap share it. */
let saving: Promise<boolean> | null = null

/**
 * Write the open deck, the library, the schedule and the sermon summary
 * draft, and go round again while edits land during the write. Resolves true
 * once nothing is newer than the disk, and false when a write fails. A field
 * can be typed in while the write runs, so it is committed again before the
 * check. A call while a save runs joins it, so two callers never publish the
 * same draft over each other.
 */
export function saveLatest(): Promise<boolean> {
  saving ??= saveLoop().finally(() => (saving = null))
  return saving
}

async function saveLoop(): Promise<boolean> {
  commitFocusedField()
  let published: unknown = null
  for (;;) {
    const s = usePresentationStore.getState()
    const draft = s.isEditorOpen ? s.draft : null
    // Each draft revision goes into the library once.
    if (draft && draft !== published) {
      s.saveEditor()
      published = draft
    }
    const items = usePresentationStore.getState().items
    const rows = useScheduleStore.getState().items
    // The summary draft, the settings and the NDI outputs are written too. A
    // failed write tells the operator itself, and it does not hold the close
    // back like a deck does.
    const [library, schedule] = await Promise.all([
      flushPresentations(),
      flushSchedule(),
      flushSermonSummary(),
      flushSettings(),
      flushNdi(),
    ])
    failed = { library: !library, schedule: !schedule }
    if (!library || !schedule) return false
    commitFocusedField()
    const now = usePresentationStore.getState()
    if (
      (now.isEditorOpen ? now.draft : null) === draft &&
      now.items === items &&
      useScheduleStore.getState().items === rows
    )
      return true
  }
}

/** What did not reach the disk, in the words the question uses. */
function failedWhat(what: keyof typeof ASK_ENDING): string {
  const { library, schedule } = failed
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
    ending: "If you quit now, they are lost.",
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
    const { schedule, library } = failed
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
      "Hark is still writing your latest deck changes to disk. If you quit now, they may be lost.",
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
  if (!saved) return askLeave("quit")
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

/**
 * Save before the main window closes. Tauri waits for the handler and closes
 * the window unless it calls preventDefault. A handler that throws would
 * leave the window open, so errors are caught and the window closes. A close
 * requested again while the write runs is stopped, so the window stays until
 * the write lands. A write that stalls asks once whether to quit without it,
 * so it can't hold the window open.
 *
 * Quit from the macOS menu ends Hark after a few seconds unless it hears that
 * the page has the close (src-tauri/src/quit.rs), so say that first.
 */
export function saveOnClose(win: Pick<Window, "onCloseRequested">): Promise<() => void> {
  let saving = false
  return win.onCloseRequested(async (event) => {
    invoke("close_heard").catch((e: unknown) => console.warn("[save] could not answer Quit", e))
    if (saving) {
      event.preventDefault()
      return
    }
    saving = true
    try {
      if (!(await saveForQuit())) event.preventDefault()
    } catch (err) {
      console.error("[save] close handler failed", err)
    } finally {
      saving = false
    }
  })
}
