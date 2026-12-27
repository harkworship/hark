// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, exists } = vi.hoisted(() => ({
  invoke: vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>(() => Promise.resolve([])),
  exists: vi.fn<(path: string) => Promise<boolean>>(),
}))
vi.mock("@tauri-apps/plugin-fs", () => ({ exists }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { newLogo } from "@/lib/logo"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { dragAcross } from "@/test/drag-files"
import { clickInto, doubleClick, press, tabTo } from "@/test/keys"
import type { MediaItem } from "@/types"
import { menuItem, mountEnv, settle, type } from "./builder/test-helpers"
import { MediaTab } from "./media-tab"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

const clip: MediaItem = {
  id: "v1",
  kind: "video",
  src: "asset://localhost/clip.mp4",
  path: "/media/clip.mp4",
  name: "Welcome loop",
  fit: "cover",
  loop: true,
  mute: true,
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  invoke.mockClear()
  exists.mockReset()
  useMediaStore.setState({ items: [clip] })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** Render the tab, then fail the clip's thumbnail with the file there or not. */
async function failThumbnail(fileThere: boolean) {
  exists.mockResolvedValue(fileThere)
  await act(async () => root.render(<MediaTab />))
  const picture = host.querySelector("video, img")!
  await act(async () => {
    picture.dispatchEvent(new Event("error"))
  })
  for (let i = 0; i < 3; i++) await act(async () => {})
  expect(exists).toHaveBeenCalledWith(clip.path)
}

describe("a media tile that won't show", () => {
  afterEach(() => localStorage.clear())

  it("says the file is missing when it is gone", async () => {
    await failThumbnail(false)
    expect(host.textContent).toContain("File missing")
    expect(host.textContent).not.toContain("Can't play")
  })

  it("says it can't show a picture that is there, as pictures don't play", async () => {
    useMediaStore.setState({ items: [{ ...clip, kind: "image" }] })
    await failThumbnail(true)
    expect(host.textContent).toContain("Can't show this picture")
    expect(host.textContent).not.toContain("play")
  })

  it.each(["tiles", "list"])("says so beside the name in the %s view", async (view) => {
    localStorage.setItem("hark.mediaView", view)
    await failThumbnail(true)
    const row = host.querySelector("[data-row]")!
    // The thumbnail is too small for the words.
    expect(row.firstElementChild?.textContent).toBe("")
    expect(row.textContent).toContain("Can't play this file")
  })

  it("says it can't play a file that is there", async () => {
    await failThumbnail(true)
    expect(host.textContent).toContain("Can't play this file")
    expect(host.textContent).not.toContain("File missing")
  })
})

describe("files dragged over Media", () => {
  it("keep it lit while they move about in it, until they leave", async () => {
    await act(async () => root.render(<MediaTab />))
    const tab = host.firstElementChild!
    const words = "Drop images or videos to import"
    await dragAcross(tab, tab.firstElementChild!, "image/png", () =>
      expect(host.textContent).toContain(words),
    )
    expect(host.textContent).not.toContain(words)
  })
})

describe("a video tile", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("loads its picture once it scrolls into view, and keeps it", async () => {
    const watchers: ((near: boolean) => void)[] = []
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(seen: (entries: { isIntersecting: boolean }[]) => void) {
          watchers.push((near) => seen([{ isIntersecting: near }]))
        }
        observe() {}
        disconnect() {}
      },
    )
    await act(async () => root.render(<MediaTab />))
    const video = host.querySelector("video")!
    act(() => watchers[0]?.(false))
    expect(video.getAttribute("src")).toBeNull()
    act(() => watchers[0]?.(true))
    expect(video.getAttribute("src")).toBe(clip.src)
    act(() => watchers[0]?.(false))
    expect(video.getAttribute("src")).toBe(clip.src)
  })
})

const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.title === name)!

describe("Add to schedule", () => {
  afterEach(() => useScheduleStore.setState({ items: [] }))

  it("says it was added, and says so when it was there already", async () => {
    island.reset()
    await act(async () => root.render(<MediaTab />))
    await act(async () => button("Add to schedule").click())
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(island.get().notice).toMatchObject({
      title: "Added to the schedule",
      detail: "Welcome loop",
    })
    await act(async () => button("Add to schedule").click())
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(island.get().notice?.title).toBe("Already in the schedule")
  })
})

