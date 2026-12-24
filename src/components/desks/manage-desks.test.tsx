// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { desks } from "@/desks/store"
import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { ManageDesksDialog } from "./manage-desks"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
const onOpenChange = vi.fn()

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  desks.reset()
  island.reset()
  onOpenChange.mockClear()
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<ManageDesksDialog open onOpenChange={onOpenChange} onNew={() => {}} />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
})

const names = () => desks.get().desks.map((d) => d.name)
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
const button = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === text)!

/** Wait until `check` passes. Menus hand focus back a task after they close, then a frame later. */
const until = (check: () => void) => act(() => vi.waitFor(check))

function key(el: Element, k: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }))
  })
}

function startRename(name: string) {
  const label = [...document.querySelectorAll("span")].find((s) => s.textContent === name)!
  act(() => {
    label.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
  })
  return byLabel(`Name for ${name}`) as HTMLInputElement
}

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  act(() => {
    set.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("ManageDesksDialog", () => {
  it("lists the desks with their keys", () => {
    // jsdom is not a Mac, so the keys read Alt.
    expect(document.body.textContent).toContain("MainAlt+1")
    expect(document.body.textContent).toContain("SermonAlt+3")
  })

  it("renames on Enter", () => {
    const input = startRename("Worship")
    type(input, "Songs")
    key(input, "Enter")
    expect(names()).toEqual(["Main", "Songs", "Sermon"])
    expect(byLabel("Name for Worship")).toBeNull()
  })

  it("keeps the field open and says why when the name is taken or blank", () => {
    const input = startRename("Worship")
    type(input, " sermon ")
    key(input, "Enter")
    expect(names()).toEqual(["Main", "Worship", "Sermon"])
    expect(byLabel("Name for Worship")).not.toBeNull()
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(
      "Another desk has that name.",
    )
    expect(input.getAttribute("aria-invalid")).toBe("true")

    type(input, "   ")
    expect(document.querySelector('[role="alert"]')).toBeNull()
    key(input, "Enter")
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Give the desk a name.")

    type(input, "Songs")
    key(input, "Enter")
    expect(names()).toEqual(["Main", "Songs", "Sermon"])
  })

  it("renames from the ··· menu", async () => {
    key(byLabel("More for Worship"), "Enter")
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (m) => m.textContent === "Rename",
    )!
    act(() => item.click())
    await until(() => expect(document.activeElement).toBe(byLabel("Name for Worship")))

    const input = byLabel("Name for Worship") as HTMLInputElement
    type(input, "Songs")
    key(input, "Enter")
    expect(names()).toEqual(["Main", "Songs", "Sermon"])
  })

  it("backs out of a rename on Esc without saving or closing", () => {
    const input = startRename("Worship")
    type(input, "Songs")
    key(input, "Escape")
    expect(names()).toEqual(["Main", "Worship", "Sermon"])
    expect(byLabel("Name for Worship")).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it("asks before deleting, and Keep leaves the desk alone", async () => {
    const openDelete = () => {
      key(byLabel("More for Sermon"), "Enter")
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (m) => m.textContent === "Delete…",
      )!
      act(() => item.click())
    }
    openDelete()
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(
      "Delete Sermon? Its layout is gone for good.",
    )
    act(() => button("Keep").click())
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(names()).toEqual(["Main", "Worship", "Sermon"])

    openDelete()
    act(() => button("Delete").click())
    expect(names()).toEqual(["Main", "Worship"])
    await new Promise((r) => requestAnimationFrame(r))
    expect(document.activeElement).toBe(byLabel("Move Worship"))

    // Nothing is left to back out of, so the next Esc closes the dialog.
    key(document.activeElement!, "Escape")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  describe("puts focus back on the row's ··· button", () => {
    const frame = () => act(() => new Promise((r) => requestAnimationFrame(r)))

    it("after a rename is saved with Enter", async () => {
      const input = startRename("Worship")
      type(input, "Songs")
      key(input, "Enter")
      await frame()
      expect(document.activeElement).toBe(byLabel("More for Songs"))
    })

    it("after a rename is cancelled with Esc", async () => {
      const input = startRename("Worship")
      key(input, "Escape")
      await frame()
      expect(document.activeElement).toBe(byLabel("More for Worship"))
    })

    function askDelete() {
      key(byLabel("More for Sermon"), "Enter")
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (m) => m.textContent === "Delete…",
      )!
      act(() => item.click())
    }

    it("after Keep in the delete question", async () => {
      askDelete()
      act(() => button("Keep").click())
      await frame()
      expect(document.activeElement).toBe(byLabel("More for Sermon"))
    })

    it("after Esc in the delete question", async () => {
      askDelete()
      key(button("Keep"), "Escape")
      await frame()
      expect(document.querySelector('[role="alert"]')).toBeNull()
      expect(document.activeElement).toBe(byLabel("More for Sermon"))
      expect(onOpenChange).not.toHaveBeenCalled()
    })
  })

  it("moves a desk with the arrow keys on its grip", () => {
    key(byLabel("Move Sermon"), "ArrowUp")
    expect(names()).toEqual(["Main", "Sermon", "Worship"])
    key(byLabel("Move Main"), "ArrowUp")
    expect(names()).toEqual(["Main", "Sermon", "Worship"])
  })

  // Moving a row down moves its node, which drops focus. React puts focus back
  // on the element that had it when it commits, so the grip keeps it.
  it("keeps focus on the grip and says where the desk went", async () => {
    const grip = byLabel("Move Main")
    act(() => grip.focus())
    const status = () => document.querySelector('[role="status"]')!.textContent
    // Every other message ends in a no-break space, counted across the whole
    // run, so which one has it depends on the tests before this one.
    const words = () => status()!.replace(/\u00A0$/, "")

    key(grip, "ArrowDown")
    await new Promise((r) => requestAnimationFrame(r))
    expect(names()).toEqual(["Worship", "Main", "Sermon"])
    expect(document.activeElement).toBe(grip)
    expect(words()).toBe("Main is now 2 of 3")

    key(grip, "ArrowDown")
    await new Promise((r) => requestAnimationFrame(r))
    expect(names()).toEqual(["Worship", "Sermon", "Main"])
    expect(document.activeElement).toBe(grip)
    expect(words()).toBe("Main is now 3 of 3")

    // The same words twice still change the line, so a reader says them again.
    key(grip, "ArrowDown")
    const once = status()
    key(grip, "ArrowDown")
    expect(once).toContain("Main is already last")
    expect(status()).toContain("Main is already last")
    expect(status()).not.toBe(once)
  })

  it("moves a desk from the ··· menu on select, and says so once the menu has closed", async () => {
    const status = () => document.querySelector('[role="status"]')!
    // Whether the menu was still up when the move ran.
    const menuWhenMoved: boolean[] = []
    const reorder = desks.reorder.bind(desks)
    vi.spyOn(desks, "reorder").mockImplementation((id: string, to: number) => {
      menuWhenMoved.push(document.querySelector('[role="menu"]') !== null)
      return reorder(id, to)
    })
    // Whether the status line was hidden from readers each time its words changed.
    const hiddenWhenSaid: (Element | null)[] = []
    const watch = new MutationObserver(() =>
      hiddenWhenSaid.push(status().closest('[aria-hidden="true"]')),
    )
    watch.observe(status(), { childList: true, characterData: true, subtree: true })
    try {
      const more = byLabel("More for Main")
      act(() => more.focus())
      key(more, "Enter")
      // The open menu hides the rest of the dialog, status line included.
      expect(status().closest('[aria-hidden="true"]')).not.toBeNull()
      const down = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (m) => m.textContent === "Move down",
      )!
      act(() => down.click())
      // The move does not wait for the menu to finish closing. Only the words do.
      expect(menuWhenMoved).toEqual([true])
      expect(names()).toEqual(["Worship", "Main", "Sermon"])
      expect(status().textContent!.trim()).toBe("")

      await until(() => expect(document.activeElement).toBe(byLabel("More for Main")))
      expect(status().textContent!.trim()).toBe("Main is now 2 of 3")
      expect(hiddenWhenSaid.length).toBeGreaterThan(0)
      expect(hiddenWhenSaid.every((h) => h === null)).toBe(true)
    } finally {
      watch.disconnect()
      vi.restoreAllMocks()
    }
  })

  it("keeps ⌥2 from changing desks while a row's ··· menu is open", () => {
    const stop = startKeymap()
    try {
      key(byLabel("More for Sermon"), "Enter")
      const item = document.querySelector<HTMLElement>('[role="menuitem"]')!
      // The menu draws outside the dialog, so the dialog is not among its ancestors.
      expect(item.closest('[role="dialog"]')).toBeNull()
      act(() => {
        item.focus()
        item.dispatchEvent(
          new KeyboardEvent("keydown", {
            code: "Digit2",
            key: "™",
            altKey: true,
            bubbles: true,
            cancelable: true,
          }),
        )
      })
      expect(desks.get().activeId).toBe("main")
    } finally {
      stop()
    }
  })

  it("closes on Done", () => {
    act(() => button("Done").click())
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // Last, since the reorders here say things, and the status test above counts on
  // what was said before it.
  describe("dragging in a list taller than its box", () => {
    // Ten 40 px rows in a 120 px box at y 100, so three show at a time.
    const ROW = 40
    const TOP = 100
    const BOX = 120
    let list: HTMLOListElement

    beforeEach(() => {
      act(() => {
        for (let n = 4; n <= 10; n++) desks.create(`Desk ${n}`, "empty")
      })
      list = document.querySelector("ol")!
      let scroll = 0
      const most = 10 * ROW - BOX
      Object.defineProperty(list, "scrollTop", {
        configurable: true,
        get: () => scroll,
        set: (v: number) => (scroll = Math.min(most, Math.max(0, v))),
      })
      list.getBoundingClientRect = () => new DOMRect(0, TOP, 300, BOX)
      list.querySelectorAll<HTMLElement>("[data-desk-row]").forEach((row) => {
        row.getBoundingClientRect = () => {
          const i = desks.get().desks.findIndex((d) => d.id === row.dataset.deskRow)
          return new DOMRect(0, TOP + i * ROW - scroll, 300, ROW)
        }
      })
      Element.prototype.setPointerCapture = () => {}
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    const pointer = (el: Element, type: string, clientY: number) =>
      act(() => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY }))
      })

    it("scrolls near the bottom edge, so the last slot can be reached", async () => {
      const grip = byLabel("Move Main")
      pointer(grip, "pointerdown", TOP + 20)
      // Inside the bottom edge band.
      pointer(grip, "pointermove", TOP + BOX - 5)
      await act(() => vi.advanceTimersByTimeAsync(2000))
      expect(list.scrollTop).toBe(10 * ROW - BOX)
      pointer(grip, "pointerup", TOP + BOX - 5)
      expect(names().at(-1)).toBe("Main")
      expect(names()).toHaveLength(10)
    })

    it("scrolls back up near the top edge, and stops in the middle", async () => {
      list.scrollTop = 10 * ROW - BOX
      const grip = byLabel("Move Desk 10")
      pointer(grip, "pointerdown", TOP + BOX - 20)
      pointer(grip, "pointermove", TOP + 5)
      await act(() => vi.advanceTimersByTimeAsync(2000))
      expect(list.scrollTop).toBe(0)
      // Out of the band, a scroll by the wheel stays put.
      pointer(grip, "pointermove", TOP + BOX / 2)
      list.scrollTop = 80
      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(list.scrollTop).toBe(80)
      pointer(grip, "pointermove", TOP + 5)
      await act(() => vi.advanceTimersByTimeAsync(2000))
      expect(list.scrollTop).toBe(0)
      pointer(grip, "pointerup", TOP + 5)
      expect(names()[0]).toBe("Desk 10")
    })

    it("shows one line where the desk will land, and none once it is let go", () => {
      const grip = byLabel("Move Worship")
      const line = () => {
        const [one, ...more] = document.querySelectorAll(".h-0\\.5.bg-action")
        expect(more).toEqual([])
        if (!one) return null
        const row = one.closest<HTMLElement>("[data-desk-row]")
        return row ? desks.get().desks.find((d) => d.id === row.dataset.deskRow)!.name : "the end"
      }
      const dimmed = () =>
        names().filter((n) =>
          byLabel(`Move ${n}`).closest("[data-desk-row]")!.querySelector(".opacity-50"),
        )
      const first = names()[0]
      expect(names().indexOf("Worship")).toBeGreaterThan(0)
      expect(dimmed()).toEqual([])
      pointer(grip, "pointerdown", TOP + 60)
      pointer(grip, "pointermove", TOP + 1)
      expect(line()).toBe(first)
      expect(dimmed()).toEqual(["Worship"])
      list.scrollTop = 10 * ROW - BOX
      pointer(grip, "pointermove", TOP + BOX - 1)
      expect(line()).toBe("the end")
      pointer(grip, "pointercancel", TOP + BOX - 1)
      expect(line()).toBeNull()
      expect(dimmed()).toEqual([])
    })

    it("drops where the pointer is in the list as it is scrolled now", () => {
      const grip = byLabel("Move Main")
      pointer(grip, "pointerdown", TOP + 20)
      // A wheel scroll during the drag, then the pointer in the middle of the box.
      list.scrollTop = 200
      pointer(grip, "pointermove", TOP + 50)
      // 250 px into the list is past six row middles, so Main goes to slot 6.
      pointer(grip, "pointerup", TOP + 50)
      expect(names().indexOf("Main")).toBe(5)
    })
  })
})
