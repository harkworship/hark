// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(...args: unknown[]) => Promise<unknown>>(() => Promise.resolve(null)),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => p }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

/** The rows drawn, by the reference each menu is named after. */
const drawn = vi.hoisted(() => vi.fn<(title?: string) => void>())
vi.mock("@/components/ui/menu", async (load) => {
  const real = await load<typeof import("@/components/ui/menu")>()
  const StudioContextMenu: typeof real.StudioContextMenu = (props) => (
    drawn(props.title),
    real.StudioContextMenu(props)
  )
  return { ...real, StudioContextMenu }
})

import { startHeardShown } from "@/engine/heard-shown"
import { showTopHeard } from "@/engine/heard-today"
import { startKeymap } from "@/engine/keymap"
import { notify } from "@/engine/notify"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useOutputStore } from "@/stores/output-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import { pass } from "@/test/clock"
import { cutText } from "@/test/cut-text"
import { looseLabels } from "@/test/hidden-labels"
import { clickInto, doubleClick, pointAt, press, tabTo } from "@/test/keys"
import type { DetectionResult } from "@/types"
import { DetectionsPanel } from "./detections-panel"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

function detection(ref: string, verse: number, confidence = 0.92): DetectionResult {
  return {
    verse_ref: ref,
    verse_text: `Text of ${ref}`,
    book_name: "John",
    book_number: 43,
    chapter: 3,
    verse,
    confidence,
    source: "direct",
    auto_queued: false,
    transcript_snippet: "",
    is_chapter_only: false,
    translation_id: 1,
  }
}