describe("removing a file", () => {
  const question = () => document.querySelector('[role="alertdialog"]')
  const remove = async () => {
    await act(async () => root.render(<MediaTab />))
    await act(async () => button("Remove from library").click())
  }
  const files = () => useMediaStore.getState().items.map((m) => m.name)

  afterEach(() => {
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
  })

  it("goes at once when nothing uses it", async () => {
    await remove()
    expect(question()).toBeNull()
    expect(files()).toEqual([])
  })

  it("takes one file for a double click, not the next one too", async () => {
    const next = { ...clip, id: "next", name: "Offering" }
    useMediaStore.setState({ items: [clip, next] })
    await act(async () => root.render(<MediaTab />))
    // The next file moves up, so its button is under the second press.
    for (const detail of [1, 2]) {
      const press = new MouseEvent("click", { bubbles: true, detail })
      await act(async () => button("Remove from library").dispatchEvent(press))
    }
    expect(files()).toEqual(["Offering"])
  })

  it("asks first when it is in the schedule", async () => {
    useScheduleStore.getState().addMedia(clip)
    await remove()
    expect(files()).toEqual(["Welcome loop"])
    expect(question()!.textContent).toContain("Welcome loop")
    expect(question()!.textContent).toContain("Its row in the schedule stays")
    expect(question()!.textContent).not.toContain("on screen")
    const yes = [...question()!.querySelectorAll("button")].find((b) => b.textContent === "Remove")!
    await act(async () => yes.click())
    expect(files()).toEqual([])
  })

  it("asks first when it is on screen", async () => {
    scheduleActions.cueMedia(clip)
    scheduleActions.commitLive()
    await remove()
    expect(files()).toEqual(["Welcome loop"])
    expect(question()!.textContent).toContain("It is on screen now")
  })
})

describe("the logo in Media", () => {
  const question = () => document.querySelector('[role="alertdialog"]')
  const row = () => host.querySelector<HTMLElement>("[data-row]")!
  const useAsLogo = () => {
    act(() => void row().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })))
    return menuItem("Use as logo")!
  }

  beforeEach(mountEnv)
  afterEach(() => {
    useSettingsStore.setState({ logo: null })
    localStorage.clear()
    island.reset()
  })

  it.each(["medium", "list"])(
    "is set from the menu and marked in %s, and Undo unsets it",
    async (view) => {
      localStorage.setItem("hark.mediaView", view)
      const before = useBroadcastStore.getState()
      await act(async () => root.render(<MediaTab />))
      expect(row().textContent).not.toContain("Logo")
      const item = useAsLogo()
      await act(async () => item.click())
      await settle()
      expect(useSettingsStore.getState().logo).toMatchObject({ kind: "media", id: "v1" })
      expect(row().textContent).toContain("Logo")
      expect(useBroadcastStore.getState()).toBe(before)
      const notice = island.get().notice!
      expect(notice.title).toBe("Welcome loop is now your logo")
      expect(useAsLogo().getAttribute("aria-disabled")).toBe("true")

      act(() => notice.action!.run())
      expect(useSettingsStore.getState().logo).toBeNull()
      expect(row().textContent).not.toContain("Logo")
    },
  )

  it("is asked about before it leaves the Library", async () => {
    useSettingsStore.setState({ logo: newLogo("media", "v1") })
    await act(async () => root.render(<MediaTab />))
    await act(async () => button("Remove from library").click())
    expect(useMediaStore.getState().items).toHaveLength(1)
    expect(question()!.textContent).toContain("It's your logo")
    expect(question()!.textContent).toContain("You can't undo this.")
  })
})

describe("a double-click on a media tile", () => {
  const twice = (el: Element) => act(async () => doubleClick(el))
  const onScreen = () => useBroadcastStore.getState().program

  beforeEach(() => useBroadcastStore.getState().clearProgram())
  afterEach(() => {
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [] })
    localStorage.clear()
  })

  it("shows it", async () => {
    await act(async () => root.render(<MediaTab />))
    await twice(host.querySelector('[draggable="true"]')!)
    expect(onScreen()).not.toBeNull()
  })

  it.each(["large", "list"])(
    "shows nothing on a button or in the name, in the %s view",
    async (view) => {
      localStorage.setItem("hark.mediaView", view)
      await act(async () => root.render(<MediaTab />))
      await twice(button("Add to schedule"))
      await act(async () => button("Rename").click())
      await twice(host.querySelector("input:not([type=file])")!)
      expect(onScreen()).toBeNull()
    },
  )
})

describe("the views of the media library", () => {
  afterEach(() => localStorage.clear())

  // A row says what kind of file it is beside a small picture. A tile is the picture.
  it.each([
    ["large", "tiles"],
    ["medium", "tiles"],
    ["small", "tiles"],
    ["tiles", "rows"],
    ["list", "rows"],
  ])("draws the %s view as %s", async (view, drawn) => {
    localStorage.setItem("hark.mediaView", view)
    await act(async () => root.render(<MediaTab />))
    const file = host.querySelector('[draggable="true"]')!
    expect(file.classList.contains("aspect-video")).toBe(drawn === "tiles")
    expect([...file.querySelectorAll("span")].some((s) => s.textContent === "video")).toBe(
      drawn === "rows",
    )
  })
})

it("lists the file added last first, whatever order they came in", async () => {
  const added = [2, 3, 1].map((n) => ({ ...clip, id: `f${n}`, name: `File ${n}`, addedAt: n }))
  useMediaStore.setState({ items: added })
  await act(async () => root.render(<MediaTab />))
  const shown = [...host.querySelectorAll<HTMLElement>("[data-row]")].map((r) => r.dataset.row)
  expect(shown).toEqual(["f3", "f2", "f1"])
})

