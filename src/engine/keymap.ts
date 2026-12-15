import { scheduleActions } from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useUiStore } from "@/stores/ui-store"
import { cancelDrag } from "@/desks/drag"
import { changeEdit, dropFocusOffDesk } from "@/desks/focus"
import { activeDesk, desks } from "@/desks/store"
import { library } from "@/search/library"
import { search } from "@/search/store"
import { actionFor } from "@/lib/hotkeys-live"
import type { ActionId } from "@/lib/hotkeys"
import { showTopHeard } from "./heard-today"
import { island } from "./island"
import { sermon } from "./sermon"

/**
 * Operator keys, bound once on the main window. These are the defaults. All
 * but Take and the desk digits can be changed in Settings > Shortcuts, and
 * the keymap reads the live keys, so every rule below follows the new key.
 *
 *   ← / →          previous / next part of the item in Preview
 *   ↑ / ↓          previous / next part on screen
 *   PageUp / PageDown  previous / next schedule item, into Preview
 *   Home / End     first / last part of the item on screen
 *
 * A part is a slide, a stanza, a page of a passage, or a verse of the chapter
 * a single verse opens into. Stepping stays inside its item and stops at
 * the ends.
 *   Space, Enter   Take: Preview goes to Program (fixed)
 *   Shift+Enter    show the verse or song on the island's heard card
 *   ⌥Enter / Alt+Enter  show the top row of Heard today
 *   B              blank every screen, or bring them back
 *   ⌥1 to ⌥9       go to a desk (fixed)
 *   ⌥S / Alt+S     start or end the sermon
 *   ⌥E             edit the desk, or save the edit
 *   Esc            while editing a desk: put back a dragged piece, else ask
 *                  before dropping the changes (none made ends the edit)
 *   ?              shortcut sheet
 *   ⌘K / Ctrl+K    find a hymn or song, from anywhere
 *   ⌘J / Ctrl+J    open the Bible, from anywhere
 *   ⌘L / Ctrl+L    open the Library on Slides, from anywhere
 *
 * Fields, menus, lists, tabs, sliders, dialogs, the editor and the theme
 * designer keep their own keys, except that ⌥1 to ⌥9 still go to a desk from
 * a field or a menu while no modal dialog is open. While a modal card shows,
 * such as the tour or the crash card, none of these keys run, wherever focus
 * is. Space and Enter on a button reached with Tab press the button and never
 * Take, but a key bound on them with Shift, such as Shift+Enter for Show,
 * always runs its action. A button that only has focus because
 * it was clicked does not keep the keys, so Space after a click still Takes.
 * When Space or Enter on a tabbed button takes it away and focus drops to the
 * page, the next Space or Enter does nothing. A dialog opened from the keyboard
 * gives the keys back to its opener when it closes, even after clicks inside
 * it or on its backdrop, or to the control focus lands on if the opener has
 * left the page. When a control goes away under the operator, keepFocus moves
 * focus to one that stays, and it keeps the keys if they had them. Held keys
 * don't repeat Take or the blank key. The finder, Bible and Library keys
 * work from a text field while they have ⌘ or Ctrl in them. No other key does, wherever the
 * operator has put it, so typing a B never blanks the screens. Shift does not
 * matter to a key that has no modifier, so ↓ with Shift held still steps.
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

/**
 * The dimmed backdrops behind dialogs and sheets. A press there is a press on
 * the dialog, not on the page under it.
 */
const BACKDROP = '[data-slot="dialog-overlay"],[data-slot="sheet-overlay"]'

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
 * next Space or Enter is eaten once. See onKeyDown.
 */
let keyPressed: Element | null = null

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

