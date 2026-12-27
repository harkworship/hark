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
import { isLetterKey } from "@/lib/keys"
import { removeAlert } from "./alert"
import { showTopHeard } from "./heard-today"
import { island } from "./island"
import {
  forgetTabbed,
  isField,
  keyGoesTo,
  MODAL_OPEN,
  noteKey,
  OWNS_KEYS,
  watchKeyFocus,
} from "./key-focus"
import { startKeySteps, stepOnKey } from "./key-steps"
import { isTyping, overtaken, watchStrayKeys } from "./stray-keys"
import { sermon } from "./sermon"

/** Open dialogs and popovers. */
const DIALOGS = '[role="dialog"],[role="alertdialog"]'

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
 * the ends. A held key steps as fast as Hark draws, and stops when it is let go.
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
 * a field or a menu. While a modal dialog or card shows, such as the Library,
 * the tour or the crash card, none of these keys run, wherever focus is.
 * Space and Enter on a button reached with Tab press the button and never
 * Take, but a key bound on them with Shift, such as Shift+Enter for Show,
 * always runs its action. A button that only has focus because it was clicked
 * does not keep the keys, so Space after a click still Takes.
 * A slider lets go of focus after a drag, unless it was reached with Tab.
 * When Space or Enter on a tabbed button takes it away and focus drops to the
 * page, the next Space or Enter does nothing. A dialog opened from the keyboard
 * gives the keys back to its opener when it closes, even after clicks inside
 * it or on its backdrop, or to the control focus lands on if the opener has
 * left the page. When a control goes away under the operator, keepFocus moves
 * focus to one that stays, and it keeps the keys if they had them. Held keys
 * don't repeat Take or the blank key. A key made before a click that was
 * handled first does nothing if the click took away what it was for, and
 * neither do Space and Enter in the middle of words typed at the page. The
 * finder, Bible and Library keys work from a text field while they have ⌘ or
 * Ctrl in them. No other key does, wherever the operator has put it, so typing
 * a B in a field never blanks the screens. Shift does not matter to a key that
 * has no modifier, so ↓ with Shift held still steps.
 */
function onKeyDown(e: KeyboardEvent): void {
  const last = noteKey(e)
  // A focused widget (a menu trigger, say) already acted on this key.
  if (e.defaultPrevented) return
  const el = e.target instanceof Element ? e.target : null
  const action = actionFor(e)
  // The page's own "select all" would mark every word on the desk. On Linux
  // Ctrl+/ does it too. A list that ticks all its rows on Ctrl+A has handled it
  // by now.
  const selectsAll = (e.ctrlKey || e.metaKey) && (isLetterKey(e, "a") || e.key === "/")
  if (!action && selectsAll && !isField(el)) {
    e.preventDefault()
    return
  }
  // A window still loading has the keys already, so a B typed for it never blanks the room.
  const { screens, alertOpen } = useUiStore.getState()
  if (screens !== null || alertOpen || document.querySelector(MODAL_OPEN)) {
    // Words typed at a window can close it with their first Space, on the
    // button that has the keys. The rest of them then reach the page.
    if (!isField(el)) isTyping(e, action !== null)
    return
  }
  // The finder, the Bible and the Library open from a text field too, when
  // their key has ⌘ or Ctrl in it. An open dialog keeps its own keys.
  if (
    (action === "findSong" || action === "openBible" || action === "openLibrary") &&
    (e.metaKey || e.ctrlKey)
  ) {
    if (el?.closest(DIALOGS)) return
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
  // operator than typing ¡ or ™ there. Not from an open popover. A field whose
  // piece is not on the new desk loses focus, so Space and B reach Take and
  // Black.
  const digit = alt ? /^Digit([1-9])$/.exec(e.code) : null
  if (digit && !el?.closest(DIALOGS)) {
    e.preventDefault()
    if (e.repeat) return
    desks.switchToIndex(Number(digit[1]) - 1)
    dropFocusOffDesk(activeDesk(desks.get()).pieces)
    return
  }

  if (isField(el)) return
  if (el?.closest(OWNS_KEYS)) return
  const shows = !action && (e.code === "Space" || e.key === "Enter")
  if (isTyping(e, action !== null) || overtaken(e, shows)) {
    e.preventDefault()
    return
  }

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
    if (keyGoesTo(el)) return
    e.preventDefault()
    // The control the last key pressed went away with that press and focus
    // dropped to the page. The operator was pressing that control, so this
    // one press does nothing rather than Take. The next one Takes. A tabbed
    // field that left with its dialog was not pressed, so Space Takes.
    if (last !== null && !last.isConnected && el === document.body) {
      forgetTabbed()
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
  if (stepOnKey(action, e)) return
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
  } else if (action === "openAlert") {
    e.preventDefault()
    if (!e.repeat) useUiStore.getState().openAlert()
  } else if (action === "removeAlert") {
    e.preventDefault()
    if (!e.repeat) removeAlert()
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
  const stopFocus = watchKeyFocus()
  const stopSteps = startKeySteps()
  const stopStray = watchStrayKeys()
  window.addEventListener("keydown", onKeyDown)
  window.addEventListener("contextmenu", onContextMenu)
  return () => {
    stopFocus()
    stopSteps()
    stopStray()
    window.removeEventListener("keydown", onKeyDown)
    window.removeEventListener("contextmenu", onContextMenu)
  }
}