const rows = () => [...host.querySelectorAll<HTMLElement>('[data-slot="heard-row"]')]
const row = (ref: string) => rows().find((r) => r.getAttribute("aria-label") === ref)!
const meta = (ref: string) => row(ref).querySelector('[data-part="meta"]')!

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
})

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] })
  vi.setSystemTime(new Date(2026, 10, 22, 10, 42))
  invoke.mockReset()
  invoke.mockImplementation((cmd, args) => {
    const { verse } = (args ?? {}) as { verse: number }
    return Promise.resolve(
      cmd === "get_verse"
        ? {
            ...detection(`John 3:${verse}`, verse),
            id: 1,
            book_abbreviation: "Jn",
            text: "For God",
          }
        : null,
    )
  })
  useBibleStore.setState({
    activeTranslationId: 1,
    translations: [
      {
        id: 1,
        abbreviation: "KJV",
        title: "King James",
        language: "en",
        is_copyrighted: false,
        is_downloaded: true,
        built_in: true,
      },
    ],
  })
  useScheduleStore.setState({ items: [], liveItem: null })
  useBroadcastStore.setState({ program: null, preBlackProgram: null, cover: "none" })
  useOutputStore.setState({ outputOpen: true })
  useSettingsStore.setState({ confidenceThreshold: 0.8 })
  useSongDetectionStore.getState().clearSongDetections()
  useDetectionStore.getState().clearDetections()
  useDetectionStore.getState().addDetections([detection("John 3:3", 3)])
  vi.setSystemTime(new Date(2026, 10, 22, 10, 44))
  useDetectionStore.getState().addDetections([detection("John 3:16", 16)])
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () => root.render(<DetectionsPanel />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe("Heard today rows", () => {
  let stopMarking: () => void
  beforeEach(() => void (stopMarking = startHeardShown()))
  afterEach(() => stopMarking())

  it("keeps the round Show button's label in its row, so a long list can't make the desk taller", () => {
    expect(row("John 3:16").querySelector('[class*="sr-only"]')!.textContent).toBe("Show")
    expect(looseLabels(host)).toEqual([])
  })

  it("keeps the verse number out of the part that is cut when a card is narrow", () => {
    act(() => useDetectionStore.getState().addDetections([detection("Psalms 119:105", 105)]))
    expect(cutText(row("Psalms 119:105"))).toEqual(["Psalms"])
  })

  it("lists the newest first, as Just now in Glacier, and the rest by the time heard", () => {
    expect(rows().map((r) => r.getAttribute("aria-label"))).toEqual(["John 3:16", "John 3:3"])
    expect(meta("John 3:16").textContent).toBe("Just now · KJV")
    expect(meta("John 3:16").className).toContain("text-hear")
    expect(meta("John 3:3").textContent).toMatch(/^10:42 · KJV$/)
    expect(meta("John 3:3").className).toContain("text-text-2")
  })

  it("says Maybe on what the heard card would only call a maybe", () => {
    const says = (ref: string) => row(ref).textContent?.includes("Maybe")
    const guess = { ...detection("Joshua 9:24", 24, 0.6), source: "vector" as const }
    act(() => useDetectionStore.getState().addDetections([guess]))
    expect(says("Maybe Joshua 9:24")).toBe(true)
    expect(says("John 3:16")).toBe(false)
    // The operator asked to be told unless Hark is surer than that.
    act(() => useSettingsStore.setState({ confidenceThreshold: 0.95 }))
    expect(says("Maybe John 3:16")).toBe(true)
  })

  it("draws the new row and the one it takes Just now from, not every row", () => {
    drawn.mockClear()
    act(() => useDetectionStore.getState().addDetections([detection("John 3:17", 17)]))
    expect(rows()).toHaveLength(3)
    expect([...new Set(drawn.mock.calls.flat())].sort()).toEqual(["John 3:16", "John 3:17"])
  })

  it("stops saying Just now a minute after the verse was heard", () => {
    act(() => vi.advanceTimersByTime(59_000))
    expect(meta("John 3:16").textContent).toBe("Just now · KJV")
    act(() => vi.advanceTimersByTime(2000))
    expect(meta("John 3:16").textContent).toBe("10:44 · KJV")
    expect(meta("John 3:16").className).toContain("text-text-2")
  })

  it("gives the time at once when the list is opened long after the verse was heard", async () => {
    act(() => root.unmount())
    vi.setSystemTime(new Date(2026, 10, 22, 10, 50))
    root = createRoot(host)
    await act(async () => root.render(<DetectionsPanel />))
    expect(meta("John 3:16").textContent).toBe("10:44 · KJV")
  })

  it("offers Show until the verse is on air, then says On air, then Shown", () => {
    const showButton = () => row("John 3:16").querySelector("button")
    expect(showButton()?.textContent).toBe("Show")
    expect(row("John 3:16").dataset.heard).toBe("show")

    act(() =>
      useBroadcastStore.setState({ program: { reference: "John 3:16 (KJV)", segments: [] } }),
    )
    expect(row("John 3:16").dataset.heard).toBe("on-air")
    expect(row("John 3:16").textContent).toContain("On air")
    expect(showButton()).toBeNull()

    act(() =>
      useBroadcastStore.setState({ program: { reference: "John 3:3 (KJV)", segments: [] } }),
    )
    expect(row("John 3:16").dataset.heard).toBe("shown")
    expect(row("John 3:16").textContent).toContain("Shown")
    expect(row("John 3:3").dataset.heard).toBe("on-air")
  })

  it("shows a verse again when it is named again, by its button as by the key", async () => {
    const onScreen = () => useBroadcastStore.getState().program?.reference
    const air = (reference: string) =>
      act(() => useBroadcastStore.setState({ program: { reference, segments: [] } }))
    air("John 3:16 (KJV)")
    air("John 3:3 (KJV)")
    act(() => useDetectionStore.getState().addDetections([detection("John 3:16", 16)]))
    await pass(1000)
    expect(rows()[0]).toBe(row("John 3:16"))
    expect(row("John 3:16").textContent).toContain("Shown")

    const show = row("John 3:16").querySelector<HTMLElement>('[aria-label="Show John 3:16"]')
    await act(async () => show?.click())
    expect(onScreen()).toMatch(/^John 3:16/)

    air("John 3:3 (KJV)")
    await act(async () => void showTopHeard())
    expect(onScreen()).toMatch(/^John 3:16/)
  })

  it("Show fetches the full verse and takes it live", async () => {
    const show = row("John 3:16").querySelector("button")!
    await act(async () => show.click())
    expect(invoke).toHaveBeenCalledWith("get_verse", {
      translationId: 1,
      bookNumber: 43,
      chapter: 3,
      verse: 16,
    })
    expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:16/)
    expect(row("John 3:16").dataset.heard).toBe("on-air")
  })

  it("shows nothing when a verse heard mid double click moved the rows down", async () => {
    act(() => useDetectionStore.getState().addDetections([detection("John 3:17", 17)]))
    await pass(1000)
    await act(async () => doubleClick(row("John 3:17"), row("John 3:16")))
    expect(useBroadcastStore.getState().program).toBeNull()

    await act(async () => doubleClick(row("John 3:16")))
    expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:16/)
  })

  describe("while the pointer is on its way to a row", () => {
    const names = () => rows().map((r) => r.getAttribute("aria-label"))
    const hear = (ref: string, verse: number) =>
      act(() => useDetectionStore.getState().addDetections([detection(ref, verse)]))

    it("keeps the rows where they are, and lists what was heard once it leaves", async () => {
      act(() => pointAt(row("John 3:16").querySelector("button")!))
      hear("John 3:17", 17)
      // One heard again would move up too.
      await pass(1000)
      hear("John 3:3", 3)
      expect(names()).toEqual(["John 3:16", "John 3:3"])

      act(() => pointAt(document.body))
      act(
        () => void rows()[0].closest(".overflow-y-auto")!.dispatchEvent(new Event("pointerleave")),
      )
      expect(names()).toEqual(["John 3:3", "John 3:17", "John 3:16"])
    })

    it("lists it once the pointer has rested, so the list never falls behind", async () => {
      act(() => pointAt(row("John 3:16")))
      hear("John 3:17", 17)
      await pass(1900)
      expect(names()).toEqual(["John 3:16", "John 3:3"])
      // Still moving, so it waits again from here.
      act(() => pointAt(row("John 3:3")))
      await pass(1900)
      expect(names()).toEqual(["John 3:16", "John 3:3"])
      await pass(100)
      expect(names()).toEqual(["John 3:17", "John 3:16", "John 3:3"])
    })

    it("shows no row by its key that the list holds back, and lists it for the next press", async () => {
      act(() => pointAt(row("John 3:16")))
      hear("John 3:17", 17)
      await pass(1000)
      await act(async () => void showTopHeard())
      expect(useBroadcastStore.getState().program).toBeNull()
      expect(names()).toEqual(["John 3:17", "John 3:16", "John 3:3"])

      // Too soon to have read the row that just moved up.
      await pass(300)
      await act(async () => void showTopHeard())
      expect(useBroadcastStore.getState().program).toBeNull()
      await pass(100)
      await act(async () => void showTopHeard())
      expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:17/)
    })

    it("shows the newest by its key while the list is off the desk", async () => {
      act(() => pointAt(row("John 3:16")))
      hear("John 3:17", 17)
      act(() => root.render(null))
      await pass(1000)
      await act(async () => void showTopHeard())
      expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:17/)
    })

    it("lists the first one at once, with no row to press by mistake", () => {
      const list = row("John 3:16").closest(".overflow-y-auto")!
      act(() => useDetectionStore.getState().clearDetections())
      act(() => pointAt(list))
      hear("John 3:17", 17)
      expect(names()).toEqual(["John 3:17"])
    })

    it("takes a row off at once when it is removed", () => {
      act(() => pointAt(row("John 3:16")))
      act(() => useDetectionStore.getState().removeDetection("John 3:16"))
      expect(names()).toEqual(["John 3:3"])
    })
  })

  it("shows nothing for a press made as the rows moved under it", async () => {
    act(() => useDetectionStore.getState().addDetections([detection("John 3:17", 17)]))
    const show = () =>
      act(
        async () =>
          void row("John 3:17")
            .querySelector("button")!
            .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })),
      )
    await pass(300)
    await show()
    expect(useBroadcastStore.getState().program).toBeNull()
    await pass(200)
    await show()
    expect(useBroadcastStore.getState().program).not.toBeNull()
  })

  it("keeps Add to schedule and how it was heard in the row's menu", async () => {
    const r = row("John 3:16")
    // Detection source and confidence also stay in the reference's tooltip.
    expect(r.querySelector("[title]")!.getAttribute("title")).toBe(
      "John 3:16 · Said outright · 92% sure",
    )
    act(() => {
      r.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }))
    })
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map((i) => i.textContent)).toEqual([
      "Show",
      "Add to schedule",
      "Said outright · 92% sure",
      "Remove from heard today",
    ])
    await act(async () => items[1].click())
    const added = useScheduleStore.getState().items
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({ source: "ai-direct", confidence: 0.92 })
  })

  it("leaves room round the cards for the focus ring, which the list would cut", () => {
    // jsdom draws nothing, so this checks the classes. The ring is 4px outside the card.
    const card = rows()[0]
    expect(card.classList).toContain("focus-visible:shadow-focus")
    const list = card.closest(".overflow-y-auto")!
    expect([...list.classList]).toEqual(expect.arrayContaining(["p-1", "-m-1", "scroll-px-1"]))
    // And on the right for a scroll bar drawn over the list, clear of Show.
    expect([...list.classList]).toEqual(expect.arrayContaining(["pr-3", "-mr-3"]))
  })

  it("lists a song only sounded like, and says so", () => {
    act(() =>
      useSongDetectionStore.getState().addSongDetections([
        {
          hymnalSlug: "sda",
          songId: 122,
          number: 122,
          title: "Hark! the Herald Angels Sing",
          collection: "SDA Hymnal",
          confidence: 0.6,
          source: "similar",
          autoQueued: false,
          transcriptSnippet: "",
        },
      ]),
    )
    const r = row("Maybe #122 · Hark! the Herald Angels Sing")
    expect(r.querySelector("[title]")!.getAttribute("title")).toMatch(
      / · Sounded like it · 60% sure$/,
    )
  })

  it("says how many rows are below the list and scrolls to them with See all", async () => {
    const list = host
      .querySelector<HTMLElement>('[data-slot="heard-row"]')!
      .closest(".overflow-y-auto") as HTMLElement
    list.getBoundingClientRect = () => ({ bottom: 200 }) as DOMRect
    const [first, second] = rows()
    first.getBoundingClientRect = () => ({ bottom: 180 }) as DOMRect
    second.getBoundingClientRect = () => ({ bottom: 360 }) as DOMRect
    const seen: Element[] = []
    second.scrollIntoView = function () {
      seen.push(this)
    }
    await act(async () => list.dispatchEvent(new Event("scroll")))
    const footer = host.querySelector('[data-part="footer"]')!
    expect(footer.textContent).toBe("1 earlierSee all")
    const seeAll = [...footer.querySelectorAll("button")].find((b) => b.textContent === "See all")!
    act(() => seeAll.click())
    expect(seen).toEqual([second])
  })

  it("moves the cards sideways with a plain mouse wheel when they run past the edge", () => {
    const list = rows()[0].closest<HTMLElement>(".overflow-y-auto")!
    const wheel = (init: WheelEventInit) =>
      act(() => list.dispatchEvent(new WheelEvent("wheel", { bubbles: true, ...init })))
    // A tall piece: nothing runs past the side, so the wheel is left alone.
    wheel({ deltaY: 100 })
    expect(list.scrollLeft).toBe(0)
    Object.defineProperty(list, "clientWidth", { value: 300, configurable: true })
    Object.defineProperty(list, "scrollWidth", { value: 900, configurable: true })
    wheel({ deltaY: 100 })
    expect(list.scrollLeft).toBe(100)
    // A sideways swipe already scrolls the list by itself.
    wheel({ deltaX: 80, deltaY: 10 })
    expect(list.scrollLeft).toBe(100)
  })
})