describe("the media library from the keyboard", () => {
  let stopKeys: () => void
  const drawn = new Set<string>()
  const picture = (id: string): MediaItem => ({
    ...clip,
    id,
    name: id,
    kind: "image",
    get src() {
      drawn.add(id)
      return ""
    },
  })
  const tile = (id: string) => host.querySelector<HTMLElement>(`[data-row="${id}"]`)!
  const focused = () => (document.activeElement as HTMLElement).dataset.row
  const files = () => useMediaStore.getState().items.map((m) => m.name)
  const inPreview = () => useBroadcastStore.getState().previewMedia?.name
  const onScreen = () => useBroadcastStore.getState().programMedia?.name
  const key = (name: string) => act(async () => void press(document.activeElement!, name))
  const menuOn = (id: string) =>
    act(() => void tile(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })))
  /** Lay the tiles out in rows of `columns`, which jsdom doesn't. */
  const columns = (columns: number) =>
    ["a", "b", "c", "d", "e"].forEach((id, i) => {
      Object.defineProperty(tile(id), "offsetTop", { value: Math.floor(i / columns) * 90 })
      Object.defineProperty(tile(id), "offsetLeft", { value: (i % columns) * 160 })
    })

  beforeEach(async () => {
    mountEnv()
    stopKeys = startKeymap()
    localStorage.setItem("hark.mediaView", "medium")
    localStorage.setItem("hark.mediaSort", "name")
    useMediaStore.setState({ items: ["a", "b", "c", "d", "e"].map(picture) })
    // One picture on screen and another in Preview, for a stray Take to be seen.
    scheduleActions.cueMedia({ ...clip, id: "room", name: "room" })
    scheduleActions.commitLive()
    scheduleActions.cueMedia({ ...clip, id: "next", name: "next" })
    await act(async () => root.render(<MediaTab />))
  })
  afterEach(() => {
    stopKeys()
    localStorage.clear()
    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.getState().setPreview(null)
    useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
  })

  it("is one Tab stop, and the arrows move by tile and by line", async () => {
    columns(3)
    expect([...host.querySelectorAll('[data-row][tabindex="0"]')]).toEqual([tile("a")])
    act(() => tabTo(tile("a")))
    await key("ArrowRight")
    expect(focused()).toBe("b")
    await key("ArrowDown")
    expect(focused()).toBe("e")
    await key("ArrowUp")
    expect(focused()).toBe("b")
    await key("End")
    expect(focused()).toBe("e")
    await key("ArrowDown")
    expect(focused()).toBe("e")
    await key("Home")
    expect(focused()).toBe("a")
    // Straight down from the last column lands on the shorter line under it.
    await key("ArrowRight")
    await key("ArrowRight")
    await key("ArrowDown")
    expect(focused()).toBe("e")
    expect([inPreview(), onScreen()]).toEqual(["next", "room"])
  })

  it.each([
    ["Enter", "Enter"],
    ["Space", " "],
  ])("%s puts the tile in Preview, and nothing on screen", async (_name, pressed) => {
    act(() => tabTo(tile("a")))
    await key("ArrowRight")
    await key(pressed)
    expect([inPreview(), onScreen()]).toEqual(["b", "room"])
  })

  it("leaves Space to the page after a click on a tile", async () => {
    await act(async () => clickInto(tile("b")))
    await key(" ")
    expect(onScreen()).toBe("b")
  })

  it("renames from the menu, and the keys come back to the tile", async () => {
    act(() => tabTo(tile("a")))
    menuOn("a")
    await act(async () => menuItem("Rename")!.click())
    await settle()
    const field = document.activeElement as HTMLInputElement
    expect(field.tagName).toBe("INPUT")
    type(field, "Aisle")
    await key("Enter")
    expect(files()[0]).toBe("Aisle")
    expect(focused()).toBe("a")
    await key(" ")
    expect([inPreview(), onScreen()]).toEqual(["Aisle", "room"])
  })

  it("moves focus on when a tile is removed, asked about or not", async () => {
    act(() => tabTo(tile("a")))
    menuOn("a")
    await act(async () => menuItem("Remove from library")!.click())
    await settle()
    expect(files()).toEqual(["b", "c", "d", "e"])
    expect(focused()).toBe("b")

    const inSchedule = useMediaStore.getState().items[0]!
    await act(async () => void useScheduleStore.getState().addMedia(inSchedule))
    const answer = async (label: string) => {
      menuOn("b")
      await act(async () => menuItem("Remove from library")!.click())
      await settle()
      const buttons = document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')
      await act(async () => [...buttons].find((b) => b.textContent === label)!.click())
      await settle()
    }
    await answer("Keep it")
    expect(focused()).toBe("b")
    await answer("Remove")
    expect(files()).toEqual(["c", "d", "e"])
    expect(focused()).toBe("c")
    await key(" ")
    expect([inPreview(), onScreen()]).toEqual(["c", "room"])
  })

  it("draws only the tiles focus leaves and reaches", async () => {
    act(() => tabTo(tile("a")))
    drawn.clear()
    await key("End")
    expect(focused()).toBe("e")
    expect(drawn).toEqual(new Set(["a", "e"]))
  })
})
