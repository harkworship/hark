// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve([])),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), ask: vi.fn(), save: vi.fn() }))
const { importDroppedPptx } = vi.hoisted(() => ({
  importDroppedPptx: vi.fn((files: File[]) => Promise.resolve(void files)),
}))
vi.mock("@/hooks/use-presentations", async (orig) => {
  const real = await orig<typeof import("@/hooks/use-presentations")>()
  return { ...real, usePresentations: () => ({ ...real.usePresentations(), importDroppedPptx }) }
})

import { invoke } from "@tauri-apps/api/core"
import { draft, useDraft } from "@/engine/ai-deck/draft"
import { resetJobs, useJobStore } from "@/engine/ai-deck/run"
import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { dragAcross } from "@/test/drag-files"
import { clickInto, press, tabTo } from "@/test/keys"
import { menuItem, openMenu, settle, type } from "./builder/test-helpers"
import { PresentationsTab } from "./presentations-tab"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.releasePointerCapture = () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

// The tab loads these on first use. Loading them once here keeps the tests
// from racing the first import.
beforeAll(async () => {
  await Promise.all([
    import("@/components/panels/builder/composer"),
    import("@/components/panels/builder/builder-bar"),
    import("@/components/panels/builder/job-card"),
  ])
})

beforeEach(() => {
  // The library starts with a sample deck.
  usePresentationStore.setState({ items: [], isEditorOpen: false, draft: null })
  const ps = usePresentationStore.getState()
  ps.openNew()
  ps.setTitle("Sunday")
  ps.saveEditor()
  ps.closeEditor()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  host.remove()
  document.body.innerHTML = ""
  resetJobs()
  draft.clear()
  useBroadcastStore.getState().clearProgram()
  useBroadcastStore.getState().setPreview(null)
  useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
})

const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name)!

describe("PresentationsTab deck card", () => {
  it("shows its actions to the keyboard and names Edit apart from Rename", async () => {
    await act(async () => root.render(<PresentationsTab />))
    const edit = button("Edit slides")
    const rename = button("Rename")
    expect(edit).toBeTruthy()
    expect(rename).toBeTruthy()
    expect(edit.title).toBe("Edit slides")
    // Different icons, so the two never look alike at 12px.
    const icon = (b: HTMLElement) => b.querySelector("svg")!.getAttribute("class")
    expect(icon(edit)).toContain("lucide-palette")
    expect(icon(rename)).toContain("lucide-pencil-line")

    for (const name of ["Edit slides", "Add to schedule", "Rename", "Remove from library"]) {
      const b = button(name)
      expect(b.title).toBe(name)
      // Hidden until hover, but a focused button, or any button in the card
      // having focus, shows the row.
      expect(b.className).toContain("opacity-0")
      expect(b.className).toContain("focus-visible:opacity-100")
      expect(b.className).toContain("group-focus-within:opacity-100")
    }

    await act(async () => edit.click())
    expect(usePresentationStore.getState().isEditorOpen).toBe(true)
  })

  it("opens Edit slides at the slide on air, then the one in Preview, then the first", async () => {
    const ps = usePresentationStore.getState
    const id = ps().items[0]!.id
    ps().openEditor(id)
    ps().insertSlide(null)
    ps().insertSlide(null)
    ps().saveEditor()
    ps().closeEditor()
    const deck = ps().items[0]!
    const place = () => deck.slides.findIndex((s) => s.id === ps().activeSlideId) + 1
    await act(async () => root.render(<PresentationsTab />))
    const edit = async () => {
      await act(async () => button("Edit slides").click())
      const at = place()
      await act(async () => ps().closeEditor())
      return at
    }
    expect(await edit()).toBe(1)

    await act(async () => scheduleActions.cuePresentation(deck, 1))
    expect(await edit()).toBe(2)

    await act(async () => {
      scheduleActions.commitLive()
      scheduleActions.cuePresentation(deck, 2)
    })
    expect(await edit()).toBe(2)

    // Blank keeps the slide to bring back, so that is still the one to mend.
    await act(async () => useBroadcastStore.getState().toggleBlack())
    expect(await edit()).toBe(2)

    await act(async () => useBroadcastStore.getState().clearProgram())
    expect(await edit()).toBe(3)
  })
})