describe("Enter and Space on a heard row", () => {
  let stopKeys: () => void
  const onScreen = () => useBroadcastStore.getState().program?.reference
  const inPreview = () => useBroadcastStore.getState().preview?.reference

  beforeEach(() => {
    stopKeys = startKeymap()
    invoke.mockImplementation((cmd, args) => {
      if (cmd !== "get_verse") return Promise.resolve(null)
      const { verse } = args as { verse: number }
      return Promise.resolve({
        ...detection(`John 3:${verse}`, verse),
        id: verse,
        book_abbreviation: "Jn",
        text: "For God so",
      })
    })
    useScheduleStore.setState({ cuedItem: null })
    useBroadcastStore.setState({ preview: { reference: "Psalms 23:1 (KJV)", segments: [] } })
  })
  afterEach(() => stopKeys())

  it.each([
    ["Enter", "Enter"],
    ["Space", " "],
  ])("%s puts the row Tab reached in Preview, and nothing on screen", async (_name, key) => {
    tabTo(row("John 3:3"))
    await act(async () => void press(row("John 3:3"), key))
    expect(inPreview()).toMatch(/^John 3:3/)
    expect(onScreen()).toBeUndefined()
  })

  it("still shows Preview after a click on a row, as Space does after any click", async () => {
    clickInto(row("John 3:3"))
    await act(async () => void press(row("John 3:3"), " "))
    expect(onScreen()).toMatch(/^Psalms 23:1/)
  })

  it("keeps the keys on the row See all moves to", async () => {
    const list = rows()[0].closest(".overflow-y-auto") as HTMLElement
    list.getBoundingClientRect = () => ({ bottom: 200 }) as DOMRect
    rows()[0].getBoundingClientRect = () => ({ bottom: 180 }) as DOMRect
    rows()[1].getBoundingClientRect = () => ({ bottom: 360 }) as DOMRect
    await act(async () => list.dispatchEvent(new Event("scroll")))
    const seeAll = [...host.querySelectorAll("button")].find((b) => b.textContent === "See all")!
    tabTo(seeAll)
    act(() => seeAll.click())
    expect(document.activeElement).toBe(row("John 3:3"))
    await act(async () => void press(row("John 3:3"), "Enter"))
    expect(inPreview()).toMatch(/^John 3:3/)
    expect(onScreen()).toBeUndefined()
  })

  it("cues the row pressed last when an earlier one loads late", async () => {
    let land = () => {}
    const answer = invoke.getMockImplementation()!
    invoke.mockImplementation((cmd, args) =>
      (args as { verse?: number } | undefined)?.verse === 3
        ? new Promise((done) => (land = () => done(answer(cmd, args))))
        : answer(cmd, args),
    )
    tabTo(row("John 3:3"))
    await act(async () => void press(row("John 3:3"), "Enter"))
    tabTo(row("John 3:16"))
    await act(async () => void press(row("John 3:16"), "Enter"))
    await act(async () => land())
    expect(inPreview()).toMatch(/^John 3:16/)
  })

  it("puts a heard song in Preview too, and says so when it can't be loaded", async () => {
    const song = {
      hymnalSlug: "sda",
      songId: 108,
      number: 108,
      title: "Amazing Grace",
      collection: "SDA Hymnal",
      confidence: 0.9,
      source: "hymn-number" as const,
      autoQueued: false,
      transcriptSnippet: "",
    }
    await act(async () => useSongDetectionStore.getState().addSongDetections([song]))
    const said = vi.spyOn(notify, "warn").mockImplementation(() => "")
    tabTo(row("#108 · Amazing Grace"))
    await act(async () => void press(row("#108 · Amazing Grace"), "Enter"))
    expect(said).toHaveBeenCalledWith("Couldn't load Amazing Grace", expect.anything())
    expect(inPreview()).toMatch(/^Psalms 23:1/)
    expect(onScreen()).toBeUndefined()
    said.mockRestore()

    invoke.mockResolvedValue({
      id: 108,
      hymnalSlug: "sda",
      number: 108,
      title: "Amazing Grace",
      collection: "SDA Hymnal",
      sections: [{ label: "Verse 1", text: "Amazing grace! How sweet the sound" }],
    })
    await act(async () => void press(row("#108 · Amazing Grace"), "Enter"))
    expect(useScheduleStore.getState().cuedItem).toMatchObject({ kind: "song", songId: 108 })
    expect(onScreen()).toBeUndefined()
  })
})
