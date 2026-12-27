import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))

import { island } from "@/engine/island"
import type { LogoUp } from "@/lib/logo"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { CountdownState, MediaItem, Slide, SlideElement } from "@/types"

const store = () => useBroadcastStore.getState()
const NO_VERSE = { reference: "", segments: [] }
const VERSE = { reference: "John 3:16", segments: [{ text: "For God so loved the world" }] }
const PSALM = { reference: "Psalm 23:1", segments: [{ text: "The Lord is my shepherd" }] }
const HYMN_TITLE = { reference: "Hymn 7", segments: [], song: { kind: "title", label: "Title" } }
const media = (kind: "image" | "video") =>
  ({ id: kind, kind, src: `${kind}.file`, name: kind }) as unknown as MediaItem
const box = (type: string, rest: object = {}) =>
  ({
    id: type,
    type,
    x: 0,
    y: 0,
    w: 1920,
    h: 1080,
    rotation: 0,
    opacity: 1,
    zIndex: 0,
    ...rest,
  }) as unknown as SlideElement
const slide = (...elements: SlideElement[]) =>
  ({
    id: "s1",
    background: { type: "solid", color: "#102030" },
    elements,
  }) as unknown as Slide
const WORDS = box("text", { text: "Welcome", x: 200, y: 300, w: 600, h: 200, zIndex: 1 })
const FULL_PICTURE = box("image", { src: "page.png" })
const countdown = (inMs = 60_000): CountdownState => ({
  endsAtEpochMs: Date.now() + inMs,
  message: "Starting soon",
  onZero: "black",
})

const showVerse = () => store().setProgram(VERSE)
const showSlide = (...elements: SlideElement[]) =>
  store().setProgram(NO_VERSE, null, slide(...elements))

interface Sent {
  cleared: boolean
  backgroundKey: string
  foregroundKey: string | null
  verse: unknown
  slide: Slide | null
  countdown: unknown
}
/** The last frame sent to the screens. */
const sent = () =>
  (
    invokeMock.mock.calls.filter(([cmd]) => cmd === "set_live_output").at(-1)![1] as {
      payload: Sent
    }
  ).payload
const frames = () => invokeMock.mock.calls.filter(([cmd]) => cmd === "set_live_output").length
const notice = () => island.get().notice

beforeEach(() => {
  invokeMock.mockReset()
  invokeMock.mockResolvedValue(undefined)
  island.reset()
  store().clearProgram()
  store().setPreview(null)
  useSettingsStore.setState({ autoTake: false })
})
afterEach(() => useSettingsStore.setState({ autoTake: false }))

describe("Clear", () => {
  it.each<[string, () => void]>([
    ["a verse", showVerse],
    ["a hymn's title", () => store().setProgram(HYMN_TITLE as never)],
    ["a slide", () => showSlide(WORDS)],
    ["a slide with a picture behind its words", () => showSlide(FULL_PICTURE, WORDS)],
  ])("takes the words of %s off, keeps its background still, and brings them back", (_, show) => {
    show()
    const before = sent()
    expect(before.cleared).toBe(false)
    expect(before.foregroundKey).not.toBeNull()

    store().toggleClear()
    // The same background key: the room's background is never drawn again.
    expect(sent()).toMatchObject({
      cleared: true,
      backgroundKey: before.backgroundKey,
      foregroundKey: null,
      // The stage display still reads the words.
      verse: before.verse,
      slide: before.slide,
    })

    store().toggleClear()
    const { cleared, backgroundKey, foregroundKey } = sent()
    expect({ cleared, backgroundKey, foregroundKey }).toEqual({
      cleared: false,
      backgroundKey: before.backgroundKey,
      foregroundKey: before.foregroundKey,
    })
  })

  it("keeps a countdown's background and lets it run on", () => {
    const c = countdown()
    store().startCountdown(c)
    const { backgroundKey } = sent()
    store().toggleClear()
    expect(sent()).toMatchObject({ cleared: true, countdown: c, backgroundKey })
    store().toggleClear()
    expect(sent()).toMatchObject({ cleared: false, countdown: c, backgroundKey })
  })

  it.each<[string, () => void, string, string]>([
    [
      "a picture",
      () => store().setProgram(NO_VERSE, media("image")),
      "This is a picture",
      "It has no words to clear. Blank hides it, and Logo covers it.",
    ],
    [
      "a video",
      () => store().setProgram(NO_VERSE, media("video")),
      "This is a video",
      "It has no words to clear. Blank hides it, and Logo covers it.",
    ],
    [
      "a slide that is one picture",
      () => showSlide(FULL_PICTURE),
      "This slide is one picture",
      "Its words can't be cleared on their own. Blank hides it, and Logo covers it.",
    ],
  ])("leaves %s as it is, and offers Blank", (_, show, title, detail) => {
    show()
    const before = frames()
    store().toggleClear()
    expect(frames()).toBe(before)
    expect(store().cover).toBe("none")
    expect(notice()).toMatchObject({ title, detail, action: { label: "Blank" } })

    notice()!.action!.run()
    expect(store().cover).toBe("black")
    expect(notice()).toBeNull()
  })

  it("says there is nothing to clear on an empty screen", () => {
    const before = frames()
    store().toggleClear()
    expect(store().cover).toBe("none")
    expect(frames()).toBe(before)
    expect(notice()).toMatchObject({ title: "There is nothing to clear" })
  })

  it.each<[string, () => void]>([
    ["Show", () => (store().setPreview(PSALM), store().take())],
    ["a new item", () => store().setProgram(PSALM)],
    ["a countdown", () => store().startCountdown(countdown())],
    ["Remove", () => store().clearProgram()],
  ])("ends with %s", (_, change) => {
    showVerse()
    store().toggleClear()
    change()
    expect(store().cover).toBe("none")
    expect(sent().cleared).toBe(false)
  })

  it("holds the builds of a slide where they were", () => {
    showSlide(WORDS, {
      ...box("text", { text: "Point", x: 300, w: 300, h: 80, zIndex: 2 }),
      animation: { type: "fade", trigger: "click" },
    } as unknown as SlideElement)
    store().toggleClear()
    expect(store().stepProgramBuild(1)).toBe(false)
    expect(store().programBuildStep).toBe(0)
    store().toggleClear()
    expect(store().stepProgramBuild(1)).toBe(true)
  })
})