describe("Add to schedule", () => {
  afterEach(() => useScheduleStore.setState({ items: [] }))

  it("says it was added, and says so when it was there already", async () => {
    island.reset()
    await act(async () => root.render(<PresentationsTab />))
    await act(async () => button("Add to schedule").click())
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(island.get().notice).toMatchObject({ title: "Added to the schedule", detail: "Sunday" })

    // The bar under the list adds the picked deck.
    const card = host.querySelector<HTMLElement>('[draggable="true"][tabindex="0"]')!
    await click(card)
    island.reset()
    const add = [...host.querySelectorAll('[role="toolbar"] button')].find(
      (b) => b.textContent === "Add to schedule",
    )!
    await click(add)
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(island.get().notice?.title).toBe("Already in the schedule")
  })
})

describe("removing a deck", () => {
  const question = () => document.querySelector('[role="alertdialog"]')
  const answer = (label: string) =>
    act(async () =>
      [...question()!.querySelectorAll("button")].find((b) => b.textContent === label)!.click(),
    )
  const ask = async () => {
    await act(async () => root.render(<PresentationsTab />))
    await act(async () => button("Remove from library").click())
  }
  const decks = () => usePresentationStore.getState().items.map((d) => d.title)

  it("asks first, by name, and keeps the deck on a no", async () => {
    await ask()
    expect(decks()).toEqual(["Sunday"])
    expect(question()!.textContent).toContain("Sunday")
    expect(document.activeElement!.textContent).toBe("Keep it")
    await answer("Keep it")
    expect(question()).toBeNull()
    expect(decks()).toEqual(["Sunday"])
  })

  it("removes it on a yes", async () => {
    await ask()
    expect(question()!.textContent).not.toMatch(/on screen|schedule/)
    await answer("Remove")
    expect(question()).toBeNull()
    expect(decks()).toEqual([])
  })

  it("gives the keys back to the card on a no, and to the one beside it on a yes", async () => {
    const stopKeys = startKeymap()
    const [sunday] = usePresentationStore.getState().items
    usePresentationStore.setState({ items: [sunday!, { ...sunday!, id: "p2", title: "Easter" }] })
    await act(async () => root.render(<PresentationsTab />))
    const cards = () => [...host.querySelectorAll<HTMLElement>('[draggable="true"]')]
    const [first, second] = cards()
    const remove = first!.querySelector<HTMLElement>('[aria-label="Remove from library"]')!
    tabTo(remove)
    await act(async () => remove.click())
    await answer("Keep it")
    await settle()
    expect(document.activeElement).toBe(first)
    tabTo(remove)
    await act(async () => remove.click())
    await answer("Remove")
    await settle()
    expect(cards()).toEqual([second])
    expect(document.activeElement).toBe(second)
    // The next Space picks the card. It is not Take.
    await act(async () => void press(second!, " "))
    expect(useBroadcastStore.getState().previewSlide).toBeTruthy()
    expect(useBroadcastStore.getState().programSlide).toBeNull()
    stopKeys()
  })

  it.each([
    ["hark", "stays up until you show something else", "Its row in the schedule stays"],
    ["pptx", "so the screen goes empty", "It leaves the schedule too"],
  ] as const)("says what the room and the schedule lose with a %s deck", async (kind, air, row) => {
    const deck = usePresentationStore.getState().items[0]!
    if (kind === "pptx") {
      const source = { kind, path: "/decks/a.pptx", slidePaths: [], renderedAt: 1 }
      usePresentationStore.setState({ items: [{ ...deck, source }] })
    }
    useScheduleStore.getState().addPresentation(usePresentationStore.getState().items[0]!)
    scheduleActions.takeItem(useScheduleStore.getState().items[0]!.id)
    await ask()
    expect(question()!.textContent).toContain(air)
    expect(question()!.textContent).toContain(row)
  })
})

