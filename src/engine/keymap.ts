import { scheduleActions } from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useUiStore } from "@/stores/ui-store"
import { refocusAfterEdit } from "@/desks/focus"
import { desks } from "@/desks/store"
import { search } from "@/search/store"
import { island } from "./island"

/**
 * Operator keys, bound once on the main window.
 *
 *   ↑ / ↓          step the live item (same as PageUp / PageDown)
 *   ← / →          previous / next schedule item, into Preview
 *   Home / End     first / last slide of the live item
 *   Space, Enter   Take: Preview goes to Program
 *   Shift+Enter    show the verse or song on the island's heard card
 *   B              black the output
 *   ⌥1 to ⌥9       go to a desk
 *   ⌥E             edit the desk, or save the edit
 *   Esc            while editing a desk, drop the changes
 *   ?              shortcut sheet
 *   ⌘K / Ctrl+K    find a song, a verse, media or slides, from anywhere
 *
 * Fields, menus, lists, tabs, sliders, dialogs, the editor and the theme
 * designer keep their own keys. While a modal card shows, such as the tour or
 * the crash card, none of these keys run, wherever focus is. Space and Enter
 * on a button reached with Tab press the button and never Take. A button that only has focus because it was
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
/**
 * The tabbed control the last key went to, as Space or Enter that pressed it.
 * Any other key or a click clears it.
 */
let pressed: Element | null = null

/**
 * The control the operator pressed is going away, such as Reset or an Undo.
 * Put focus on `to`, a control that stays, so it does not drop to the page
 * where Space is Take. If they had tabbed to the control going away, `to`
 * keeps Space and Enter as well. Pass `from` when that control has already
 * gone and focus with it, as switchSpeech and chooseMic in first launch do
 * after flushSync. If `from` has gone, any tabbed control that has also gone
 * counts, such as another button on the same card. That includes one that
 * went on its own before a click in a webview that does not focus clicked
 * buttons, unless a pointerdown cleared it first.
 */
export function keepFocus(to: HTMLElement, from: Element | null = document.activeElement): void {
  const gone = tabbedTo !== null && !tabbedTo.isConnected && from !== null && !from.isConnected
  const held = tabbedTo !== null && (tabbedTo === from || gone)
  to.focus()
  if (held) tabbedTo = to
}

/**
 * Hand focus back to `to` after a keyboard action, such as Escape out of the
 * tour. It keeps Space and Enter as if the operator had tabbed to it, so the
 * next key presses the control they can see focused and never Takes.
 */
export function returnFocus(to: HTMLElement): void {
  to.focus()
  if (document.activeElement === to) tabbedTo = to
}

function onFocusIn(e: FocusEvent): void {
  tabbedTo = tabPending && e.target instanceof Element ? e.target : null
  tabPending = false
}

function onPointerDown(): void {
  tabPending = false
  pressed = null
  // A click means the operator moved on from a tabbed control that went
  // away, so Space Takes again. A tabbed control still there keeps its keys.
  if (tabbedTo !== null && !tabbedTo.isConnected) tabbedTo = null
}

function onKeyUp(e: KeyboardEvent): void {
  if (e.key === "Tab") tabPending = false
}

function onKeyDown(e: KeyboardEvent): void {
  const last = pressed
  pressed = null
  if (e.key === "Tab") tabPending = true
  // A focused widget (a menu trigger, say) already acted on this key.
  if (e.defaultPrevented) return
  if (document.querySelector('[aria-modal="true"]')) return
  const el = e.target instanceof Element ? e.target : null
  // The finder opens from a text field too. An open dialog keeps its own keys.
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === "KeyK") {
    if (el?.closest('[role="dialog"],[role="alertdialog"]')) return
    if (usePresentationStore.getState().isEditorOpen) return
    if (useBroadcastStore.getState().isDesignerOpen) return
    e.preventDefault()
    search.openFinder()
    return
  }
  const tag = el?.tagName
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
  if (el instanceof HTMLElement && el.isContentEditable) return
  if (el?.closest(OWNS_KEYS)) return
  if (usePresentationStore.getState().isEditorOpen) return
  if (useBroadcastStore.getState().isDesignerOpen) return

  // Desk keys match on key codes, since ⌥E types ´ and ⌥1 types ¡ on a Mac.
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    const digit = /^Digit([1-9])$/.exec(e.code)
    if (digit || e.code === "KeyE") {
      e.preventDefault()
      if (e.repeat) return
      if (digit) desks.switchToIndex(Number(digit[1]) - 1)
      else {
        desks.toggleEdit()
        refocusAfterEdit()
      }
      return
    }
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return

  if (e.key === "Escape" && desks.get().edit) {
    e.preventDefault()
    desks.cancelEdit()
    refocusAfterEdit()
    return
  }

  if (e.code === "Space" || e.key === "Enter") {
    // A button the operator tabbed to gets the key. Take must never fire as a
    // side effect of pressing it.
    const pressable = el?.closest(PRESSABLE)
    if (pressable && (pressable === tabbedTo || pressable.contains(tabbedTo))) {
      pressed = pressable
      return
    }
    e.preventDefault()
    // The control the last key pressed went away with that press and focus
    // dropped to the page. The operator was pressing that control, so this
    // one press does nothing rather than Take. The next one Takes. A tabbed
    // field that left with its dialog was not pressed, so Space Takes.
    if (last !== null && !last.isConnected && el === document.body) {
      tabbedTo = null
      return
    }
    if (e.repeat) return
    // Shift+Enter with nothing heard does nothing, so a stray press never takes.
    if (e.key === "Enter" && e.shiftKey) island.showHeard()
    else scheduleActions.commitLive()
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

  const step: Record<string, (() => void) | undefined> = {
    ArrowDown: scheduleActions.nextSlide,
    ArrowUp: scheduleActions.prevSlide,
    ArrowRight: scheduleActions.nextItem,
    ArrowLeft: scheduleActions.prevItem,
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
  window.addEventListener("keydown", onKeyDown)
  window.addEventListener("keyup", onKeyUp)
  window.addEventListener("contextmenu", onContextMenu)
  return () => {
    tabbedTo = null
    tabPending = false
    pressed = null
    window.removeEventListener("pointerdown", onPointerDown, true)
    window.removeEventListener("focusin", onFocusIn, true)
    window.removeEventListener("keydown", onKeyDown)
    window.removeEventListener("keyup", onKeyUp)
    window.removeEventListener("contextmenu", onContextMenu)
  }
}
