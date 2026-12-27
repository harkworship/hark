// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { exists, invoke } = vi.hoisted(() => ({
  exists: vi.fn<(path: string) => Promise<boolean>>(),
  invoke: vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>(),
}))
vi.mock("@tauri-apps/plugin-fs", () => ({ exists }))
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => p }))

import { newLogo } from "@/lib/logo"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useUiStore } from "@/stores/ui-store"
import type { MediaItem, Presentation, Slide } from "@/types"
import { island } from "./island"
import { logoWaits, pressClear, showNewLogo, startLogoSlides, toggleLogo } from "./logo"

const PICTURE: MediaItem = {
  id: "p1",
  kind: "image",
  src: "asset://church.png",
  path: "/media/church.png",
  name: "Church front",
  fit: "cover",
  loop: false,
  mute: true,
  addedAt: 1,
}
const CLIP: MediaItem = {
  ...PICTURE,
  id: "v1",
  kind: "video",
  path: "/media/sunrise.mp4",
  name: "Sunrise loop",
  mute: false,
  paused: true,
  seekTime: 12,
}
const slide = (id: string, more: Partial<Slide> = {}) =>
  ({ id, background: { type: "solid", color: "#102030" }, elements: [], ...more }) as Slide
const deck = (...slides: Slide[]) =>
  ({
    id: "d1",
    title: "Easter welcome",
    slides,
    master: { background: null, elements: [] },
  }) as unknown as Presentation

const bs = useBroadcastStore.getState
const notice = () => island.get().notice
const choose = (logo: ReturnType<typeof newLogo> | null) => useSettingsStore.setState({ logo })
const room = () => (invoke.mock.calls.at(-1)![1] as { payload: Record<string, unknown> }).payload
const VERSE = { reference: "John 3:16", segments: [{ text: "For God so loved the world" }] }

let stop: () => void
beforeEach(() => {
  exists.mockReset().mockResolvedValue(true)
  invoke.mockReset().mockResolvedValue(undefined)
  island.reset()
  bs().clearProgram()
  useMediaStore.setState({ items: [PICTURE, CLIP] })
  usePresentationStore.setState({ items: [deck(slide("a"), slide("b"), slide("c"))] })
  useUiStore.setState({ logoOpen: false })
  choose(newLogo("media", "p1"))
  stop = startLogoSlides()
})
afterEach(() => {
  stop()
  vi.useRealTimers()
  bs().clearProgram()
  choose(null)
})

describe("the Logo button", () => {
  it("covers the words with the logo, and brings them back", async () => {
    bs().setProgram(VERSE)
    await toggleLogo()
    expect(room()).toMatchObject({
      verse: null,
      media: { name: "Church front" },
      held: { verse: { reference: "John 3:16" } },
    })

    await toggleLogo()
    expect(room()).toMatchObject({ verse: { reference: "John 3:16" }, media: null })
    expect(room().held).toBeUndefined()
  })

  it("is offered by Clear over a picture, which has no words to clear", async () => {
    bs().setProgram({ reference: "", segments: [] }, CLIP)
    pressClear()
    expect(notice()).toMatchObject({ title: "This is a video", alt: { label: "Logo" } })
    notice()!.alt!.run()
    await vi.waitFor(() => expect(bs().cover).toBe("logo"))
    expect(notice()).toBeNull()
  })

  it("asks for a logo when there is none, and leaves the room alone", async () => {
    choose(null)
    bs().setProgram(VERSE)
    await toggleLogo()
    expect(bs()).toMatchObject({ cover: "none", program: VERSE })
    expect(notice()).toMatchObject({
      title: "No logo chosen yet",
      action: { label: "Choose logo" },
    })

    notice()!.action!.run()
    expect(useUiStore.getState().logoOpen).toBe(true)
  })

  it("asks again when the logo has left the Library", async () => {
    useMediaStore.setState({ items: [] })
    await toggleLogo()
    expect(notice()?.title).toBe("No logo chosen yet")
  })

  it("says the file is gone, and leaves the room alone", async () => {
    exists.mockResolvedValue(false)
    bs().setProgram(VERSE)
    await toggleLogo()
    expect(bs()).toMatchObject({ cover: "none", logoUp: null, program: VERSE })
    expect(notice()).toMatchObject({
      title: "Can't find Church front",
      action: { label: "Choose another" },
    })
  })

  it("says so when every slide is hidden", async () => {
    usePresentationStore.setState({ items: [deck(slide("a", { hidden: true }))] })
    choose(newLogo("presentation", "d1"))
    await toggleLogo()
    expect(bs().logoUp).toBeNull()
    expect(notice()?.title).toBe("Easter welcome has no slides to show")
  })

  it("gives up on a drive that doesn't answer, and works again after", async () => {
    vi.useFakeTimers()
    exists.mockReturnValueOnce(new Promise(() => {}))
    const press = toggleLogo()
    await vi.advanceTimersByTimeAsync(2000)
    await press
    expect(notice()?.title).toBe("Can't find Church front")

    await toggleLogo()
    expect(bs().cover).toBe("logo")
    expect(notice()).toBeNull()
  })

  it("stays down when something else was shown while it looked for the file", async () => {
    let found!: (there: boolean) => void
    exists.mockReturnValueOnce(new Promise((r) => (found = r)))
    const press = toggleLogo()
    bs().setProgram(VERSE)
    found(true)
    await press
    expect(bs()).toMatchObject({ cover: "none", logoUp: null, program: VERSE })
  })

  it.each([false, true])("loops a video from the start, with its sound at %s", async (sound) => {
    choose({ ...newLogo("media", "v1"), sound })
    await toggleLogo()
    const media = room().media as MediaItem
    expect(media).toMatchObject({ loop: true, mute: !sound })
    expect(media.paused).toBeUndefined()
    expect(media.seekTime).toBeUndefined()
    // The same clip in the schedule is another player.
    expect(media.id).not.toBe(CLIP.id)
  })
})