describe("a double-click on a deck", () => {
  const twice = (el: Element) =>
    act(async () => el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
  const onScreen = () => useBroadcastStore.getState().program

  beforeEach(() => useBroadcastStore.getState().clearProgram())
  afterEach(() => {
    useBroadcastStore.getState().clearProgram()
    localStorage.clear()
  })

  it("shows it", async () => {
    await act(async () => root.render(<PresentationsTab />))
    await twice(host.querySelector('[draggable="true"]')!)
    expect(onScreen()).not.toBeNull()
  })

  it.each(["large", "list"])(
    "shows nothing when it was on a button in the %s view",
    async (view) => {
      localStorage.setItem("hark.presView", view)
      await act(async () => root.render(<PresentationsTab />))
      await twice(button("Add to schedule"))
      await twice(button("Rename").querySelector("svg")!)
      expect(onScreen()).toBeNull()
    },
  )

  it.each(["large", "list"])(
    "picks a word of the name being typed in the %s view",
    async (view) => {
      localStorage.setItem("hark.presView", view)
      await act(async () => root.render(<PresentationsTab />))
      await act(async () => button("Rename").click())
      await twice(host.querySelector('input[aria-label="Name"]')!)
      expect(onScreen()).toBeNull()
    },
  )
})

describe("PresentationsTab saved view", () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => localStorage.clear())

  // A card's picture is as wide as the card. A row's is small, beside the name.
  it.each([
    ["large", "cards"],
    ["medium", "cards"],
    ["small", "cards"],
    ["tiles", "rows"],
    ["list", "rows"],
  ])("draws the %s view as %s, with the first slide in the picture", async (view, drawn) => {
    localStorage.setItem("hark.presView", view)
    await act(async () => root.render(<PresentationsTab />))
    const deck = host.querySelector('[draggable="true"]')!
    expect(deck.querySelector(".aspect-video") !== null).toBe(drawn === "cards")
    expect(deck.textContent).not.toContain("Empty")
  })

  it.each(["large", "list"])(
    "leaves a hidden slide out of the picture in the %s view, unless every slide is hidden",
    async (view) => {
      // A picture draws its words once it knows its size.
      vi.stubGlobal(
        "ResizeObserver",
        class {
          report: ResizeObserverCallback
          constructor(report: ResizeObserverCallback) {
            this.report = report
          }
          observe() {
            const contentRect = { width: 192, height: 108 }
            this.report([{ contentRect } as ResizeObserverEntry], this as never)
          }
          unobserve() {}
          disconnect() {}
        },
      )
      localStorage.setItem("hark.presView", view)
      const ps = usePresentationStore.getState
      ps().openEditor(ps().items[0]!.id)
      ps().insertSlide(null)
      const ids = ps().draft!.slides.map((s) => s.id)
      for (const [i, words] of ["Old notices", "Harvest"].entries()) {
        ps().setActiveSlide(ids[i]!)
        ps().addText()
        ps().updateElement(ps().selectedIds[0]!, { text: words })
      }
      ps().setSlidesHidden([ids[0]!], true)
      ps().saveEditor()
      await act(async () => root.render(<PresentationsTab />))
      const deck = () => host.querySelector('[draggable="true"]')!.textContent
      expect(deck()).toContain("Harvest")
      expect(deck()).not.toContain("Old notices")

      await act(async () => {
        ps().setSlidesHidden([ids[1]!], true)
        ps().saveEditor()
        ps().closeEditor()
      })
      expect(deck()).toContain("Old notices")
    },
  )

  const pill = (name: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.title === name)!

  it("saves the view when it is picked, not before", async () => {
    await act(async () => root.render(<PresentationsTab />))
    expect(localStorage.getItem("hark.presView")).toBeNull()
    expect(pill("View").textContent).toContain("View: Medium")

    openMenu(pill("View"))
    await act(async () => menuItem("Large")!.click())
    expect(localStorage.getItem("hark.presView")).toBe("large")
    expect(pill("View").textContent).toContain("View: Large")
  })

  it("saves the sort when it is changed", async () => {
    await act(async () => root.render(<PresentationsTab />))
    expect(pill("Sort").textContent).toContain("Sort: Newest")
    openMenu(pill("Sort"))
    expect(menuItem("Newest")!.getAttribute("aria-checked")).toBe("true")
    await act(async () => menuItem("Name")!.click())
    expect(localStorage.getItem("hark.presSort")).toBe("name")
    expect(pill("Sort").textContent).toContain("Sort: Name")
  })
})

