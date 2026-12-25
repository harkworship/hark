/**
 * Who Space and Enter belong to: the control the operator tabbed to, or Take.
 * The rules an operator sees are written at the top of `keymap.ts`.
 */

import type { KeyboardEvent as ReactKeyboardEvent } from "react"
import { actionFor } from "@/lib/hotkeys-live"
import { isTab } from "@/lib/keys"

/** Widgets that handle their own keys: menus, lists, tabs, sliders and open dialogs. */
export const OWNS_KEYS =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="menubar"],[role="listbox"],[role="tablist"],[role="slider"],[role="radiogroup"],[role="combobox"],[role="grid"],[role="tree"]'

/**
 * The dimmed backdrops behind dialogs and sheets. A press there is a press on
 * the dialog, not on the page under it.
 */
const BACKDROP = '[data-slot="dialog-overlay"],[data-slot="sheet-overlay"]'

/**
 * A modal dialog is open. Only modal ones draw an overlay. A key can come from
 * outside it: its menus portal out, and focus can drop to the page.
 */
export const MODAL_OPEN =
  '[aria-modal="true"],[data-slot="dialog-overlay"][data-state="open"],[data-slot="sheet-overlay"][data-state="open"]'

/** Controls that Space and Enter activate. */
const PRESSABLE =
  'button,a[href],summary,[role="button"],[role="link"],[role="checkbox"],[role="switch"],[role="menuitem"],[role="option"],[role="tab"]'

/**
 * The element Tab last moved focus to. It keeps Space and Enter, as does a
 * keyboard home that focus comes back to. Focus left on a button by a click,
 * or put back on a trigger when a dialog it opened on a click closes, goes to
 * Take instead.
 */
let tabbedTo: Element | null = null
let tabPending = false
/**
 * Where keepFocus put focus for the operator. Like a control Tab moved to, it
 * keeps Space and Enter, even when it is not a button, such as a heading.
 */
let kept: Element | null = null
/**
 * Controls on the page, outside widgets that own their keys, that had the keys
 * when something else took focus without Tab or a pointer, as a dialog does
 * when a key opens it. When focus comes back to one, it gets Space and Enter
 * again. A pointer press on the page clears them. A press inside a dialog or
 * another widget that owns its keys keeps them, as does a press on a dialog's
 * backdrop or on the page while a modal list or menu is open.
 */
const keyboardHomes = new Set<Element>()
/**
 * A keyboard home left the page, so focus can't come back to it. The next
 * control outside a key-owning widget that focus lands on gets the keys in
 * its place, as the gear does when Settings closes after its opener went.
 */
let homeLost = false
/**
 * What a pointer pressed, while focus has not moved since. Where focus lands
 * next was the pointer's doing, so it does not get the keys. A press that
 * leaves focus where it was, on a scrollbar say, takes nothing away. Once the
 * pressed element leaves the page, as a dialog's close button does, the press
 * is over and the next focus move is not its doing.
 */
let pressed: Element | null = null
/**
 * The tabbed control the last key went to, as Space or Enter that pressed it.
 * Any other key or a click clears it. If it went away with that press, the
 * next Space or Enter is eaten once. See `noteKey`.
 */
let keyPressed: Element | null = null
/** The slider a pointer is dragging, unless the keyboard had already put focus on it. */
let dragged: HTMLElement | null = null

/**
 * Whether focus put back on `el` gives it Space and Enter, because it had the
 * keys when a widget took focus from it. A trigger opened with a pointer is
 * not one, so focus put back on it would keep the keys from Take.
 */
export function isKeyboardHome(el: Element): boolean {
  return keyboardHomes.has(el)
}

/**
 * Handlers for a select on the page. Radix puts focus back on the trigger as
 * the list closes, and a focused trigger keeps Space and Enter for its list.
 * After a pick with the mouse focus stays on the page instead, where Space
 * takes. After a pick from the keys focus goes back to the trigger as before.
 */
export function pickFocus() {
  let byPointer = false
  const pointer = () => void (byPointer = true)
  const keys = () => void (byPointer = false)
  return {
    trigger: { onPointerDown: pointer },
    content: {
      onPointerUp: pointer,
      onKeyDown: keys,
      onCloseAutoFocus: (e: Event) => {
        if (byPointer) e.preventDefault()
      },
    },
  }
}

