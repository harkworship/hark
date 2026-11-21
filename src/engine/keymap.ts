import { scheduleActions } from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useUiStore } from "@/stores/ui-store"

/**
 * Operator keys, bound once on the main window.
 *
 *   ↑ / ↓          step the live item (same as PageUp / PageDown)
 *   ← / →          previous / next schedule item, into Preview
 *   Home / End     first / last slide of the live item
 *   Space, Enter   Take: Preview goes to Program
 *   B              black the output
 *   ?              shortcut sheet
 *
 * Typing in a field, the editor and the theme designer all keep their own keys.
 */
function onKeyDown(e: KeyboardEvent): void {
  const el = e.target as HTMLElement | null
  const tag = el?.tagName
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) return
  if (usePresentationStore.getState().isEditorOpen) return
  if (useBroadcastStore.getState().isDesignerOpen) return
  if (e.metaKey || e.ctrlKey || e.altKey) return

  if (e.code === "Space" || e.key === "Enter") {
    e.preventDefault()
    scheduleActions.commitLive()
    return
  }

  if (e.code === "KeyB") {
    e.preventDefault()
    useBroadcastStore.getState().toggleBlack()
    return
  }

  // Some webviews report "/" on keydown even with Shift held.
  if (e.key === "?" || (e.shiftKey && e.code === "Slash")) {
    e.preventDefault()
    useUiStore.getState().toggleHelp()
    return
  }

  // The search panel uses the arrows for its own verse navigation.
  const inSearch = !!el?.closest?.('[data-slot="search-panel"]')
  const step: Record<string, (() => void) | undefined> = {
    ArrowDown: inSearch ? undefined : scheduleActions.nextSlide,
    ArrowUp: inSearch ? undefined : scheduleActions.prevSlide,
    ArrowRight: inSearch ? undefined : scheduleActions.nextItem,
    ArrowLeft: inSearch ? undefined : scheduleActions.prevItem,
    Home: scheduleActions.firstSlide,
    End: scheduleActions.lastSlide,
    PageDown: () => scheduleActions.liveAdvance(1),
    PageUp: () => scheduleActions.liveAdvance(-1),
  }
  const run = step[e.key]
  if (!run) return
  e.preventDefault()
  run()
}

/** Desktop app: no browser context menu, except in text fields so copy and paste work. */
function onContextMenu(e: MouseEvent): void {
  const t = e.target as HTMLElement | null
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return
  e.preventDefault()
}

export function startKeymap(): () => void {
  window.addEventListener("keydown", onKeyDown)
  window.addEventListener("contextmenu", onContextMenu)
  return () => {
    window.removeEventListener("keydown", onKeyDown)
    window.removeEventListener("contextmenu", onContextMenu)
  }
}