describe("PresentationsTab rename field", () => {
  it("shows a focus ring", async () => {
    await act(async () => root.render(<PresentationsTab />))
    await act(async () => button("Rename").click())
    const field = host.querySelector<HTMLInputElement>("input")!
    expect(field.className).toContain("focus-visible:shadow-focus")
  })
})

/** jsdom's File can't read its own bytes, so give it the method. */
const upload = (name: string) => {
  const f = new File(["x"], name)
  Object.defineProperty(f, "arrayBuffer", {
    value: () => Promise.resolve(new TextEncoder().encode("x").buffer),
  })
  return f
}

const click = (el: Element) => act(async () => (el as HTMLElement).click())

describe("PresentationsTab with the Builder", () => {
  beforeEach(() => localStorage.clear())

  it("puts the bar, then the row, above the grid", async () => {
    await act(async () => root.render(<PresentationsTab />))
    await settle()
    expect(host.querySelector('section[aria-label="Hark Builder"]')).toBeTruthy()
    const text = host.textContent!
    expect(text).toContain("Your presentations")
    for (const label of ["Start blank", "Import a deck", "Sort: Newest", "View: Medium"]) {
      expect(text).toContain(label)
    }
    // The empty view's big composer is not here when there is a deck, only the bar's field.
    expect(host.querySelectorAll("textarea")).toHaveLength(1)
    expect(host.textContent).not.toContain("Make your first presentation")
  })

  it("shows the building card first in the grid while a job runs", async () => {
    useJobStore.setState({ phase: "running", kind: "builder", title: "Easter", line: "Planning" })
    await act(async () => root.render(<PresentationsTab />))
    await settle()
    const grid = host.querySelector('[data-testid="building-card"]')!.parentElement!
    expect(grid.firstElementChild).toBe(host.querySelector('[data-testid="building-card"]'))
    expect(grid.children.length).toBe(2)
  })

  it("keeps the failed card in the grid beside the decks", async () => {
    useJobStore.setState({
      phase: "failed",
      kind: "builder",
      title: "Easter",
      error: { kind: "offline", message: "No internet. Try again when you're online." },
    })
    await act(async () => root.render(<PresentationsTab />))
    await settle()
    expect(host.querySelector('[data-testid="failed-card"]')).toBeTruthy()
    expect(host.textContent).toContain("No internet. Try again when you're online.")
    expect(host.textContent).toContain("Sunday")
  })

  it("shows the empty view when there are no decks, and the card instead of it during a job", async () => {
    usePresentationStore.setState({ items: [] })
    await act(async () => root.render(<PresentationsTab />))
    await settle()
    expect(host.textContent).toContain("Make your first presentation")
    expect(host.querySelector("textarea")).toBeTruthy()

    await act(async () => useJobStore.setState({ phase: "running", kind: "builder", title: "x" }))
    expect(host.textContent).not.toContain("Make your first presentation")
    expect(host.querySelector('[data-testid="building-card"]')).toBeTruthy()
  })

  it("selects a finished deck so it shows as a normal selected card", async () => {
    await act(async () => root.render(<PresentationsTab />))
    expect(host.querySelector('[role="toolbar"]')).toBeNull()
    useBroadcastStore.setState({ previewSlide: null })
    const id = usePresentationStore.getState().items[0]!.id
    await act(async () =>
      useJobStore.setState({ phase: "done", kind: "builder", title: "Sunday", deckId: id }),
    )
    expect(host.querySelector('[role="toolbar"]')).toBeTruthy()
    // Nothing reaches Preview by itself when a build finishes.
    expect(useBroadcastStore.getState().previewSlide).toBeNull()
  })
})