describe("a presentation as the logo", () => {
  const up = () => (room().slide as Slide | null)?.id

  beforeEach(() => {
    vi.useFakeTimers()
    choose({ ...newLogo("presentation", "d1"), slideSeconds: 5 })
  })

  it("goes round its slides, skips hidden ones, and starts at the first each time", async () => {
    usePresentationStore.setState({
      items: [deck(slide("a"), slide("x", { hidden: true }), slide("b"), slide("c"))],
    })
    await toggleLogo()
    const seen = [up()]
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(4900)
      expect(up()).toBe(seen.at(-1))
      await vi.advanceTimersByTimeAsync(100)
      seen.push(up())
    }
    expect(seen).toEqual(["a", "b", "c", "a", "b"])

    await toggleLogo()
    await toggleLogo()
    expect(up()).toBe("a")
  })

  it.each<[string, () => void]>([
    ["it is taken down", () => bs().hideLogo()],
    ["Blank is pressed", () => bs().toggleBlack()],
    ["something is shown", () => bs().setProgram(VERSE)],
    ["the screen is emptied", () => bs().clearProgram()],
  ])("stops when %s", async (_, end) => {
    bs().setProgram(VERSE)
    await toggleLogo()
    end()
    const sent = invoke.mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(invoke.mock.calls.length).toBe(sent)
    expect(bs().logoUp).toBeNull()
  })

  it("leaves one slide up without sending it again", async () => {
    usePresentationStore.setState({ items: [deck(slide("a"))] })
    await toggleLogo()
    const sent = invoke.mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(invoke.mock.calls.length).toBe(sent)
  })
})

describe("changing the logo while it is up", () => {
  it("leaves the room alone until the new one is shown", async () => {
    await toggleLogo()
    const sent = invoke.mock.calls.length
    choose(newLogo("media", "v1"))
    expect(invoke.mock.calls.length).toBe(sent)
    expect(logoWaits(bs().logoUp, useSettingsStore.getState().logo!)).toBe(true)

    await showNewLogo()
    expect(room()).toMatchObject({ media: { name: "Sunrise loop" } })
    expect(logoWaits(bs().logoUp, useSettingsStore.getState().logo!)).toBe(false)
  })

  it("still takes it down once no logo is chosen", async () => {
    await toggleLogo()
    choose(null)
    expect(bs().cover).toBe("logo")
    await toggleLogo()
    expect(bs().cover).toBe("none")
  })

  it("never puts a new one up when none is up", async () => {
    await showNewLogo()
    expect(bs().logoUp).toBeNull()
  })

  it("counts only what the room could tell apart", () => {
    const logo = newLogo("media", "p1")
    const still = { ...logo, name: "", slides: [], index: 0, media: PICTURE }
    expect(logoWaits(still, { ...logo, sound: true, slideSeconds: 60 })).toBe(false)
    expect(logoWaits({ ...still, media: CLIP }, { ...logo, sound: true })).toBe(true)
    expect(logoWaits(null, logo)).toBe(false)
  })
})
