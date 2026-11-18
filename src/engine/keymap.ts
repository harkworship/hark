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
 * Fields, menus, lists, tabs, sliders, dialogs, the editor and the theme
 * designer keep their own keys. Space and Enter on a button reached with Tab
 * press the button and never Take. A button that only has focus because it was
 * clicked does not keep the keys, so Space after a click still Takes. Held keys
 * don't repeat Take or Black.
 */
/** Widgets that handle their own keys: menus, lists, tabs, sliders and open dialogs. */
const OWNS_KEYS =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="menubar"],[role="listbox"],[role="tablist"],[role="slider"],[role="radiogroup"],[role="combobox"],[role="grid"],[role="tree"]'

/** Controls that Space and Enter activate. */
const PRESSABLE =
  'button,a[href],summary,[role="button"],[role="link"],[role="checkbox"],[role="switch"],[role="menuitem"],[role="option"],[role="tab"]'

/**
 * The element Tab last moved focus to. Only that element keeps Space and
 * Enter. Focus left on a button by a click, or put back on a trigger when a
 * dialog closes, goes to Take instead.
 */
let tabbedTo: Element | null = null
let tabPending = false
/** The window lost focus. Coming back fires focusin on the same element again. */
let away = false

function onFocusIn(e: FocusEvent): void {
  if (away) {
    away = false
    if (e.target === tabbedTo) return
  }
  tabbedTo = tabPending && e.target instanceof Element ? e.target : null
  tabPending = false
}

function onWindowBlur(e: FocusEvent): void {
  // Only the window losing focus counts, not an element blurring.
  if (e.target instanceof Node) return
  away = true
  // The Tab keyup may never reach us once the window is gone.
  tabPending = false
}

function onPointerDown(): void {
  tabPending = false
  away = false
  // A click on the control Tab already reached moves no focus, so no focusin clears it.
  tabbedTo = null
}

function onKeyUp(e: KeyboardEvent): void {
  if (e.key === "Tab") tabPending = false
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey) tabPending = true
  // A focused widget (a menu trigger, say) already acted on this key.
  if (e.defaultPrevented) return
  const el = e.target instanceof Element ? e.target : null
  const tag = el?.tagName
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
  if (el instanceof HTMLElement && el.isContentEditable) return
  if (el?.closest(OWNS_KEYS)) return
  if (usePresentationStore.getState().isEditorOpen) return
  if (useBroadcastStore.getState().isDesignerOpen) return
  if (e.metaKey || e.ctrlKey || e.altKey) return

  if (e.code === "Space" || e.key === "Enter") {
    // A button the operator tabbed to gets the key. Take must never fire as a
    // side effect of pressing it.
    const pressable = el?.closest(PRESSABLE)
    if (pressable && (pressable === tabbedTo || pressable.contains(tabbedTo))) return
    e.preventDefault()
    if (!e.repeat) scheduleActions.commitLive()
    return
  }

  if (e.code === "KeyB") {
    e.preventDefault()
    if (!e.repeat) useBroadcastStore.getState().toggleBlack()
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
  window.addEventListener("pointerdown", onPointerDown, true)
  window.addEventListener("focusin", onFocusIn, true)
  window.addEventListener("blur", onWindowBlur)
  window.addEventListener("keydown", onKeyDown)
  window.addEventListener("keyup", onKeyUp)
  window.addEventListener("contextmenu", onContextMenu)
  return () => {
    tabbedTo = null
    tabPending = false
    away = false
    window.removeEventListener("pointerdown", onPointerDown, true)
    window.removeEventListener("focusin", onFocusIn, true)
    window.removeEventListener("blur", onWindowBlur)
    window.removeEventListener("keydown", onKeyDown)
    window.removeEventListener("keyup", onKeyUp)
    window.removeEventListener("contextmenu", onContextMenu)
  }
}