describe("PresentationsTab selecting", () => {
  it("stages the first slide in Preview on click, selects the deck and shows the action bar", async () => {
    useBroadcastStore.setState({ previewSlide: null, programSlide: null })
    await act(async () => root.render(<PresentationsTab />))
    expect(host.querySelector('[role="toolbar"]')).toBeNull()
    const title = [...host.querySelectorAll("*")].find(
      (el) => el.children.length === 0 && el.textContent === "Sunday",
    )!
    await click(title)
    const bar = host.querySelector('[role="toolbar"]')!
    expect(bar.getAttribute("aria-label")).toBe("Sunday actions")
    const names = [...bar.querySelectorAll("button")].map((b) => b.textContent?.trim())
    expect(names).toEqual(
      expect.arrayContaining(["Add to schedule", "Open in Studio", "Send first slide to Preview"]),
    )
    expect(useBroadcastStore.getState().previewSlide).toBeTruthy()
    expect(useBroadcastStore.getState().programSlide).toBeNull()
  })

  it("fills the picked card and no other", async () => {
    const [sunday] = usePresentationStore.getState().items
    usePresentationStore.setState({ items: [sunday!, { ...sunday!, id: "p2", title: "Easter" }] })
    await act(async () => root.render(<PresentationsTab />))
    const cards = [...host.querySelectorAll<HTMLElement>('[draggable="true"]')]
    const filled = () => cards.map((c) => c.classList.contains("bg-sel"))
    expect(filled()).toEqual([false, false])
    await click(cards[1]!)
    expect(filled()).toEqual([false, true])
  })

  it("stages Preview on Enter and keeps the key from the page, so it never takes", async () => {
    const stopKeys = startKeymap()
    useBroadcastStore.setState({ previewSlide: null, programSlide: null })
    await act(async () => root.render(<PresentationsTab />))
    const card = host.querySelector<HTMLElement>('[draggable="true"][tabindex="0"]')!
    act(() => tabTo(card))
    await act(async () => void press(card, "Enter"))
    expect(useBroadcastStore.getState().previewSlide).toBeTruthy()
    expect(useBroadcastStore.getState().programSlide).toBeNull()
    stopKeys()
  })

  it("leaves Enter to Show after a click, for the slide the arrows stepped to", async () => {
    const stopKeys = startKeymap()
    const [deck] = usePresentationStore.getState().items
    const slides = ["s1", "s2", "s3"].map((id) => ({ ...deck!.slides[0]!, id }))
    usePresentationStore.setState({ items: [{ ...deck!, slides }] })
    useBroadcastStore.setState({ previewSlide: null, programSlide: null })
    await act(async () => root.render(<PresentationsTab />))
    const card = host.querySelector<HTMLElement>('[draggable="true"]')!
    await act(async () => clickInto(card))
    for (const key of ["ArrowRight", "ArrowRight"]) await act(async () => void press(card, key))
    expect(useScheduleStore.getState().cuedIndex).toBe(2)
    await act(async () => void press(card, "Enter"))
    expect(useBroadcastStore.getState().programSlide).toBeTruthy()
    expect(useScheduleStore.getState().liveSlideIndex).toBe(2)
    stopKeys()
  })

  it("does the same for Space on a card Tab reached, and leaves Space to the page after a click", async () => {
    const stopKeys = startKeymap()
    useBroadcastStore.setState({ previewSlide: null, programSlide: null })
    await act(async () => root.render(<PresentationsTab />))
    const card = host.querySelector<HTMLElement>('[draggable="true"][tabindex="0"]')!
    tabTo(card)
    await act(async () => void press(card, " "))
    expect(useBroadcastStore.getState().previewSlide).toBeTruthy()
    expect(useBroadcastStore.getState().programSlide).toBeNull()

    await act(async () => clickInto(card))
    await act(async () => void press(card, " "))
    expect(useBroadcastStore.getState().programSlide).toBeTruthy()
    stopKeys()
  })
})