export function isField(el: Element | null): boolean {
  const tag = el?.tagName
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (el instanceof HTMLElement && el.isContentEditable)
  )
}

/**
 * Whether Space and Enter belong to the focused element now: Tab or keepFocus
 * put it there, or it is a field the operator is typing in. Read it before the
 * focused control goes away, and hand the answer to keepFocus.
 */
export function focusHoldsKeys(): boolean {
  const active = document.activeElement
  if (!active || active === document.body) return false
  return active === tabbedTo || active === kept || isField(active)
}

/**
 * The control the operator pressed is going away, such as Reset, an Undo or a
 * field that closes. Put focus on `to`, which stays, so it does not drop to
 * the page where Space is Take. If the keys were theirs where focus was, as
 * after Tab or while typing, `to` keeps Space and Enter as well.
 */
export function keepFocus(to: HTMLElement, held = focusHoldsKeys(), options?: FocusOptions): void {
  to.focus(options)
  if (!held || document.activeElement !== to) return
  tabbedTo = to
  kept = to
}

function onFocusIn(e: FocusEvent): void {
  const target = e.target instanceof Element ? e.target : null
  if (target !== kept) kept = null
  const onPage = !!target && !target.closest(OWNS_KEYS)
  for (const home of keyboardHomes) {
    if (home.isConnected) continue
    keyboardHomes.delete(home)
    homeLost = true
  }
  if (tabPending) {
    tabbedTo = target
    if (onPage) homeLost = false
  } else if (target && target === tabbedTo) {
    // Focus came back to where it was, as when the window is focused again.
  } else if (target && keyboardHomes.delete(target)) {
    tabbedTo = target
    homeLost = false
  } else if (pressed?.isConnected) {
    tabbedTo = null
    if (onPage) homeLost = false
  } else {
    if (tabbedTo && tabbedTo !== target && tabbedTo.isConnected && !tabbedTo.closest(OWNS_KEYS)) {
      keyboardHomes.add(tabbedTo)
    }
    tabbedTo = homeLost && onPage ? target : null
    if (onPage) homeLost = false
  }
  tabPending = false
  pressed = null
}

function onWindowBlur(e: FocusEvent): void {
  // Only the window losing focus counts, not an element blurring.
  if (e.target instanceof Node) return
  // The Tab keyup may never reach us once the window is gone. Focus coming
  // back to the same element keeps its keys through onFocusIn.
  tabPending = false
}

function onPointerDown(e: PointerEvent): void {
  const target = e.target instanceof Element ? e.target : null
  tabPending = false
  // A press with the pointer is not the keyboard's, even on the control
  // keepFocus put focus on, so that control gives Space and Enter back to Take.
  kept = null
  pressed = target
  keyPressed = null
  dragged =
    target instanceof HTMLInputElement &&
    target.type === "range" &&
    target !== document.activeElement
      ? target
      : null
  // A click means the operator moved on from a tabbed control that went away,
  // so Space Takes again. A tabbed control still there keeps its keys.
  if (tabbedTo !== null && !tabbedTo.isConnected) tabbedTo = null
  // A press on the control that had the keys takes them from it.
  if (
    target &&
    tabbedTo &&
    (tabbedTo.contains(target) || target.closest(PRESSABLE)?.contains(tabbedTo))
  ) {
    tabbedTo = null
  }
  // While a modal dialog, list or menu is open the page under it takes no
  // presses. A press lands on the backdrop or the inert page and counts as a
  // press inside that widget.
  if (target?.closest(OWNS_KEYS) || target?.closest(BACKDROP)) return
  if (document.body.style.pointerEvents === "none") return
  homeLost = false
  keyboardHomes.clear()
}

/**
 * A slider let go after a drag gives focus back to the page. It counts as a
 * field, so it would keep Take, Blank and the arrows from the room.
 */
function onPointerEnd(): void {
  dragged?.blur()
  dragged = null
}

function onKeyUp(e: KeyboardEvent): void {
  if (isTab(e)) tabPending = false
}

/**
 * WebKit looks for where Shift+Tab goes from the spot last clicked. When that
 * was the words or the icon inside a control, it finds the same control again,
 * however often it's pressed. Focus put back on the control makes it look from
 * there. It runs before the control hears the key: a radio notes there that
 * Shift+Tab is leaving its group, and losing focus after that would undo it.
 */
