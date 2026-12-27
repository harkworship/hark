// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, exists, open } = vi.hoisted(() => ({
  invoke: vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>(),
  exists: vi.fn<(path: string) => Promise<boolean>>(),
  open: vi.fn<() => Promise<string | null>>(),
}))
vi.mock("@tauri-apps/plugin-fs", () => ({ exists }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open }))
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => p }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { mountEnv, pointerDown, settle, type } from "@/components/panels/builder/test-helpers"
import { island } from "@/engine/island"
import { toggleLogo } from "@/engine/logo"
import { newLogo } from "@/lib/logo"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useUiStore } from "@/stores/ui-store"
import type { MediaItem } from "@/types"
import { LogoWindow } from "./logo-window"

const picture: MediaItem = {
  id: "p1",
  kind: "image",
  src: "asset://localhost/church.png",
  path: "/media/church.png",
  name: "Church logo",
  fit: "contain",
  loop: false,
  mute: true,
  addedAt: 2,
}
const clip: MediaItem = {
  ...picture,
  id: "v1",
  kind: "video",
  src: "asset://localhost/clip.mp4",
  path: "/media/clip.mp4",
  name: "Welcome loop",
  addedAt: 1,
}

let root: Root
let host: HTMLElement

beforeAll(mountEnv)

/** A deck in the Library, with this many slides. */
function addDeck(title: string, slides: number) {
  const ps = usePresentationStore.getState
  ps().openNew()
  ps().setTitle(title)
  for (let i = 1; i < slides; i++) ps().insertSlide(null)
  ps().saveEditor()
  ps().closeEditor()
  return ps().items.find((d) => d.title === title)!
}

beforeEach(() => {
  exists.mockReset().mockResolvedValue(true)
  open.mockReset()
  invoke.mockReset().mockResolvedValue([])
  island.reset()
  usePresentationStore.setState({ items: [], isEditorOpen: false, draft: null })
  useMediaStore.setState({ items: [picture, clip] })
  useSettingsStore.setState({ logo: null })
  useUiStore.setState({ logoOpen: true })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ""
  island.reset()
})