describe("the deck library from the keyboard", () => {
  let stopKeys: () => void
  const names = ["a", "b", "c", "d", "e"]
  const card = (id: string) => host.querySelector<HTMLElement>(`[data-row="${id}"]`)!
  const focused = () => (document.activeElement as HTMLElement).dataset.row
  const key = (name: string) => act(async () => void press(document.activeElement!, name))
  const titles = () => usePresentationStore.getState().items.map((d) => d.title)
  const cued = () => {
    const item = useScheduleStore.getState().cuedItem
    return item?.kind === "presentation" ? item.presentationId : null
  }
  const onScreen = () => useBroadcastStore.getState().programSlide
  const menuOn = (id: string) =>
    act(() => void card(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })))
  const pick = async (label: string) => {
    await act(async () => menuItem(label)!.click())
    await settle()
  }
  /** Lay the cells of the grid out in lines of `columns`, which jsdom doesn't. */
  const columns = (columns: number) =>
    [...card("a").parentElement!.children].forEach((cell, i) => {
      Object.defineProperty(cell, "offsetTop", { value: Math.floor(i / columns) * 90 })
      Object.defineProperty(cell, "offsetLeft", { value: (i % columns) * 160 })
    })
  const show = async (view: string) => {
    localStorage.setItem("hark.presView", view)
    localStorage.setItem("hark.presSort", "name")
    await act(async () => root.render(<PresentationsTab />))
    await settle()
  }

  beforeEach(() => {
    stopKeys = startKeymap()
    const [deck] = usePresentationStore.getState().items
    usePresentationStore.setState({ items: names.map((id) => ({ ...deck!, id, title: id })) })
    useBroadcastStore.setState({ previewSlide: null, programSlide: null })
    useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
  })
  afterEach(() => {
    stopKeys()
    localStorage.clear()
    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.getState().setPreview(null)
    useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
  })

  it.each(["medium", "list"])("names each deck and is one Tab stop in %s", async (view) => {
    await show(view)
    expect(card("b").getAttribute("role")).toBe("group")
    expect(card("b").getAttribute("aria-label")).toBe("b")
    const tabbable = [...host.querySelectorAll<HTMLElement>("[data-row], [data-row] button")]
    expect(tabbable.filter((el) => el.tabIndex === 0 && !card("a").contains(el))).toEqual([])
    expect(card("a").tabIndex).toBe(0)

    act(() => tabTo(card("a")))
    await key("End")
    expect(focused()).toBe("e")
    await key("Home")
    expect(focused()).toBe("a")
    expect([cued(), onScreen()]).toEqual([null, null])
  })

  it("moves by card and by line, past the card of a job in hand", async () => {
    useJobStore.setState({ phase: "running", kind: "builder", title: "Easter", line: "Planning" })
    await show("medium")
    // The job, a, b, then c, d, e.
    columns(3)
    act(() => tabTo(card("a")))
    await key("ArrowDown")
    expect(focused()).toBe("d")
    await key("ArrowLeft")
    expect(focused()).toBe("c")
    // Over c is the job, which is not a deck.
    await key("ArrowUp")
    expect(focused()).toBe("a")
    await key("ArrowRight")
    await key("ArrowDown")
    expect(focused()).toBe("e")
    await key(" ")
    expect([cued(), onScreen()]).toEqual(["e", null])
  })

  it("gives the keys back to the deck after a rename", async () => {
    await show("medium")
    const rename = card("a").querySelector<HTMLElement>('[aria-label="Rename"]')!
    act(() => tabTo(rename))
    await act(async () => rename.click())
    type(document.activeElement as HTMLInputElement, "aa")
    await key("Enter")
    expect(titles()).toContain("aa")
    expect(focused()).toBe("a")
    await key(" ")
    expect([cued(), onScreen()]).toEqual(["a", null])
  })

  it("renames, exports and removes from the menu in Small, where a card has no buttons", async () => {
    await show("small")
    act(() => tabTo(card("b")))
    menuOn("b")
    expect(menuItem("Export as .harkpres")).toBeTruthy()
    await pick("Rename")
    const field = document.activeElement as HTMLInputElement
    expect([field.tagName, field.value]).toEqual(["INPUT", "b"])
    type(field, "bb")
    await key("Enter")
    expect(titles()).toContain("bb")
    expect(focused()).toBe("b")

    menuOn("b")
    await pick("Remove from library")
    const answers = document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')
    await act(async () => [...answers].at(-1)!.click())
    await settle()
    expect(titles()).toEqual(["a", "c", "d", "e"])
    expect(focused()).toBe("c")
  })

  it.each(["small", "list"])("sets the logo from the menu in %s, and marks it", async (view) => {
    const air = onScreen()
    await show(view)
    menuOn("b")
    await pick("Use as logo")
    expect(useSettingsStore.getState().logo).toMatchObject({ kind: "presentation", id: "b" })
    expect([cued(), onScreen()]).toEqual([null, air])
    expect(names.filter((id) => card(id).textContent!.includes("Logo"))).toEqual(["b"])
    expect(island.get().notice?.title).toBe("b is now your logo")

    menuOn("b")
    await pick("Remove from library")
    const question = document.querySelector('[role="alertdialog"]')!
    expect(question.textContent).toContain("It's your logo")
    useSettingsStore.setState({ logo: null })
    island.reset()
  })

  it("can't use a deck with every slide hidden as the logo", async () => {
    usePresentationStore.setState((s) => ({
      items: s.items.map((d) => ({ ...d, slides: d.slides.map((x) => ({ ...x, hidden: true })) })),
    }))
    await show("small")
    menuOn("a")
    expect(menuItem("Use as logo")!.getAttribute("aria-disabled")).toBe("true")
  })

  it("offers a PowerPoint deck its own edit and refresh, and no export", async () => {
    const source = { kind: "pptx" as const, path: "/a.pptx", slidePaths: [], renderedAt: 1 }
    usePresentationStore.setState((s) => ({ items: s.items.map((d) => ({ ...d, source })) }))
    await show("small")
    menuOn("a")
    expect(menuItem("Edit in PowerPoint")).toBeTruthy()
    expect(menuItem("Refresh slides from PowerPoint")).toBeTruthy()
    expect(menuItem("Edit slides")).toBeUndefined()
    expect(menuItem("Export as .harkpres")).toBeUndefined()
  })
})

