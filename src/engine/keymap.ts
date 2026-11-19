import { scheduleActions } from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useUiStore } from "@/stores/ui-store"
import { changeEdit, dropFocusOffDesk } from "@/desks/focus"
import { activeDesk, desks } from "@/desks/store"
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
 *
 * Fields, menus, lists, tabs, sliders, dialogs, the editor and the theme
 * designer keep their own keys, except that ⌥1 to ⌥9 still go to a desk from
 * a field or a menu while no modal dialog is open. Space and Enter on a button
 * reached with Tab press the button and never Take. A button that only has focus because it was
 * clicked does not keep the keys, so Space after a click still Takes. When a
 * control goes away under the operator, keepFocus moves focus to one that
 * stays, and it keeps the keys if they had them. Held keys don't repeat Take
 * or Black.
 */
/** Open dialogs and popovers. */
const DIALOGS = '[role="dialog"],[role="alertdialog"]'

/**
 * A modal dialog is open. Only modal ones draw an overlay. Its menus portal
 * out of it, so a key from one of those has no dialog among its ancestors.
 */
const MODAL_OPEN =
  '[data-slot="dialog-overlay"][data-state="open"],[data-slot="sheet-overlay"][data-state="open"]'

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
 * Whether Space and Enter belong to the focused control now, because Tab or
 * keepFocus put it there. Read it before that control goes away, and hand the
 * answer to keepFocus.
 */
export function focusHoldsKeys(): boolean {
  const active = document.activeElement
  return !!active && active !== document.body && active === tabbedTo
}

/**
 * The control the operator pressed is going away. Put focus on `to`, which
 * stays, so it does not drop to the page where Space is Take. If the keys
 * were theirs where focus was, `to` keeps Space and Enter as well.
 */
export function keepFocus(to: HTMLElement, held = focusHoldsKeys()): void {
  to.focus()
  if (held && document.activeElement === to) tabbedTo = to
}

function onFocusIn(e: FocusEvent): void {
  tabbedTo = tabPending && e.target instanceof Element ? e.target : null
  tabPending = false
}

// A press with the pointer is not the keyboard's, even on the control Tab put
// focus on, so that control gives Space and Enter back to Take.
function onPointerDown(): void {
  tabPending = false
  tabbedTo = null
}

function onKeyUp(e: KeyboardEvent): void {
  if (e.key === "Tab") tabPending = false
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.key === "Tab") tabPending = true
  // A focused widget (a menu trigger, say) already acted on this key.
  if (e.defaultPrevented) return
  const el = e.target instanceof Element ? e.target : null
  if (usePresentationStore.getState().isEditorOpen) return
  if (useBroadcastStore.getState().isDesignerOpen) return

  // Desk keys match on key codes, since ⌥E types ´ and ⌥1 types ¡ on a Mac.
  const alt = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey
  // ⌥1 to ⌥9 work from a text field too: going to a desk matters more to an
  // operator than typing ¡ or ™ there. Not from an open dialog, or while a
  // modal one is open. A field whose piece is not on the new desk loses focus,
  // so Space and B reach Take and Black.
  const digit = alt ? /^Digit([1-9])$/.exec(e.code) : null
  if (digit && !el?.closest(DIALOGS) && !document.querySelector(MODAL_OPEN)) {
    e.preventDefault()
    if (e.repeat) return
    desks.switchToIndex(Number(digit[1]) - 1)
    dropFocusOffDesk(activeDesk(desks.get()).pieces)
    return
  }

  const tag = el?.tagName
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
  if (el instanceof HTMLElement && el.isContentEditable) return
  if (el?.closest(OWNS_KEYS)) return

  if (alt && e.code === "KeyE") {
    e.preventDefault()
    if (e.repeat) return
    changeEdit(desks.toggleEdit)
    return
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return

  if (e.key === "Escape" && desks.get().edit) {
    e.preventDefault()
    changeEdit(desks.cancelEdit)
    return
  }

  if (e.code === "Space" || e.key === "Enter") {
    // A button the operator tabbed to gets the key. Take must never fire as a
    // side effect of pressing it.
    const pressable = el?.closest(PRESSABLE)
    if (pressable && (pressable === tabbedTo || pressable.contains(tabbedTo))) return
    e.preventDefault()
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
  window.addEventListener("keydown", onKeyDown)
  window.addEventListener("keyup", onKeyUp)
  window.addEventListener("contextmenu", onContextMenu)
  return () => {
    tabbedTo = null
    tabPending = false
    window.removeEventListener("pointerdown", onPointerDown, true)
    window.removeEventListener("focusin", onFocusIn, true)
    window.removeEventListener("keydown", onKeyDown)
    window.removeEventListener("keyup", onKeyUp)
    window.removeEventListener("contextmenu", onContextMenu)
  }
}