function lookFromControl(e: KeyboardEvent): void {
  if (!isTab(e) || !e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || el === document.body || !el.firstElementChild) return
  if (focusHoldsKeys()) return
  el.blur()
  el.focus({ preventScroll: true })
}

/**
 * Note a key press as it arrives. Returns the control the key before it
 * pressed, or null, so the caller can tell a control that went away with it.
 */
export function noteKey(e: KeyboardEvent): Element | null {
  pressed = null
  const last = keyPressed
  keyPressed = null
  if (isTab(e) && !e.altKey && !e.ctrlKey && !e.metaKey) {
    tabPending = true
  }
  return last
}

/**
 * Whether Space or Enter on `el` is for a control there rather than Take: a
 * button the operator tabbed to, or where keepFocus put focus.
 */
export function keyGoesTo(el: Element | null): boolean {
  const pressable = el?.closest(PRESSABLE)
  if (pressable && (pressable === tabbedTo || pressable.contains(tabbedTo))) {
    keyPressed = pressable
    return true
  }
  return el !== null && el === kept
}

/**
 * Enter and Space on a row that isn't a button, once the operator has reached
 * it with the keyboard. The press stops at the row, so Take never runs with
 * it. After a click on the row both keys still Take, as after a click on a
 * button. A key bound to something else, such as Shift+Enter, is the page's.
 */
export function pressesRow(e: ReactKeyboardEvent<HTMLElement>): boolean {
  if (e.target !== e.currentTarget || !focusHoldsKeys()) return false
  if ((e.key !== "Enter" && e.key !== " ") || actionFor(e.nativeEvent)) return false
  e.preventDefault()
  return !e.repeat
}

/** Whether the keyboard is on `row`: it has focus in there, or had it when a menu or dialog opened. */
function keyboardOn(row: HTMLElement): boolean {
  if (row.contains(document.activeElement)) return focusHoldsKeys()
  return [...keyboardHomes].some((home) => row.contains(home))
}

const rowBeside = (row: HTMLElement) => row.nextElementSibling ?? row.previousElementSibling

/**
 * Call before `row` is removed. If the keyboard is on it, focus moves to the
 * row after it, or before it, rather than drop to the page where Space is Take.
 */
export function stepOff(row: HTMLElement): void {
  const next = rowBeside(row)
  if (next instanceof HTMLElement && keyboardOn(row)) keepFocus(next, true)
}

/**
 * The same for a row a question is asked about before it goes. Call it before
 * the question opens, and what it returns once the question has closed. It
 * puts focus back on the row, or beside it when it has `gone`.
 */
export function wayBack(row: HTMLElement): (gone: boolean) => void {
  const held = keyboardOn(row)
  const beside = rowBeside(row)
  return (gone) => {
    const to = gone ? beside : row
    if (held && to instanceof HTMLElement) keepFocus(to, true)
  }
}

/** The tabbed control went away and its one eaten key is spent, so the next Space Takes. */
export function forgetTabbed(): void {
  tabbedTo = null
}

/** Follow focus and presses in the main window. Returns the stop. */
export function watchKeyFocus(): () => void {
  window.addEventListener("pointerdown", onPointerDown, true)
  window.addEventListener("pointerup", onPointerEnd, true)
  window.addEventListener("pointercancel", onPointerEnd, true)
  window.addEventListener("focusin", onFocusIn, true)
  window.addEventListener("blur", onWindowBlur)
  window.addEventListener("keyup", onKeyUp)
  window.addEventListener("keydown", lookFromControl, true)
  return () => {
    tabbedTo = null
    tabPending = false
    kept = null
    pressed = null
    keyPressed = null
    dragged = null
    homeLost = false
    keyboardHomes.clear()
    window.removeEventListener("pointerdown", onPointerDown, true)
    window.removeEventListener("pointerup", onPointerEnd, true)
    window.removeEventListener("pointercancel", onPointerEnd, true)
    window.removeEventListener("focusin", onFocusIn, true)
    window.removeEventListener("blur", onWindowBlur)
    window.removeEventListener("keyup", onKeyUp)
    window.removeEventListener("keydown", lookFromControl, true)
  }
}