describe("Logo", () => {
  const LOGO: LogoUp = {
    id: "p1",
    name: "Church front",
    slideSeconds: 10,
    sound: false,
    slides: [],
    index: 0,
    media: media("image"),
  }

  it("goes over a blank screen, and brings back what Blank held", () => {
    showVerse()
    store().toggleBlack()
    store().showLogo(LOGO)
    expect(store()).toMatchObject({ cover: "logo", program: null, preBlackProgram: VERSE })
    store().hideLogo()
    expect(store()).toMatchObject({ cover: "none", logoUp: null, program: VERSE })
  })

  it("goes over an empty screen, and leaves it empty", () => {
    store().showLogo(LOGO)
    expect(store().cover).toBe("logo")
    store().hideLogo()
    expect(store()).toMatchObject({ cover: "none", program: null })
  })

  it("switches straight to Blank or Clear, keeping the item", () => {
    showVerse()
    store().showLogo(LOGO)
    store().toggleBlack()
    expect(store()).toMatchObject({ cover: "black", logoUp: null, preBlackProgram: VERSE })
    expect(sent()).toMatchObject({ verse: null, slide: null })

    store().showLogo(LOGO)
    store().toggleClear()
    expect(store()).toMatchObject({ cover: "clear", logoUp: null, program: VERSE })
    expect(sent()).toMatchObject({ cleared: true, foregroundKey: null })
  })

  it("stays up when what it covers has no words to clear", () => {
    showSlide(FULL_PICTURE)
    store().showLogo(LOGO)
    store().toggleClear()
    expect(store().cover).toBe("logo")
    expect(notice()).toMatchObject({
      title: "There are no words to clear",
      detail: "Your logo stays up.",
    })
  })

  it("comes down when something new is shown", () => {
    showVerse()
    store().showLogo(LOGO)
    store().setProgram(PSALM)
    expect(store()).toMatchObject({ cover: "none", logoUp: null, program: PSALM })
    expect(sent().verse).toMatchObject(PSALM)
  })

  it("brings back nothing when the countdown under it has run out", () => {
    store().startCountdown(countdown(1000))
    store().showLogo(LOGO)
    vi.useFakeTimers({ now: Date.now() + 5000 })
    try {
      store().hideLogo()
      expect(store()).toMatchObject({ cover: "none", programCountdown: null })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("Blank and Clear together", () => {
  it("are one at a time, and each press switches straight over", () => {
    showVerse()
    store().toggleClear()
    store().toggleBlack()
    expect(store().cover).toBe("black")
    expect(sent()).toMatchObject({ cleared: false, verse: null })

    store().toggleClear()
    expect(store().cover).toBe("clear")
    expect(sent()).toMatchObject({ cleared: true, verse: expect.objectContaining(VERSE) })

    store().toggleClear()
    expect(sent()).toMatchObject({ cleared: false, verse: expect.objectContaining(VERSE) })
  })

  it("brings the words back when Blank was pressed over Clear and pressed again", () => {
    showVerse()
    store().toggleClear()
    store().toggleBlack()
    store().toggleBlack()
    expect(store().cover).toBe("none")
    expect(sent()).toMatchObject({ cleared: false, verse: expect.objectContaining(VERSE) })
  })

  it("stays blank when what Blank holds has no words", () => {
    store().setProgram(NO_VERSE, media("image"))
    store().toggleBlack()
    store().toggleClear()
    expect(store().cover).toBe("black")
    expect(notice()).toMatchObject({
      title: "There are no words to clear",
      detail: "The screen stays blank.",
    })
    store().toggleBlack()
    expect(store().programMedia?.id).toBe("image")
  })

  it("never shows a countdown that ran out behind Blank when Clear is pressed", () => {
    vi.useFakeTimers()
    try {
      store().startCountdown(countdown(1000))
      store().toggleBlack()
      vi.advanceTimersByTime(2000)
      store().toggleClear()
      expect(store().programCountdown).toBeNull()
      expect(store().cover).toBe("black")
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps the screen dark for automatic showing once a cleared countdown stops", () => {
    useSettingsStore.setState({ autoTake: true })
    store().startCountdown(countdown())
    store().toggleClear()
    store().stopCountdown()
    expect(store()).toMatchObject({ cover: "black", programCountdown: null })
  })
})