async function show() {
  await act(async () => root.render(<LogoWindow />))
  await settle()
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const button = (name: string) =>
  [...dialog().querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!
const press = (name: string) =>
  act(async () => {
    button(name).click()
  })
const tiles = () => [
  ...dialog().querySelectorAll<HTMLElement>('[aria-label="Your Library"] [role="radio"]'),
]
const tile = (name: string) => tiles().find((t) => t.getAttribute("aria-label") === name)!
const pick = (name: string) => act(async () => tile(name).click())
const logo = () => useSettingsStore.getState().logo
const search = () => dialog().querySelector<HTMLInputElement>('[aria-label="Search your Library"]')!

describe("choosing a logo", () => {
  it("starts on the Library, newest first, and keeps the pick without touching a screen", async () => {
    addDeck("Easter welcome", 4)
    const before = useBroadcastStore.getState()
    await show()
    expect(dialog().textContent).toContain("Choose a logo")
    expect(tiles().map((t) => t.getAttribute("aria-label"))).toEqual([
      "Easter welcome",
      "Church logo",
      "Welcome loop",
    ])
    expect(tile("Easter welcome").textContent).toContain("4 slides")
    expect(button("Use as logo").disabled).toBe(true)

    await pick("Church logo")
    expect(dialog().textContent).toContain("Church logo · Picture")
    expect(logo()).toBeNull()
    await press("Use as logo")
    expect(logo()).toEqual({ kind: "media", id: "p1", slideSeconds: 10, sound: false })
    // The window shows it, so no notice says it again.
    expect(dialog().querySelector("h3")?.textContent).toBe("Church logo")
    expect(island.get().notice).toBeNull()
    expect(useBroadcastStore.getState()).toBe(before)
  })

  it("lists one kind, and says when a search matches nothing", async () => {
    addDeck("Easter welcome", 1)
    await show()
    const kind = (name: string) =>
      [...dialog().querySelectorAll<HTMLElement>('[aria-label="What to show"] button')].find(
        (b) => b.textContent === name,
      )!
    await act(async () => kind("Videos").click())
    expect(tiles().map((t) => t.getAttribute("aria-label"))).toEqual(["Welcome loop"])
    await act(async () => kind("All").click())
    type(search(), "WELCOME")
    expect(tiles()).toHaveLength(2)
    type(search(), "harvest")
    expect(tiles()).toHaveLength(0)
    expect(dialog().textContent).toContain('Nothing matches "harvest"')
    await press("Clear search")
    expect(search().value).toBe("")
    expect(tiles()).toHaveLength(3)
  })

  it("won't use a presentation with every slide hidden, or a file that won't open", async () => {
    const deck = addDeck("Easter welcome", 1)
    usePresentationStore.setState({
      items: [{ ...deck, slides: deck.slides.map((s) => ({ ...s, hidden: true })) }],
    })
    await show()
    await pick("Easter welcome")
    expect(dialog().textContent).toContain("Easter welcome has no slides to show.")
    expect(button("Use as logo").disabled).toBe(true)

    await act(async () => {
      tile("Church logo").querySelector("img")!.dispatchEvent(new Event("error"))
    })
    await pick("Church logo")
    expect(dialog().textContent).toContain("Hark can't show Church logo.")
    expect(button("Use as logo").disabled).toBe(true)
    await pick("Welcome loop")
    expect(button("Use as logo").disabled).toBe(false)
  })

  it("moves the pick to the tile below with the arrow", async () => {
    await show()
    // jsdom lays nothing out: put the two tiles in one column.
    tiles().forEach((t, i) => Object.defineProperty(t, "offsetTop", { value: i * 120 }))
    await pick("Church logo")
    await act(async () => {
      tile("Church logo").focus()
      tile("Church logo").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      )
    })
    expect(document.activeElement).toBe(tile("Welcome loop"))
    expect(tile("Welcome loop").getAttribute("aria-checked")).toBe("true")
  })
})

describe("importing a logo", () => {
  /** Press Import and pick a file whose copy ends when the test says. */
  async function importing(path: string) {
    let done!: (files: unknown[]) => void
    let fail!: (why: string) => void
    invoke.mockImplementation((cmd) =>
      cmd === "import_media"
        ? new Promise((yes, no) => {
            done = yes
            fail = no
          })
        : Promise.resolve(null),
    )
    open.mockResolvedValue(path)
    await press("Import")
    await settle()
    return {
      finish: () =>
        act(async () => {
          done([{ kind: "image", path: "/media/new.png", name: "New logo.png" }])
        }),
      fail: () =>
        act(async () => {
          fail("No space left on device")
        }),
    }
  }

  it("waits for the file, then has it picked", async () => {
    await show()
    const file = await importing("/usb/New logo.png")
    expect(tiles()[0]!.textContent).toContain("Adding…")
    expect(dialog().textContent).toContain("Adding New logo to your Library")
    expect(button("Use as logo").disabled).toBe(true)
    expect(button("Import").disabled).toBe(true)

    await file.finish()
    await settle()
    const added = useMediaStore.getState().items.find((m) => m.path === "/media/new.png")!
    expect(tile(added.name).getAttribute("aria-checked")).toBe("true")
    await press("Use as logo")
    expect(logo()?.id).toBe(added.id)
  })

  it("goes back to the earlier pick and says so when the file doesn't come in", async () => {
    await show()
    await pick("Church logo")
    const file = await importing("/usb/New logo.png")
    await file.fail()
    await settle()
    expect(island.get().errors.at(-1)?.title).toBe("Couldn't import New logo.png")
    expect(tile("Church logo").getAttribute("aria-checked")).toBe("true")
    expect(button("Use as logo").disabled).toBe(false)
  })

  it("leaves another pick alone when it finishes", async () => {
    await show()
    const file = await importing("/usb/New logo.png")
    await pick("Welcome loop")
    expect(button("Use as logo").disabled).toBe(false)
    await file.finish()
    await settle()
    expect(tiles()).toHaveLength(3)
    expect(tile("Welcome loop").getAttribute("aria-checked")).toBe("true")
  })
})

describe("the logo in use", () => {
  it("can be changed, and a way back leaves it as it was", async () => {
    useSettingsStore.setState({ logo: { ...newLogo("media", "v1"), sound: true } })
    await show()
    expect(dialog().querySelector("h3")?.textContent).toBe("Welcome loop")
    await press("Change")
    expect(dialog().textContent).toContain("Change the logo")
    expect(tile("Welcome loop").textContent).toContain("In use")
    await pick("Church logo")
    await press("Back to the logo")
    expect(dialog().querySelector("h3")?.textContent).toBe("Welcome loop")

    // Picking the same one again keeps how it plays.
    await press("Change")
    expect(tile("Welcome loop").getAttribute("aria-checked")).toBe("true")
    await press("Use as logo")
    expect(logo()).toMatchObject({ id: "v1", sound: true })

    await press("Change")
    await pick("Church logo")
    await press("Use as logo")
    expect(logo()).toEqual(newLogo("media", "p1"))
  })

  it("keeps how long a slide stays, counting only the slides the room sees", async () => {
    const deck = addDeck("Easter welcome", 4)
    usePresentationStore.setState({
      items: [{ ...deck, slides: deck.slides.map((s, i) => ({ ...s, hidden: i === 0 })) }],
    })
    useSettingsStore.setState({ logo: newLogo("presentation", deck.id) })
    await show()
    expect(dialog().textContent).toContain("Presentation · 3 slides")
    const seconds = dialog().querySelector<HTMLElement>("#logo-seconds")!
    expect(seconds.textContent).toBe("10 seconds")
    pointerDown(seconds)
    await act(async () => {
      const option = [...document.querySelectorAll('[role="option"]')].find(
        (o) => o.textContent === "20 seconds",
      )!
      option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(logo()?.slideSeconds).toBe(20)
  })

  it("plays a video's sound only when that is switched on", async () => {
    useSettingsStore.setState({ logo: newLogo("media", "v1") })
    await show()
    const sound = dialog().querySelector<HTMLElement>("#logo-sound")!
    expect(sound.getAttribute("aria-checked")).toBe("false")
    await act(async () => sound.click())
    expect(logo()?.sound).toBe(true)
  })

  it("is only unset by Remove, and Undo brings it back as it was", async () => {
    const was = { ...newLogo("media", "v1"), sound: true }
    useSettingsStore.setState({ logo: was })
    await show()
    await press("Remove")
    expect(logo()).toBeNull()
    expect(useMediaStore.getState().items).toHaveLength(2)
    expect(dialog().textContent).toContain("Choose a logo")
    const notice = island.get().notice!
    expect(notice).toMatchObject({
      title: "Logo removed",
      detail: "Welcome loop is still in your Library.",
    })
    await act(async () => notice.action!.run())
    expect(logo()).toEqual(was)
    expect(dialog().querySelector("h3")?.textContent).toBe("Welcome loop")
  })

  it("says when its file has gone, and offers another", async () => {
    exists.mockResolvedValue(false)
    useSettingsStore.setState({ logo: newLogo("media", "p1") })
    await show()
    expect(dialog().textContent).toContain("Hark can't find this file.")
    await press("Choose another")
    expect(tiles()).toHaveLength(2)
  })

  it("says when its file is there but won't open", async () => {
    useSettingsStore.setState({ logo: newLogo("media", "p1") })
    await show()
    await act(async () => {
      dialog().querySelector("img")!.dispatchEvent(new Event("error"))
    })
    expect(dialog().textContent).toContain("Hark can't show this file.")
  })

  it("follows its item's new name, and is gone with the item", async () => {
    useSettingsStore.setState({ logo: newLogo("media", "p1") })
    await show()
    act(() => useMediaStore.setState({ items: [{ ...picture, name: "Front" }, clip] }))
    expect(dialog().querySelector("h3")?.textContent).toBe("Front")
    act(() => useMediaStore.setState({ items: [clip] }))
    expect(dialog().textContent).toContain("Choose a logo")
  })

  it("opens a presentation for editing in place of the windows over it", async () => {
    const deck = addDeck("Easter welcome", 2)
    useSettingsStore.setState({ logo: newLogo("presentation", deck.id) })
    useUiStore.getState().openScreens()
    await show()
    await press("Edit slides")
    expect(usePresentationStore.getState().isEditorOpen).toBe(true)
    expect(useUiStore.getState()).toMatchObject({ logoOpen: false, screens: null })
  })
})

describe("the logo while one is up", () => {
  const up = () => useBroadcastStore.getState().logoUp
  afterEach(() => useBroadcastStore.getState().clearProgram())

  it("says how to show it, and shows a new one only when asked", async () => {
    useSettingsStore.setState({ logo: newLogo("media", "p1") })
    await show()
    expect(dialog().textContent).toContain("What the room sees when you press L.")
    expect(dialog().textContent).toContain("Press L to show it in the room.")

    await act(() => toggleLogo())
    expect(dialog().textContent).toContain("The room sees it now.")

    await act(async () => useSettingsStore.setState({ logo: newLogo("media", "v1") }))
    await settle()
    expect(dialog().textContent).toContain("The room still sees Church logo")
    expect(up()?.name).toBe("Church logo")

    await press("Show new logo")
    await settle()
    expect(up()?.name).toBe("Welcome loop")
    expect(dialog().textContent).not.toContain("still sees")
  })
})
