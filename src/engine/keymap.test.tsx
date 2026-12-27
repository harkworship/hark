// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import type { Verse } from "@/types"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { invoke } from "@tauri-apps/api/core"
import { PreviewPanel } from "@/components/panels/preview-panel"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { bibleActions } from "@/search/bible"
import { desks } from "@/desks/store"
import { library } from "@/search/library"
import { search } from "@/search/store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useBibleStore } from "@/stores/bible-store"
import { isHeld, useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useUiStore } from "@/stores/ui-store"
import { sanitizeOverrides } from "@/lib/hotkeys"
import { island, SETTLE_MS } from "./island"
import { keepFocus } from "./key-focus"
import { startKeymap } from "./keymap"
import { sermon } from "./sermon"

const toggleBlank = useBroadcastStore.getState().toggleBlack

function press(target: Element, init: KeyboardEventInit): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(e)
  return e
}

/** What hydrate does with what it read: bad entries drop out before they are used. */
function setSavedKeys(saved: Record<string, string>) {
  useSettingsStore.setState({ hotkeys: sanitizeOverrides(saved) })
}

describe("operator keys", () => {
  let stop: () => void
  let take: ReturnType<typeof vi.spyOn>
  let next: ReturnType<typeof vi.spyOn>
  let black: ReturnType<typeof vi.fn<() => void>>

  beforeEach(() => {
    document.body.innerHTML = ""
    take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    next = vi.spyOn(scheduleActions, "previewAdvance").mockImplementation(() => {})
    black = vi.fn<() => void>()
    useBroadcastStore.setState({ toggleBlack: black, isDesignerOpen: false })
    stop = startKeymap()
  })

  afterEach(() => {
    stop()
    useBroadcastStore.setState({ toggleBlack: toggleBlank })
    useUiStore.getState().setHelpOpen(false)
    vi.restoreAllMocks()
  })

  it("takes on Space from the page", () => {
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("starts the sermon on Alt+S, once however long it is held, and opens the keys on ?", () => {
    const toggle = vi.spyOn(sermon, "toggle").mockImplementation(() => {})
    press(document.body, { code: "KeyS", key: "s", altKey: true })
    press(document.body, { code: "KeyS", key: "s", altKey: true, repeat: true })
    expect(toggle).toHaveBeenCalledTimes(1)
    expect(useUiStore.getState().helpOpen).toBe(false)

    press(document.body, { code: "Slash", key: "?", shiftKey: true })
    expect(useUiStore.getState().helpOpen).toBe(true)
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  /** What the webview does for Tab: keydown, focus moves, keyup. */
  function tabTo(el: HTMLElement) {
    press(document.activeElement ?? document.body, { key: "Tab" })
    el.focus()
    document.activeElement?.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
  }

  function button(): HTMLButtonElement {
    const b = document.createElement("button")
    document.body.appendChild(b)
    return b
  }

  it("lets a button Tab moved to have Space and Enter", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    press(b, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("lets a button Shift+Tab moved to have Space and Enter where WebKitGTK does not name the key", () => {
    const back = { key: "Unidentified", code: "Tab", shiftKey: true }
    const b = button()
    press(document.body, back)
    b.focus()
    b.dispatchEvent(new KeyboardEvent("keyup", { ...back, bubbles: true }))
    press(b, { code: "Space", key: " " })
    press(b, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()

    // One that moved nothing is over with its keyup, so focus put somewhere
    // later is not its doing.
    b.blur()
    press(document.body, back)
    document.body.dispatchEvent(new KeyboardEvent("keyup", { ...back, bubbles: true }))
    const other = button()
    other.focus()
    press(other, { code: "Enter", key: "Enter" })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("puts focus back on a control clicked on its icon, so Shift+Tab leaves it", () => {
    const back = { key: "Tab", code: "Tab", shiftKey: true }
    const b = button()
    const icon = b.appendChild(document.createElement("span"))
    const put = vi.fn()
    b.addEventListener("focus", put)
    icon.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    b.focus()
    press(b, back)
    expect(put).toHaveBeenCalledTimes(2)
    expect(document.activeElement).toBe(b)
    // The click still gave Space to Take.
    b.dispatchEvent(new KeyboardEvent("keyup", { ...back, bubbles: true }))
    press(b, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)

    // One Tab reached is left alone.
    b.blur()
    tabTo(b)
    put.mockClear()
    press(b, back)
    expect(put).not.toHaveBeenCalled()
  })

  it("lets Shift+Tab leave a clicked radio", () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.body.appendChild(document.createElement("div")))
    act(() =>
      root.render(
        <RadioGroup value="auto">
          <RadioGroupItem value="auto" />
          <RadioGroupItem value="cpu" />
        </RadioGroup>,
      ),
    )
    const chosen = document.querySelector<HTMLElement>('[role="radio"]')!
    chosen.firstElementChild!.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    act(() => chosen.focus())
    act(() => void press(chosen, { key: "Tab", code: "Tab", shiftKey: true }))

    // The group is out of the way, or Shift+Tab lands on it and it picks the radio again.
    expect(document.activeElement).toBe(chosen)
    expect(document.querySelector<HTMLElement>('[role="radiogroup"]')!.tabIndex).toBe(-1)
    act(() => root.unmount())
  })

  it("takes on Space after a click left focus on a button, until Tab moves it there", () => {
    const b = button()
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    b.focus()
    const space = new KeyboardEvent("keydown", {
      code: "Space",
      key: " ",
      bubbles: true,
      cancelable: true,
    })
    b.dispatchEvent(space)
    expect(take).toHaveBeenCalledTimes(1)
    // The webview would click the button for a Space it was let have.
    expect(space.defaultPrevented).toBe(true)

    b.blur()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space after a click on the button Tab had already reached", () => {
    const b = button()
    tabTo(b)
    // Clicking the focused button fires no focusin.
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(b, { code: "Space", key: " " })
    press(b, { code: "Enter", key: "Enter" })
    expect(take).toHaveBeenCalledTimes(2)
  })

  it("keeps Space and Enter on the tabbed button after the window comes back", () => {
    const b = button()
    tabTo(b)
    window.dispatchEvent(new FocusEvent("blur"))
    // Chromium fires focusin on the focused element again when the window returns.
    b.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
    press(b, { code: "Space", key: " " })
    press(b, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("forgets a Tab whose keyup was lost when the window went away", () => {
    const trigger = button()
    trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    trigger.focus()
    // Tab goes down, then the window loses focus before focus moves.
    press(trigger, { key: "Tab" })
    window.dispatchEvent(new FocusEvent("blur"))
    // Later a script hands focus back to the trigger.
    trigger.blur()
    trigger.focus()
    press(trigger, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("does not count Ctrl+Tab as moving focus", () => {
    const b = button()
    press(document.body, { key: "Tab", ctrlKey: true })
    b.focus()
    press(b, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("keeps Space on a button Tab moved to when its row is moved, until a click", () => {
    const list = document.createElement("div")
    document.body.appendChild(list)
    const first = document.createElement("button")
    const drop = document.createElement("button")
    list.append(first, drop)
    tabTo(drop)
    // A rewrite swaps the rows. React moves the node and puts focus back on it.
    list.insertBefore(drop, first)
    drop.focus()
    press(drop, { code: "Space", key: " " })
    expect(take).not.toHaveBeenCalled()

    // A click hands the keys back to Take.
    drop.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(drop, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("gives Space and Enter back to Take after a click on a control keepFocus moved to", () => {
    for (const tag of ["button", "h2"]) {
      take.mockClear()
      const to = document.createElement(tag)
      to.tabIndex = -1
      document.body.appendChild(to)
      // Reset went away under the operator's Tab, so focus moved here with the keys.
      keepFocus(to, true)
      press(to, { code: "Space", key: " " })
      expect(take).not.toHaveBeenCalled()

      to.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      press(to, { code: "Space", key: " " })
      press(to, { code: "Enter", key: "Enter" })
      expect(take).toHaveBeenCalledTimes(2)
    }
  })

  it("doesn't hand Space to a control a click moves focus to after the tabbed one went alone", () => {
    const gone = button()
    tabTo(gone)
    gone.remove()
    // The tabbed control went alone, so nothing held the keys and `to` doesn't keep them.
    const to = button()
    keepFocus(to)
    press(to, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("doesn't hand Space on when the tabbed control stays and a clicked one went", () => {
    const stays = button()
    tabTo(stays)
    stays.blur()
    // A webview that doesn't focus a clicked button: the click leaves tabbedTo on the control that stays.
    const clicked = button()
    const to = button()
    clicked.remove()
    keepFocus(to)
    press(to, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("eats one Space or Enter on the page after the tabbed control went with its press", () => {
    for (const key of [
      { code: "Space", key: " " },
      { code: "Enter", key: "Enter" },
    ]) {
      take.mockClear()
      const b = button()
      tabTo(b)
      press(b, key)
      b.remove()
      const first = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...key })
      document.body.dispatchEvent(first)
      expect(take).not.toHaveBeenCalled()
      expect(first.defaultPrevented).toBe(true)
      // The next press Takes.
      press(document.body, key)
      expect(take).toHaveBeenCalledTimes(1)
    }
  })

  it("takes on Space when the tabbed control stays after its press and focus drops to the page", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    b.blur()
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("forgets the control the last press went to when the keymap stops and starts again", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    b.remove()
    stop()
    stop = startKeymap()
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space when a click follows the tabbed control going", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    b.remove()
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("keeps Space on a tabbed control that stays through a click elsewhere", () => {
    const b = button()
    tabTo(b)
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(b, { code: "Space", key: " " })
    expect(take).not.toHaveBeenCalled()
  })

  it("takes on Space from the page when a click took focus off a tabbed control that stays", () => {
    const b = button()
    tabTo(b)
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    b.blur()
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space after a clicked button went, since nobody tabbed to it", () => {
    const b = button()
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    b.focus()
    b.remove()
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space from a control that isn't the page after the tabbed one went", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    b.remove()
    const div = document.createElement("div")
    document.body.appendChild(div)
    press(div, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("doesn't hand Space on when no control is named as the one that went", () => {
    const gone = button()
    tabTo(gone)
    gone.remove()
    const to = button()
    keepFocus(to, false)
    press(to, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on the first Space after a dialog with a tabbed field in it closes", () => {
    // Tab moves to a field in the finder, Enter there sends the find to Preview
    // and the finder closes, taking the field with it.
    const field = document.createElement("input")
    document.body.appendChild(field)
    tabTo(field)
    press(field, { code: "Enter", key: "Enter" })
    field.remove()
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space when a tabbed button went after another key, not with its press", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    press(b, { key: "F6", code: "F6" })
    b.remove()
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space when a closing dialog puts focus back on the button that opened it", () => {
    const trigger = button()
    trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    trigger.focus()
    // Inside the dialog the operator tabs between its controls.
    const inDialog = button()
    tabTo(inDialog)
    // The dialog closes and hands focus back to its trigger.
    inDialog.remove()
    trigger.focus()
    press(trigger, { code: "Space", key: " " })
    press(trigger, { code: "Enter", key: "Enter" })
    expect(take).toHaveBeenCalledTimes(2)
  })

  it("gives the keys back to a button whose key opened a dialog, unless a pointer was used on the page", () => {
    const opener = button()
    tabTo(opener)
    // A key opens the dialog, which takes focus without Tab.
    const inDialog = button()
    inDialog.focus()
    opener.focus()
    press(opener, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()

    inDialog.focus()
    inDialog.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    opener.focus()
    press(opener, { code: "Enter", key: "Enter" })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("keeps the keys on a button Tab reached when the window loses focus and gets it back", () => {
    const b = button()
    tabTo(b)
    // The operator switches to another app and back. Focus comes back to b.
    b.blur()
    b.focus()
    press(b, { code: "Enter", key: "Enter" })
    press(b, { code: "Space", key: " " })
    expect(take).not.toHaveBeenCalled()
  })

  it("keeps the keys on a button Tab reached after a press that leaves focus there", () => {
    const b = button()
    tabTo(b)
    // A scrollbar drag or a touch scroll: a press that does not move focus.
    const list = document.body.appendChild(document.createElement("div"))
    list.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(b, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("does not give the keys back to a button Tab reached once a press moved focus away", () => {
    const b = button()
    tabTo(b)
    const other = button()
    other.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    other.focus()
    // Code later puts focus back on b, with no Tab.
    b.focus()
    press(b, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes the keys from a tabbed-to control when the row around it is pressed", () => {
    const row = document.body.appendChild(document.createElement("div"))
    row.setAttribute("role", "button")
    const inner = row.appendChild(document.createElement("button"))
    tabTo(inner)
    // The press lands on the row, and focus stays on the control.
    row.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(inner, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes the keys from a tabbed-to control when a button inside it is pressed", () => {
    const row = document.body.appendChild(document.createElement("div"))
    row.setAttribute("role", "button")
    row.tabIndex = 0
    const inner = row.appendChild(document.createElement("button"))
    tabTo(row)
    // The inner button keeps focus where it was, as a toolbar button does.
    inner.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(row, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes the keys from a button Tab reached when it is pressed with the pointer", () => {
    const b = button()
    tabTo(b)
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(b, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("does not give the keys to where a press moves focus, even after a lost home", () => {
    const d = loseHomeInDialog()
    const inDialog = d.appendChild(document.createElement("button"))
    inDialog.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    inDialog.focus()
    press(inDialog, { code: "Escape", key: "Escape" })
    d.remove()
    // A control focus lands on after the dialog closes still gets them.
    const gear = button()
    gear.focus()
    press(gear, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
    // But one a pointer press moves focus to does not.
    const other = button()
    other.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    other.focus()
    press(other, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("gives the keys back to a dialog's keyboard opener after clicks inside the dialog", () => {
    const opener = button()
    tabTo(opener)
    // Enter opens the dialog, which takes focus without Tab.
    const d = dialog()
    const first = d.appendChild(document.createElement("button"))
    first.focus()
    // The operator clicks another control in the dialog, then a spot that
    // takes no focus.
    const second = d.appendChild(document.createElement("button"))
    second.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    second.focus()
    d.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    // Esc closes it onto the opener.
    d.remove()
    opener.focus()
    press(opener, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("takes on Space when a dialog opened by clicking a tabbed-to button closes onto it", () => {
    const gear = button()
    tabTo(gear)
    // The operator clicks the button Tab had reached, and its dialog takes focus.
    gear.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    const inDialog = button()
    inDialog.focus()
    // Esc closes the dialog and focus goes back to the gear.
    inDialog.remove()
    gear.focus()
    press(gear, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("gives the keys to where focus lands when the keyboard home it left was removed", () => {
    const opener = button()
    tabTo(opener)
    // A key opens a dialog, which takes focus without Tab.
    const inDialog = button()
    inDialog.focus()
    // The opener leaves the page, then the dialog closes onto another control.
    opener.remove()
    inDialog.remove()
    const gear = button()
    gear.focus()
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    gear.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(false)
    expect(take).not.toHaveBeenCalled()
  })

  function dialog(): HTMLElement {
    const d = document.createElement("div")
    d.setAttribute("role", "dialog")
    document.body.appendChild(d)
    return d
  }

  it("gives the keys to where focus lands after a lost home, past focus moves in the dialog", () => {
    const opener = button()
    tabTo(opener)
    const d = dialog()
    const micPicker = d.appendChild(document.createElement("button"))
    const option = d.appendChild(document.createElement("div"))
    option.tabIndex = -1
    micPicker.focus()
    opener.remove()
    // A list opened from the keyboard takes focus, then hands it back.
    option.focus()
    micPicker.focus()
    d.remove()
    const gear = button()
    gear.focus()
    press(gear, { code: "Space", key: " " })
    expect(take).not.toHaveBeenCalled()
  })

  it("does not count a control in a closed dialog as a lost home", () => {
    const trigger = button()
    trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    trigger.focus()
    const d = dialog()
    const inDialog = d.appendChild(document.createElement("button"))
    tabTo(inDialog)
    // Esc closes the dialog onto its trigger, which a click opened.
    trigger.focus()
    d.remove()
    // Later, code moves focus to another button.
    const other = button()
    other.focus()
    press(other, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("forgets a lost home once Tab moves on to the page", () => {
    const opener = button()
    tabTo(opener)
    const d = dialog()
    d.appendChild(document.createElement("button")).focus()
    // The dialog's action removes its opener, then the dialog closes.
    opener.remove()
    d.remove()
    tabTo(button())
    // Later, code moves focus to another button.
    const other = button()
    other.focus()
    press(other, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("forgets a lost home once focus comes back to another keyboard home", () => {
    const first = button()
    tabTo(first)
    // Code moves focus on, so the first button is a keyboard home.
    button().focus()
    const second = button()
    tabTo(second)
    // A key opens a dialog, and the second button is a home too.
    const d = dialog()
    d.appendChild(document.createElement("button")).focus()
    // The first leaves the page, and the dialog closes onto the second.
    first.remove()
    d.remove()
    second.focus()
    // Later, code moves focus to another button.
    const other = button()
    other.focus()
    press(other, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("does not keep a control that left the page as a keyboard home", () => {
    const row = button()
    tabTo(row)
    // The control Tab reached leaves the page, and code moves focus twice.
    row.remove()
    button().focus()
    const other = button()
    other.focus()
    press(other, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("gives the keys in place of a lost home only once", () => {
    const opener = button()
    tabTo(opener)
    // A key opens a dialog, which takes focus without Tab.
    const inDialog = button()
    inDialog.focus()
    opener.remove()
    inDialog.remove()
    // The dialog closes onto the gear, which gets the keys in the opener's place.
    const gear = button()
    gear.focus()
    // Later, code moves focus to another button.
    const other = button()
    other.focus()
    press(other, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  /** The opener of a dialog leaves the page while focus moves inside the dialog. */
  function loseHomeInDialog(): HTMLElement {
    const opener = button()
    tabTo(opener)
    const d = dialog()
    const first = d.appendChild(document.createElement("button"))
    const second = d.appendChild(document.createElement("button"))
    first.focus()
    opener.remove()
    second.focus()
    return d
  }

  it("gives the keys after a lost home when a press in the dialog left focus and a key closed it", () => {
    const d = loseHomeInDialog()
    // A press on a spot in the dialog that takes no focus, a scrollbar say.
    d.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(document.activeElement!, { code: "Escape", key: "Escape" })
    d.remove()
    const gear = button()
    gear.focus()
    press(gear, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("gives the keys after a lost home when the dialog is closed with the pointer", () => {
    const d = loseHomeInDialog()
    const close = d.appendChild(document.createElement("button"))
    close.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    close.focus()
    d.remove()
    const gear = button()
    gear.focus()
    press(gear, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it.each(["dialog-overlay", "sheet-overlay"])(
    "gives the keys back to a dialog's keyboard opener after a press on its backdrop (%s)",
    (slot) => {
      const opener = button()
      tabTo(opener)
      // Enter opens the dialog. Its backdrop is a sibling of the dialog, not in it.
      const backdrop = document.body.appendChild(document.createElement("div"))
      backdrop.dataset.slot = slot
      const d = dialog()
      d.appendChild(document.createElement("button")).focus()
      // A press on the dimmed area closes the dialog onto its opener.
      backdrop.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      backdrop.remove()
      d.remove()
      opener.focus()
      press(opener, { code: "Enter", key: "Enter" })
      press(opener, { code: "Space", key: " " })
      expect(take).not.toHaveBeenCalled()
    },
  )

  it("gives the keys back to a dialog's keyboard opener after a press that left focus on it", () => {
    const opener = button()
    tabTo(opener)
    // A press on a spot that takes no focus, then Enter opens the dialog.
    const spot = document.body.appendChild(document.createElement("div"))
    spot.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(opener, { code: "Enter", key: "Enter" })
    const d = dialog()
    d.appendChild(document.createElement("button")).focus()
    // Esc closes it onto the opener.
    d.remove()
    opener.focus()
    press(opener, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("gives the keys back to a dialog's keyboard opener after a list in it is clicked away", () => {
    const opener = button()
    tabTo(opener)
    const d = dialog()
    const picker = d.appendChild(document.createElement("button"))
    picker.setAttribute("role", "combobox")
    picker.focus()
    // The open list makes the rest of the window take no presses, so a press
    // beside it lands on the root element, outside the dialog.
    document.body.style.pointerEvents = "none"
    try {
      document.documentElement.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    } finally {
      document.body.style.pointerEvents = ""
    }
    picker.focus()
    // Esc closes the dialog onto its opener.
    press(picker, { code: "Escape", key: "Escape" })
    d.remove()
    opener.focus()
    press(opener, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("gives the keys after a lost home when a focused close button is pressed", () => {
    const d = loseHomeInDialog()
    const close = d.appendChild(document.createElement("button"))
    tabTo(close)
    // The press moves no focus: the close button already has it.
    close.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    d.remove()
    // The dialog closes onto the gear, in place of the opener that left.
    const gear = button()
    gear.focus()
    press(gear, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("forgets a lost home when a press in a dialog moves focus to the page", () => {
    const d = loseHomeInDialog()
    // A link in the dialog sends focus to a control on the page.
    const link = d.appendChild(document.createElement("button"))
    const target = button()
    link.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    target.focus()
    press(target, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
    // Later, code moves focus to another button.
    const other = button()
    other.focus()
    press(other, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(2)
  })

  it("forgets a lost home on a pointer press", () => {
    const d = loseHomeInDialog()
    // The operator clicks a button on the page, and the dialog closes.
    const b = button()
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    d.remove()
    b.focus()
    press(b, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("forgets a lost home when the keys stop", () => {
    const d = loseHomeInDialog()
    stop()
    d.remove()
    stop = startKeymap()
    const b = button()
    b.focus()
    press(b, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("leaves arrows to an open menu", () => {
    const menu = document.createElement("div")
    menu.setAttribute("role", "menu")
    const item = document.createElement("div")
    item.setAttribute("role", "menuitem")
    menu.appendChild(item)
    document.body.appendChild(menu)
    press(item, { key: "ArrowRight", code: "ArrowRight" })
    expect(next).not.toHaveBeenCalled()
    press(document.body, { key: "ArrowRight", code: "ArrowRight" })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it.each(["dialog-overlay", "sheet-overlay"])(
    "leaves the desk alone behind an open dialog, even with focus on the page (%s)",
    (slot) => {
      const step = vi.spyOn(scheduleActions, "liveAdvance").mockImplementation(() => {})
      const openLibrary = vi.spyOn(library, "open").mockImplementation(() => {})
      const backdrop = document.body.appendChild(document.createElement("div"))
      backdrop.dataset.slot = slot
      backdrop.dataset.state = "open"
      const keys = () => {
        press(document.body, { code: "Space", key: " " })
        press(document.body, { code: "Enter", key: "Enter" })
        press(document.body, { code: "KeyB", key: "b" })
        press(document.body, { code: "ArrowDown", key: "ArrowDown" })
        press(document.body, { code: "ArrowRight", key: "ArrowRight" })
        press(document.body, { code: "KeyL", key: "l", ctrlKey: true })
      }
      keys()
      for (const did of [take, black, step, next, openLibrary]) expect(did).not.toHaveBeenCalled()

      // It is fading out, so the desk is the operator's again.
      backdrop.dataset.state = "closed"
      keys()
      expect(take).toHaveBeenCalledTimes(2)
      for (const did of [black, step, next, openLibrary]) expect(did).toHaveBeenCalledTimes(1)
    },
  )

  it("steps Preview on ← and →, the screen on ↑ and ↓, and the schedule on PageUp and PageDown", () => {
    const live = vi.spyOn(scheduleActions, "liveAdvance").mockImplementation(() => {})
    const nextItem = vi.spyOn(scheduleActions, "nextItem").mockImplementation(() => {})
    const prevItem = vi.spyOn(scheduleActions, "prevItem").mockImplementation(() => {})
    press(document.body, { key: "ArrowRight", code: "ArrowRight" })
    press(document.body, { key: "ArrowLeft", code: "ArrowLeft" })
    expect(next.mock.calls).toEqual([[1], [-1]])
    expect(live).not.toHaveBeenCalled()
    press(document.body, { key: "ArrowDown", code: "ArrowDown" })
    press(document.body, { key: "ArrowUp", code: "ArrowUp" })
    expect(live.mock.calls).toEqual([[1], [-1]])
    expect(next).toHaveBeenCalledTimes(2)
    press(document.body, { key: "PageDown", code: "PageDown" })
    press(document.body, { key: "PageUp", code: "PageUp" })
    expect(nextItem).toHaveBeenCalledTimes(1)
    expect(prevItem).toHaveBeenCalledTimes(1)
    expect(live).toHaveBeenCalledTimes(2)
  })

  it("keeps stepping while a slide row has focus", () => {
    const list = document.createElement("ul")
    list.setAttribute("role", "list")
    const row = document.createElement("button")
    list.appendChild(row)
    document.body.appendChild(list)
    press(row, { key: "ArrowRight", code: "ArrowRight" })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it("skips a key a focused widget already handled", () => {
    const trigger = document.createElement("button")
    trigger.addEventListener("keydown", (e) => e.preventDefault())
    document.body.appendChild(trigger)
    press(trigger, { key: "ArrowRight", code: "ArrowRight" })
    expect(next).not.toHaveBeenCalled()
  })

  it("does not repeat Take or Black while a key is held", () => {
    press(document.body, { code: "Space", key: " ", repeat: true })
    press(document.body, { code: "KeyB", key: "b", repeat: true })
    expect(take).not.toHaveBeenCalled()
    expect(black).not.toHaveBeenCalled()
    press(document.body, { code: "KeyB", key: "b" })
    expect(black).toHaveBeenCalledTimes(1)
  })

  it("clears the words on C, once however long it is held, and leaves C to a text field", () => {
    const real = useBroadcastStore.getState().toggleClear
    const clear = vi.fn<() => void>()
    useBroadcastStore.setState({ toggleClear: clear })
    onTestFinished(() => useBroadcastStore.setState({ toggleClear: real }))
    const input = document.body.appendChild(document.createElement("input"))
    press(input, { code: "KeyC", key: "c" })
    press(document.body, { code: "KeyC", key: "c", ctrlKey: true })
    press(document.body, { code: "KeyC", key: "c", repeat: true })
    expect(clear).not.toHaveBeenCalled()
    press(document.body, { code: "KeyC", key: "c" })
    expect(clear).toHaveBeenCalledTimes(1)
    expect(black).not.toHaveBeenCalled()
  })

  it("ignores typing in a field", () => {
    const input = document.createElement("input")
    document.body.appendChild(input)
    press(input, { code: "KeyB", key: "b" })
    press(input, { code: "Space", key: " " })
    expect(black).not.toHaveBeenCalled()
    expect(take).not.toHaveBeenCalled()
  })

  it("marks no words across the desk or a window on Ctrl+A, and leaves it to a field or a list", () => {
    const selectAll = { key: "a", code: "KeyA", ctrlKey: true, cancelable: true }
    const pressed = (el: Element, init = selectAll) => {
      const e = new KeyboardEvent("keydown", { bubbles: true, ...init })
      el.dispatchEvent(e)
      return e.defaultPrevented
    }
    const input = document.createElement("input")
    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    dialog.dataset.state = "open"
    const line = document.createElement("p")
    dialog.append(line)
    document.body.append(input)
    expect(pressed(document.body)).toBe(true)
    expect(pressed(input)).toBe(false)
    expect(pressed(document.body, { ...selectAll, key: "/", code: "Slash" })).toBe(true)
    expect(pressed(document.body, { ...selectAll, key: "c", code: "KeyC" })).toBe(false)
    document.body.append(dialog)
    expect(pressed(line)).toBe(true)
  })

  describe("a slider", () => {
    const field = (type: string) => {
      const input = document.createElement("input")
      input.type = type
      document.body.appendChild(input)
      return input
    }
    /** Press `el`, which gives it focus, then let go over `over`. */
    const drag = (el: HTMLElement, over: Element = el, end = "pointerup") => {
      el.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      el.focus()
      over.dispatchEvent(new Event(end, { bubbles: true }))
    }

    it("gives the keys back to the room once it is let go", () => {
      const slider = field("range")
      drag(slider)
      press(document.activeElement!, { key: "b", code: "KeyB" })
      press(document.activeElement!, { key: "ArrowRight" })
      press(document.activeElement!, { key: " ", code: "Space" })
      expect(black).toHaveBeenCalledTimes(1)
      expect(next).toHaveBeenCalledTimes(1)
      expect(take).toHaveBeenCalledTimes(1)
    })

    it("does so when it is let go elsewhere, or the drag is cut off", () => {
      const slider = field("range")
      drag(slider, document.body)
      expect(document.activeElement).toBe(document.body)
      drag(slider, slider, "pointercancel")
      expect(document.activeElement).toBe(document.body)
    })

    it("keeps its arrows when Tab reached it, even after a drag", () => {
      const slider = field("range")
      tabTo(slider)
      drag(slider)
      const arrow = press(slider, { key: "ArrowRight" })
      expect(document.activeElement).toBe(slider)
      expect(arrow.defaultPrevented).toBe(false)
      expect(next).not.toHaveBeenCalled()
    })

    it("is not mistaken for a text field, which keeps focus after a click", () => {
      const text = field("text")
      drag(text)
      expect(document.activeElement).toBe(text)
    })
  })

  it("shows the heard item on Shift+Enter and never takes Preview with it", () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    island.reset()
    press(document.body, { code: "Enter", key: "Enter", shiftKey: true })
    expect(take).not.toHaveBeenCalled()

    const show = vi.fn()
    island.hear({
      key: "v",
      seq: 1,
      kind: "verse",
      title: "John 3:16",
      text: "",
      preview: vi.fn(),
      show,
    })
    // Too soon after it came on screen to be meant for it.
    press(document.body, { code: "Enter", key: "Enter", shiftKey: true })
    expect(show).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + SETTLE_MS)
    press(document.body, { code: "Enter", key: "Enter", shiftKey: true })
    expect(show).toHaveBeenCalledTimes(1)
    expect(take).not.toHaveBeenCalled()
    island.reset()
    vi.useRealTimers()
  })

  it("shows the heard item on Shift+Enter from a button reached with Tab, not pressing it", () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    island.reset()
    const show = vi.fn()
    island.hear({
      key: "v",
      seq: 1,
      kind: "verse",
      title: "John 3:16",
      text: "",
      preview: vi.fn(),
      show,
    })
    vi.setSystemTime(Date.now() + SETTLE_MS)
    const notNow = button()
    tabTo(notNow)

    const e = new KeyboardEvent("keydown", {
      code: "Enter",
      key: "Enter",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    notNow.dispatchEvent(e)
    expect(show).toHaveBeenCalledTimes(1)
    // Stopping the default keeps the webview from pressing the button too.
    expect(e.defaultPrevented).toBe(true)
    island.reset()
    vi.useRealTimers()
  })
})

describe("show the top of Heard today", () => {
  const heard = {
    verse_ref: "John 3:16",
    verse_text: "For God so loved the world",
    book_name: "John",
    book_number: 43,
    chapter: 3,
    verse: 16,
    confidence: 0.9,
    source: "direct" as const,
    auto_queued: false,
    transcript_snippet: "",
    is_chapter_only: false,
    translation_id: 1,
  }
  let stop: () => void
  let showVerse: ReturnType<typeof vi.spyOn>
  let take: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    document.body.innerHTML = ""
    vi.useFakeTimers({ toFake: ["Date"] })
    // The full verse loads before it goes on screen.
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "get_verse"
          ? { ...heard, id: 1, book_abbreviation: "John", text: heard.verse_text }
          : null,
      ),
    )
    showVerse = vi.spyOn(bibleActions, "showVerse").mockImplementation(() => {})
    take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    useBroadcastStore.setState({ isDesignerOpen: false })
    useDetectionStore.getState().clearDetections()
    useDetectionStore.getState().addDetections([heard])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    stop = startKeymap()
  })

  afterEach(() => {
    stop()
    setSavedKeys({})
    useDetectionStore.getState().clearDetections()
    vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const flush = () => new Promise((r) => setTimeout(r, 0))

  it("puts the newest heard verse on screen on Alt+Enter, without taking Preview", async () => {
    const e = press(document.body, { code: "Enter", key: "Enter", altKey: true })
    expect(e.defaultPrevented).toBe(true)
    await flush()
    expect(showVerse).toHaveBeenCalledTimes(1)
    expect(showVerse).toHaveBeenCalledWith(expect.objectContaining({ chapter: 3, verse: 16 }))
    expect(take).not.toHaveBeenCalled()
  })

  it("replaces the item held under Blank when Alt+Enter explicitly Shows", async () => {
    showVerse.mockRestore()
    const { selectedVerse } = useBibleStore.getState()
    const bs = useBroadcastStore.getState()
    bs.setProgram({ reference: "Held item", segments: [{ text: "These words were on screen." }] })
    bs.setPreview({ reference: "Next item", segments: [{ text: "This stays in Preview." }] })
    toggleBlank()
    expect(isHeld(useBroadcastStore.getState())).toBe(true)
    expect(useBroadcastStore.getState().program).toBeNull()
    try {
      const result = Promise.resolve({
        ...heard,
        id: 1,
        book_abbreviation: "John",
        text: heard.verse_text,
      })
      vi.mocked(invoke).mockReturnValueOnce(result)
      press(document.body, { code: "Enter", key: "Enter", altKey: true })
      await result
      await flush()
      const after = useBroadcastStore.getState()
      expect(after.program?.segments).toEqual([{ verseNumber: 16, text: heard.verse_text }])
      expect(after.preview?.reference).toBe("Next item")
      expect(isHeld(after)).toBe(false)
    } finally {
      bs.clearProgram()
      scheduleActions.clearCue()
      useScheduleStore.getState().setLive(null, 0)
      useBibleStore.getState().selectVerse(selectedVerse)
    }
  })

  it("shows once for a held key", async () => {
    press(document.body, { code: "Enter", key: "Enter", altKey: true })
    press(document.body, { code: "Enter", key: "Enter", altKey: true, repeat: true })
    await flush()
    expect(showVerse).toHaveBeenCalledTimes(1)
  })

  it("leaves Alt+Enter alone in a text field", async () => {
    const input = document.createElement("input")
    document.body.appendChild(input)
    press(input, { code: "Enter", key: "Enter", altKey: true })
    await flush()
    expect(showVerse).not.toHaveBeenCalled()
  })

  it("runs a Shift+Enter binding instead of taking Preview", async () => {
    setSavedKeys({ showHeard: "KeyH", showTopHeard: "Shift+Enter" })
    const e = press(document.body, { code: "Enter", key: "Enter", shiftKey: true })
    expect(e.defaultPrevented).toBe(true)
    await flush()
    expect(showVerse).toHaveBeenCalledTimes(1)
    expect(take).not.toHaveBeenCalled()
  })

  it("follows a rebinding", async () => {
    setSavedKeys({ showTopHeard: "Alt+KeyH" })
    press(document.body, { code: "Enter", key: "Enter", altKey: true })
    await flush()
    expect(showVerse).not.toHaveBeenCalled()
    press(document.body, { code: "KeyH", key: "˙", altKey: true })
    await flush()
    expect(showVerse).toHaveBeenCalledTimes(1)
  })
})

describe("Take after Clear preview", () => {
  const verse: Verse = {
    id: 1,
    translation_id: 1,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "John",
    chapter: 3,
    verse: 16,
    text: "For God so loved the world",
  }
  let stop: () => void
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    )
    document.body.innerHTML = ""
    useBroadcastStore.setState({ isDesignerOpen: false })
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.getState().setLive(null, 0)
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() => root.render(<PreviewPanel />))
    stop = startKeymap()
  })

  afterEach(() => {
    stop()
    act(() => root.unmount())
    vi.unstubAllGlobals()
  })

  it.each([
    ["Space", { code: "Space", key: " " }],
    ["Enter", { code: "Enter", key: "Enter" }],
  ])("airs nothing on %s once the cued verse is cleared", (_, key) => {
    act(() => scheduleActions.cueVerse(verse, "John 3:16"))
    expect(useBroadcastStore.getState().preview).not.toBeNull()

    // Clear preview is in Preview's More, opened with the mouse.
    act(() => {
      host
        .querySelector('[aria-label="Preview options"]')!
        .dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }))
    })
    const clear = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (i) => i.textContent === "Clear preview",
    )!
    act(() => clear.click())
    expect(useBroadcastStore.getState().preview).toBeNull()
    act(() => press(document.body, key))

    expect(useBroadcastStore.getState().program).toBeNull()
    expect(useScheduleStore.getState().liveItem).toBeNull()
  })
})

describe("desk keys", () => {
  let stop: () => void

  beforeEach(() => {
    document.body.innerHTML = ""
    desks.reset()
    island.reset()
    stop = startKeymap()
  })

  afterEach(() => {
    stop()
    desks.reset()
    island.reset()
  })

  it("switches desks on ⌥1 to ⌥9 by key code, so a Mac's ¡ still works", () => {
    press(document.body, { code: "Digit3", key: "£", altKey: true })
    expect(desks.get().activeId).toBe("sermon")
    press(document.body, { code: "Digit1", key: "¡", altKey: true })
    expect(desks.get().activeId).toBe("main")
  })

  it("leaves ⌥ numbers alone with other modifiers or while held", () => {
    press(document.body, { code: "Digit2", key: "2", altKey: true, ctrlKey: true })
    press(document.body, { code: "Digit2", key: "@", altKey: true, shiftKey: true })
    press(document.body, { code: "Digit2", key: "™", altKey: true, repeat: true })
    expect(desks.get().activeId).toBe("main")
  })

  it("starts and saves an edit on ⌥E, and Esc asks before throwing it away", () => {
    press(document.body, { code: "KeyE", key: "´", altKey: true })
    expect(desks.get().edit).not.toBeNull()
    desks.removePiece("heard")
    press(document.body, { code: "KeyE", key: "´", altKey: true })
    expect(desks.get().edit).toBeNull()
    expect(desks.get().desks[0]!.pieces.heard).toBeUndefined()

    press(document.body, { code: "KeyE", key: "´", altKey: true })
    desks.removePiece("search")
    press(document.body, { key: "Escape", code: "Escape" })
    expect(desks.get().edit?.discarding).toBe(true)
    desks.cancelEdit()
    expect(desks.get().edit).toBeNull()
    expect(desks.get().desks[0]!.pieces.search).toBeDefined()
  })

  const button = () => document.body.appendChild(document.createElement("button"))

  it("puts focus on the desk button when Esc removes the button that had it", async () => {
    const deskButton = button()
    deskButton.dataset.deskButton = ""
    desks.startEdit()
    const grip = button()
    grip.focus()
    press(grip, { key: "Escape", code: "Escape" })
    // Leaving edit layout unmounts the grips.
    grip.remove()
    await new Promise((r) => requestAnimationFrame(r))
    expect(document.activeElement).toBe(deskButton)
  })

  it("leaves focus on the page when Esc leaves edit layout from there", async () => {
    button().dataset.deskButton = ""
    desks.startEdit()
    press(document.body, { key: "Escape", code: "Escape" })
    await new Promise((r) => requestAnimationFrame(r))
    expect(document.activeElement).toBe(document.body)
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
    take.mockRestore()
  })

  it("keeps the edit when Esc closes an open popover first", () => {
    desks.startEdit()
    const pop = document.createElement("div")
    pop.setAttribute("role", "dialog")
    const keep = document.createElement("button")
    pop.appendChild(keep)
    document.body.appendChild(pop)
    press(keep, { key: "Escape", code: "Escape" })
    expect(desks.get().edit).not.toBeNull()
  })

  // A choice: going to a desk wins over typing ¡ or ™ with ⌥ in a field.
  it("switches desks from a text field, and the field gets no character", () => {
    const input = document.createElement("input")
    document.body.appendChild(input)
    const e = press(input, { code: "Digit2", key: "™", altKey: true })
    expect(desks.get().activeId).toBe("worship")
    expect(e.defaultPrevented).toBe(true)
    // ⌥E still types in a field, since it starts accents such as é on a Mac.
    press(input, { code: "KeyE", key: "´", altKey: true })
    expect(desks.get().edit).toBeNull()
  })

  it("does not switch desks from an open dialog", () => {
    const dialog = document.body.appendChild(document.createElement("div"))
    dialog.setAttribute("role", "dialog")
    const input = dialog.appendChild(document.createElement("input"))
    press(input, { code: "Digit2", key: "™", altKey: true })
    expect(desks.get().activeId).toBe("main")
  })

  it("opens the finder on songs with the command key and K, even from a text field", () => {
    search.reset()
    const input = document.createElement("input")
    document.body.appendChild(input)
    press(input, { code: "KeyK", key: "k", ctrlKey: true })
    expect(search.get().open).toBe("finder")
    expect(search.get().scope).toBe("songs")
    search.reset()
    press(document.body, { code: "KeyK", key: "k", metaKey: true })
    expect(search.get().open).toBe("finder")
    expect(search.get().scope).toBe("songs")
  })

  it("opens the Bible picker on the command key and J, even from a text field", () => {
    search.reset()
    const input = document.createElement("input")
    document.body.appendChild(input)
    press(input, { code: "KeyJ", key: "j", ctrlKey: true })
    expect(search.get().open).toBe("picker")
    search.reset()
    press(document.body, { code: "KeyJ", key: "j", metaKey: true })
    expect(search.get().open).toBe("picker")
  })

  it("leaves the command key and J to an open dialog", () => {
    search.reset()
    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    const input = dialog.appendChild(document.createElement("input"))
    document.body.appendChild(dialog)
    press(input, { code: "KeyJ", key: "j", ctrlKey: true })
    expect(search.get().open).toBeNull()
  })

  describe("with keys the operator changed", () => {
    let take: ReturnType<typeof vi.spyOn>
    let next: ReturnType<typeof vi.spyOn>
    const black = vi.fn<() => void>()

    beforeEach(() => {
      black.mockClear()
      take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
      next = vi.spyOn(scheduleActions, "previewAdvance").mockImplementation(() => {})
      useBroadcastStore.setState({ toggleBlack: black, isDesignerOpen: false })
    })
    afterEach(() => {
      useSettingsStore.setState({ hotkeys: {} })
      useBroadcastStore.setState({ toggleBlack: toggleBlank })
      vi.restoreAllMocks()
    })

    it("blanks on the new key and no longer on the old one", () => {
      setSavedKeys({ blank: "KeyH" })
      press(document.body, { code: "KeyB", key: "b" })
      expect(black).not.toHaveBeenCalled()
      press(document.body, { code: "KeyH", key: "h" })
      expect(black).toHaveBeenCalledTimes(1)
    })

    it("never blanks from a text field, wherever the key is", () => {
      setSavedKeys({ blank: "KeyH" })
      const input = document.body.appendChild(document.createElement("input"))
      press(input, { code: "KeyH", key: "h" })
      expect(black).not.toHaveBeenCalled()
    })

    it("does not repeat the blank key on its new binding", () => {
      setSavedKeys({ blank: "KeyH" })
      press(document.body, { code: "KeyH", key: "h" })
      press(document.body, { code: "KeyH", key: "h", repeat: true })
      expect(black).toHaveBeenCalledTimes(1)
    })

    it("steps slides on a rebound arrow replacement and keeps repeating", async () => {
      setSavedKeys({ nextSlide: "KeyN" })
      press(document.body, { code: "ArrowDown", key: "ArrowDown" })
      expect(next).not.toHaveBeenCalled()
      press(document.body, { code: "KeyN", key: "n" })
      // A held key steps again once the step before it has been drawn.
      await vi.waitFor(() => {
        press(document.body, { code: "KeyN", key: "n", repeat: true })
        expect(next).toHaveBeenCalledTimes(2)
      })
    })

    it("moves the library to a new key, and the old key stops opening it", () => {
      setSavedKeys({ openLibrary: "Mod+KeyO" })
      library.reset()
      const input = document.body.appendChild(document.createElement("input"))
      press(input, { code: "KeyL", key: "l", ctrlKey: true })
      expect(library.get().open).toBe(false)
      press(input, { code: "KeyO", key: "o", ctrlKey: true })
      expect(library.get().open).toBe(true)
      library.reset()
    })

    it("moves the finder to a new key, still from a text field", () => {
      setSavedKeys({ findSong: "Mod+KeyF" })
      search.reset()
      const input = document.body.appendChild(document.createElement("input"))
      press(input, { code: "KeyK", key: "k", ctrlKey: true })
      expect(search.get().open).toBeNull()
      press(input, { code: "KeyF", key: "f", ctrlKey: true })
      expect(search.get().open).toBe("finder")
      expect(search.get().scope).toBe("songs")
    })

    it("keeps Space as Take", () => {
      setSavedKeys({ blank: "KeyH" })
      press(document.body, { code: "Space", key: " " })
      expect(take).toHaveBeenCalledTimes(1)
    })

    it("a saved key that is not a binding leaves the default working", () => {
      setSavedKeys({ blank: "nonsense" })
      press(document.body, { code: "KeyB", key: "b" })
      expect(black).toHaveBeenCalledTimes(1)
    })
  })

  it("opens the library with the command key and L, from a text field too", () => {
    library.reset()
    const input = document.createElement("input")
    document.body.appendChild(input)
    press(input, { code: "KeyL", key: "l", ctrlKey: true })
    expect(library.get().open).toBe(true)
    expect(library.get().tab).toBe("slides")
    library.close()
    library.choose("media")
    press(input, { code: "KeyL", key: "l", ctrlKey: true })
    expect(library.get().tab).toBe("slides")
    library.reset()
    press(document.body, { code: "KeyL", key: "l", metaKey: true })
    expect(library.get().open).toBe(true)
    library.reset()
  })

  it("leaves the command key and L to an open dialog", () => {
    library.reset()
    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    const input = document.createElement("input")
    dialog.appendChild(input)
    document.body.appendChild(dialog)
    press(input, { code: "KeyL", key: "l", ctrlKey: true })
    expect(library.get().open).toBe(false)
  })

  it("leaves the command key and K to an open dialog", () => {
    search.reset()
    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    const input = document.createElement("input")
    dialog.appendChild(input)
    document.body.appendChild(dialog)
    press(input, { code: "KeyK", key: "k", ctrlKey: true })
    expect(search.get().open).toBeNull()
  })
})