function isField(el: Element | null): boolean {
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
 * Whether focus dropped to the page because the control Tab last moved to
 * left it, with no click since. Work that finishes later, after the operator
 * may have tabbed on, reads this as well as what focusHoldsKeys said at the
 * start.
 */
export function tabbedAway(): boolean {
  const active = document.activeElement
  return (!active || active === document.body) && tabbedTo !== null && !tabbedTo.isConnected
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

function onKeyUp(e: KeyboardEvent): void {
  if (e.key === "Tab") tabPending = false
}

function onKeyDown(e: KeyboardEvent): void {
  pressed = null
  const last = keyPressed
  keyPressed = null
  if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey) tabPending = true
  // A focused widget (a menu trigger, say) already acted on this key.
  if (e.defaultPrevented) return
  if (document.querySelector('[aria-modal="true"]')) return
  const el = e.target instanceof Element ? e.target : null
  const action = actionFor(e)
  // The finder, the Bible and the Library open from a text field too, when
  // their key has ⌘ or Ctrl in it. An open dialog keeps its own keys.
  if (
    (action === "findSong" || action === "openBible" || action === "openLibrary") &&
    (e.metaKey || e.ctrlKey)
  ) {
    if (el?.closest('[role="dialog"],[role="alertdialog"]')) return
    if (usePresentationStore.getState().isEditorOpen) return
    if (useBroadcastStore.getState().isDesignerOpen) return
    e.preventDefault()
    if (action === "openLibrary") {
      if (!e.repeat) library.open("slides")
    } else openFinderKey(action)
    return
  }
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

  if (isField(el)) return
  if (el?.closest(OWNS_KEYS)) return

  // A key with a modifier is bound by what it does, not by what it types.
  if (action === "editDesk") {
    e.preventDefault()
    if (e.repeat) return
    changeEdit(desks.toggleEdit)
    return
  }
  if (action && (e.metaKey || e.ctrlKey || e.altKey)) {
    runPageAction(action, e)
    return
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return

  if (e.key === "Escape" && desks.get().edit) {
    e.preventDefault()
    // Esc in a drag puts the piece back. Otherwise it leaves, asking first
    // when there are changes.
    if (!cancelDrag()) changeEdit(desks.escapeEdit)
    return
  }

  // A key bound on Enter or Space, such as Shift+Enter for Show, runs its own
  // action and never Takes, even on a button reached with Tab, which would
  // otherwise press that button. Settings lets any action have such a key.
  if (action && (e.code === "Space" || e.key === "Enter")) {
    runPageAction(action, e)
    return
  }

  if (e.code === "Space" || e.key === "Enter") {
    // A button the operator tabbed to gets the key. Take must never fire as a
    // side effect of pressing it.
    const pressable = el?.closest(PRESSABLE)
    if (pressable && (pressable === tabbedTo || pressable.contains(tabbedTo))) {
      keyPressed = pressable
      return
    }
    if (el && el === kept) return
    e.preventDefault()
    // The control the last key pressed went away with that press and focus
    // dropped to the page. The operator was pressing that control, so this
    // one press does nothing rather than Take. The next one Takes. A tabbed
    // field that left with its dialog was not pressed, so Space Takes.
    if (last !== null && !last.isConnected && el === document.body) {
      tabbedTo = null
      return
    }
    if (!e.repeat) scheduleActions.commitLive()
    return
  }

  if (action) runPageAction(action, e)
}

/** The finder opens on songs and hymns, the Bible picker on the Bible. */
function openFinderKey(action: "findSong" | "openBible"): void {
  if (action === "findSong") search.openFinder({ scope: "songs" })
  else search.openPicker()
}

/**
 * What the keys that act on the page do. The caller has settled focus: none
 * of these runs from a field or a widget with its own keys.
 */
function runPageAction(action: ActionId, e: KeyboardEvent): void {
  const steps: Partial<Record<ActionId, () => void>> = {
    nextSlide: () => scheduleActions.previewAdvance(1),
    prevSlide: () => scheduleActions.previewAdvance(-1),
    nextItem: scheduleActions.nextItem,
    prevItem: scheduleActions.prevItem,
    firstSlide: scheduleActions.firstSlide,
    lastSlide: scheduleActions.lastSlide,
    liveNext: () => scheduleActions.liveAdvance(1),
    livePrev: () => scheduleActions.liveAdvance(-1),
  }
  const step = steps[action]
  if (step) {
    e.preventDefault()
    step()
    return
  }
  if (action === "findSong" || action === "openBible") {
    e.preventDefault()
    openFinderKey(action)
  } else if (action === "openLibrary") {
    e.preventDefault()
    if (!e.repeat) library.open("slides")
  } else if (action === "showHeard") {
    e.preventDefault()
    if (!e.repeat) island.showHeard()
  } else if (action === "showTopHeard") {
    e.preventDefault()
    if (!e.repeat) showTopHeard()
  } else if (action === "blank") {
    e.preventDefault()
    if (!e.repeat) useBroadcastStore.getState().toggleBlack()
  } else if (action === "sermon") {
    e.preventDefault()
    if (!e.repeat) sermon.toggle()
  } else if (action === "help") {
    e.preventDefault()
    useUiStore.getState().toggleHelp()
  }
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
    kept = null
    pressed = null
    keyPressed = null
    homeLost = false
    keyboardHomes.clear()
    window.removeEventListener("pointerdown", onPointerDown, true)
    window.removeEventListener("focusin", onFocusIn, true)
    window.removeEventListener("blur", onWindowBlur)
    window.removeEventListener("keydown", onKeyDown)
    window.removeEventListener("keyup", onKeyUp)
    window.removeEventListener("contextmenu", onContextMenu)
  }
}