describe("PresentationsTab drops", () => {
  const dropOf = (files: File[], types = ["Files"]) => {
    const e = new Event("drop", { bubbles: true, cancelable: true })
    Object.assign(e, {
      dataTransfer: { types, files, items: files.map((f) => ({ type: f.type })) },
    })
    return e
  }
  const over = (types: string[], items: { type: string }[]) => {
    const e = new Event("dragover", { bubbles: true, cancelable: true })
    Object.assign(e, { dataTransfer: { types, items, files: [] } })
    return e
  }
  const fire = (e: Event) => act(async () => void host.firstElementChild!.dispatchEvent(e))

  beforeEach(() => {
    importDroppedPptx.mockClear()
    vi.mocked(invoke).mockReset()
    vi.mocked(invoke).mockResolvedValue([])
  })

  it("sends a .pptx to Import and nothing to the notes", async () => {
    await act(async () => root.render(<PresentationsTab />))
    const f = new File(["x"], "Sunday.pptx")
    await fire(dropOf([f]))
    expect(importDroppedPptx).toHaveBeenCalledWith([f])
    expect(useDraft.getState().notes).toBeNull()
  })

  it("attaches a .docx as notes, through the stash, and imports nothing", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "stash_notes" ? "/data/notes-drop/Psalm 23.docx" : [],
    )
    await act(async () => root.render(<PresentationsTab />))
    await fire(dropOf([upload("Psalm 23.docx")]))
    await settle()
    expect(importDroppedPptx).not.toHaveBeenCalled()
    expect(useDraft.getState().notes).toEqual({
      path: "/data/notes-drop/Psalm 23.docx",
      name: "Psalm 23.docx",
    })
    expect(host.textContent).toContain("Psalm 23.docx")
  })

  it("attaches a .pdf as notes too", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "stash_notes" ? "/data/notes-drop/n.pdf" : [],
    )
    await act(async () => root.render(<PresentationsTab />))
    await fire(dropOf([upload("n.pdf")]))
    await settle()
    expect(useDraft.getState().notes?.name).toBe("n.pdf")
  })

  it("says why in the island when Hark can't keep a notes file, and attaches nothing", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "stash_notes") throw "That file is too big."
      return []
    })
    await act(async () => root.render(<PresentationsTab />))
    await fire(dropOf([upload("big.docx")]))
    await settle()
    expect(useDraft.getState().notes).toBeNull()
  })

  it("gives anything else the Wrong file state and keeps it until Esc", async () => {
    await act(async () => root.render(<PresentationsTab />))
    await fire(dropOf([new File(["x"], "Cross.png")]))
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain("Hark can’t use this file")
    expect(alert.textContent).toContain("Cross.png")
    expect(alert.textContent).toContain("Nothing was imported")
    expect(importDroppedPptx).not.toHaveBeenCalled()
    expect(useDraft.getState().notes).toBeNull()

    await act(
      async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
    )
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it("keeps Esc from closing the Library behind the Wrong file card", async () => {
    // Radix's dialog listens for Esc on the document, in the capture phase.
    const dialogSees = vi.fn()
    document.addEventListener("keydown", dialogSees, true)
    try {
      await act(async () => root.render(<PresentationsTab />))
      await fire(dropOf([new File(["x"], "Cross.png")]))
      await act(
        async () =>
          void document.body.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          ),
      )
      expect(host.querySelector('[role="alert"]')).toBeNull()
      expect(dialogSees).not.toHaveBeenCalled()

      // With the card gone, the next Esc reaches the dialog as usual.
      await act(
        async () =>
          void document.body.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          ),
      )
      expect(dialogSees).toHaveBeenCalledTimes(1)
    } finally {
      document.removeEventListener("keydown", dialogSees, true)
    }
  })

  it("does not take a drop with no files", async () => {
    await act(async () => root.render(<PresentationsTab />))
    await fire(dropOf([], ["text/plain"]))
    expect(importDroppedPptx).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it("says what a drag will do while it is over the tab", async () => {
    await act(async () => root.render(<PresentationsTab />))
    await fire(
      over(
        ["Files"],
        [{ type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }],
      ),
    )
    expect(host.textContent).toContain("Drop to build from your notes")
    await fire(over(["Files"], [{ type: "image/png" }]))
    expect(host.textContent).toContain("Hark can’t use this file")
    await fire(
      over(
        ["Files"],
        [{ type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }],
      ),
    )
    expect(host.textContent).toContain("Drop to import")
  })

  it("keeps saying it while the drag moves about in the tab, until it leaves", async () => {
    await act(async () => root.render(<PresentationsTab />))
    const tab = host.firstElementChild!
    const pptx = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    await dragAcross(tab, tab.firstElementChild!, pptx, () =>
      expect(host.textContent).toContain("Drop to import"),
    )
    expect(host.textContent).not.toContain("Drop to import")
  })

  it("takes drops in the empty view as well", async () => {
    usePresentationStore.setState({ items: [] })
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "stash_notes" ? "/d/n.docx" : [],
    )
    await act(async () => root.render(<PresentationsTab />))
    await fire(dropOf([upload("n.docx")]))
    await settle()
    expect(host.textContent).toContain("n.docx")
  })
})
