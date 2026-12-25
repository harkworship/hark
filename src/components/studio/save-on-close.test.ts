import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// A disk the tests control: each write lands on a later task, as a real one
// does, and can be made to fail.
const disk = vi.hoisted(() => ({
  /** Rows staged per file, written on save. */
  staged: {} as Record<string, unknown>,
  /** The deck library on disk. */
  items: null as unknown,
  /** The schedule rows on disk. */
  schedule: null as unknown,
  /** How many library writes have started. */
  libraryWrites: 0,
  /** How many schedule writes have started. */
  scheduleWrites: 0,
  /** The schedule on disk when the library last landed. */
  scheduleAtLibrary: null as unknown,
  /** Keys staged and saved per file, for the stores that write one key at a time. */
  keys: {} as Record<string, Record<string, unknown>>,
  saved: {} as Record<string, Record<string, unknown>>,
  fail: false,
  /** The library can't be read at start. */
  failOpen: false,
  /** A file whose writes fail, when only one does. */
  failFile: null as string | null,
  // A write waits on this before it lands, so a test can hold the disk.
  hold: null as Promise<void> | null,
}))
const { askMock, flushSermon } = vi.hoisted(() => ({
  askMock: vi.fn(),
  flushSermon: vi.fn(() => Promise.resolve(true)),
}))
vi.mock("@/stores/sermon-summary-persist", () => ({ flushSermonSummary: flushSermon }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: unknown) => {
    const { opened, written } = await import("@/test/deck-commands")
    if (cmd === "decks_open") {
      if (disk.failOpen) throw new Error("unreadable")
      return opened(disk.items)
    }
    if (cmd !== "decks_write") return undefined
    disk.libraryWrites++
    await new Promise((resolve) => setTimeout(resolve, 0))
    await disk.hold
    if (disk.fail || disk.failFile === "presentations-library.json") throw new Error("disk full")
    disk.items = written(disk.items, args)
    disk.scheduleAtLibrary = disk.schedule
    return { failed: [], indexError: null }
  }),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: askMock }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn((file: string) =>
    Promise.resolve({
      get: vi.fn(),
      set: vi.fn(async (key: string, value: unknown) => {
        if (key === "items" && file === "schedule.json") disk.staged[file] = structuredClone(value)
        ;(disk.keys[file] ??= {})[key] = structuredClone(value)
      }),
      save: vi.fn(async () => {
        const staged = disk.staged[file]
        disk.saved[file] = { ...disk.keys[file] }
        if (file === "schedule.json") disk.scheduleWrites++
        await new Promise((resolve) => setTimeout(resolve, 0))
        await disk.hold
        if (disk.fail || disk.failFile === file) throw new Error("disk full")
        if (file === "schedule.json") disk.schedule = staged
      }),
    }),
  ),
}))

import { invoke } from "@tauri-apps/api/core"
import {
  flushPresentations,
  hydratePresentations,
  hydratePresentationThemes,
  usePresentationStore,
} from "@/stores/presentation-store"
import { initBiblePersistence, useBibleStore } from "@/stores/bible-store"
import { hydrateBrandKit, useBrandStore } from "@/stores/brand-store"
import { hydrateBroadcastThemes } from "@/stores/broadcast-store"
import { hydrateMedia, useMediaStore } from "@/stores/media-store"
import { hydrateNdi, useNdiStore } from "@/stores/ndi-store"
import { hydrateSettings, useSettingsStore } from "@/stores/settings-store"
import { hydrateSchedule, startDeckFollow, useScheduleStore } from "@/stores/schedule-store"
import type { Presentation } from "@/types/presentation"
import type { ScheduleItem } from "@/types/schedule"
import { useBroadcastStore } from "@/stores"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { saveLatest } from "@/lib/save-latest"
// Imported here, not in a test: a test that starts Hark again gives later
// imports their own copies of the stores.
import { openTheme as openPresentationTheme } from "./pres-theme/actions"
import { SAVE_STALL_MS, saveBeforeLeaving, saveOnClose } from "./save-on-close"
import { openTheme } from "./theme/actions"

type Handler = (event: { preventDefault: () => void }) => Promise<void>

/** Tauri's own close: wait for the handler, then destroy the window unless it was stopped. */
async function closeWindow(during?: () => void) {
  let handler: Handler | null = null
  const win = {
    onCloseRequested: vi.fn(async (h: Handler) => {
      handler = h
      return () => {}
    }),
  }
  await saveOnClose(win as never)
  const event = { preventDefault: vi.fn() }
  const done = handler!(event)
  during?.()
  await done
  return { destroyed: event.preventDefault.mock.calls.length === 0, onDisk: disk.items }
}

const onDisk = (items: unknown, id: string) =>
  (items as Presentation[] | null)?.find((p) => p.id === id)

beforeAll(async () => {
  await Promise.all([hydratePresentations(), hydrateSchedule(), hydrateSettings(), hydrateNdi()])
  startDeckFollow()
})

beforeEach(() => {
  disk.fail = false
  disk.failFile = null
  disk.hold = null
  askMock.mockReset()
  // A row whose deck is gone holds the library's write back, so none may stay.
  useScheduleStore.setState({ items: [] })
  usePresentationStore.getState().openNew()
})

describe("saveOnClose", () => {
  // Quit from the macOS menu ends Hark after a few seconds unless the page answers.
  // The operator may be reading "Quit without saving?" for longer than that.
  it("answers Quit at once, before it saves or asks", async () => {
    vi.mocked(invoke).mockClear()
    let answered = false
    await closeWindow(() => {
      answered = vi.mocked(invoke).mock.calls[0]?.[0] === "close_heard"
    })
    expect(answered).toBe(true)
  })

  it("writes the sermon summary draft too", async () => {
    flushSermon.mockClear()
    expect((await closeWindow()).destroyed).toBe(true)
    expect(flushSermon).toHaveBeenCalled()
  })

  it("writes a settings change and an NDI change made just before the close", async () => {
    useSettingsStore.getState().setGain(1.75)
    const audience = useNdiStore.getState().audience
    useNdiStore.setState({ audience: { ...audience, sourceName: "Hall feed" } })
    // Their debounce has not run out, so nothing is on disk yet.
    expect(disk.saved["settings.json"]?.gain).not.toBe(1.75)
    expect((await closeWindow()).destroyed).toBe(true)
    expect(disk.saved["settings.json"]?.gain).toBe(1.75)
    expect((disk.saved["ndi.json"]?.audience as { sourceName: string }).sourceName).toBe(
      "Hall feed",
    )
  })

  it("writes media, theme, brand kit and Bible changes made just before the close", async () => {
    await Promise.all([
      hydrateMedia(),
      hydrateBroadcastThemes(),
      hydratePresentationThemes(),
      hydrateBrandKit(),
      initBiblePersistence(),
    ])
    useMediaStore.setState({ leftovers: ["/old.mp4"] })
    const other = BUILTIN_THEMES.at(-1)!.id
    useBroadcastStore.setState({ songThemeId: other })
    usePresentationStore.setState({ defaultPresentationThemeId: "mine" })
    useBrandStore.getState().addColour("#38d6ff")
    useBibleStore.setState({ activeTranslationId: 7 })

    await closeWindow()
    expect(disk.saved["media-library.json"]).toMatchObject({ leftovers: ["/old.mp4"] })
    expect(disk.saved["broadcast-themes.json"]).toMatchObject({ songThemeId: other })
    expect(disk.saved["presentation-themes.json"]).toMatchObject({
      defaultPresentationThemeId: "mine",
    })
    expect(disk.saved["brand-kit.json"]).toMatchObject({ kit: { colours: ["#38d6ff"] } })
    expect(disk.saved["bible.json"]).toMatchObject({ activeTranslationId: 7 })
  })

  it("writes the open deck, edits and all, before the window goes", async () => {
    // An edit the Studio hasn't saved yet: its pause hasn't run out.
    usePresentationStore.getState().addText()
    const draft = usePresentationStore.getState().draft!

    const { destroyed, onDisk: items } = await closeWindow()
    expect(destroyed).toBe(true)
    expect(onDisk(items, draft.id)?.slides[0].elements.map((e) => e.id)).toEqual(
      draft.slides[0].elements.map((e) => e.id),
    )
  })

  it("writes an edit made while the close write runs", async () => {
    const id = usePresentationStore.getState().draft!.id
    const { destroyed, onDisk: items } = await closeWindow(() =>
      usePresentationStore.getState().setTitle("Renamed while closing"),
    )
    expect(destroyed).toBe(true)
    expect(onDisk(items, id)?.title).toBe("Renamed while closing")
    expect(askMock).not.toHaveBeenCalled()
  })

  it("asks before quitting when the write fails, and stays open on Don't quit", async () => {
    disk.fail = true
    askMock.mockResolvedValue(false)
    expect((await closeWindow()).destroyed).toBe(false)
    expect(askMock).toHaveBeenCalledWith(
      expect.stringContaining("If you quit now, your latest changes are lost."),
      expect.objectContaining({ okLabel: "Quit without saving" }),
    )

    askMock.mockResolvedValue(true)
    expect((await closeWindow()).destroyed).toBe(true)
  })

  it("names the schedule when only the schedule write fails", async () => {
    disk.failFile = "schedule.json"
    askMock.mockResolvedValue(false)
    const ps = usePresentationStore.getState
    ps().saveEditor()
    useScheduleStore.getState().addPresentation(ps().items.find((p) => p.id === ps().draft!.id)!)
    expect((await closeWindow()).destroyed).toBe(false)
    const [message, opts] = askMock.mock.calls.at(-1)!
    expect(message).toContain("the schedule")
    expect(message).not.toContain("deck changes")
    expect(opts.title).toBe("The schedule didn't save")
  })

  describe("a theme draft", () => {
    afterEach(() => {
      usePresentationStore.getState().closeThemeDesigner()
      useBroadcastStore.setState({ isDesignerOpen: false, draftTheme: null, editingThemeId: null })
    })

    it("asks before quitting with an unsaved Scripture theme, and stays open on Don't quit", async () => {
      useBroadcastStore.setState({ designerTab: "scripture", isDesignerOpen: true })
      openTheme(BUILTIN_THEMES[0].id)
      useBroadcastStore.getState().updateDraft({ name: "Edited" })
      askMock.mockResolvedValue(false)
      expect((await closeWindow()).destroyed).toBe(false)
      expect(askMock).toHaveBeenCalledWith(
        expect.stringContaining("theme in the Studio"),
        expect.objectContaining({ cancelLabel: "Don't quit" }),
      )
      askMock.mockResolvedValue(true)
      expect((await closeWindow()).destroyed).toBe(true)
    })

    it("asks before quitting with an unsaved Presentation theme", async () => {
      usePresentationStore.getState().closeEditor()
      useBroadcastStore.setState({ designerTab: "presentation", isDesignerOpen: true })
      openPresentationTheme()
      usePresentationStore.getState().setThemeDraftName("Edited")
      askMock.mockResolvedValue(false)
      expect((await closeWindow()).destroyed).toBe(false)
      expect(askMock).toHaveBeenCalledTimes(1)
    })

    it("does not ask until an open theme has unsaved changes", async () => {
      askMock.mockResolvedValue(true)
      useBroadcastStore.setState({ designerTab: "scripture", isDesignerOpen: true })
      openTheme(BUILTIN_THEMES[0].id)
      expect((await closeWindow()).destroyed).toBe(true)
      expect(askMock).not.toHaveBeenCalled()

      useBroadcastStore.getState().updateDraft({ name: "Edited" })
      await closeWindow()
      expect(askMock).toHaveBeenCalledTimes(1)
    })
  })

  it("still closes when the handler throws", async () => {
    disk.fail = true
    askMock.mockRejectedValue(new Error("no dialog"))
    const err = vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await closeWindow()).destroyed).toBe(true)

    // Something deeper breaks: the handler must not throw, or Tauri never closes.
    const spy = vi.spyOn(usePresentationStore, "getState").mockImplementation(() => {
      throw new Error("store gone")
    })
    expect((await closeWindow()).destroyed).toBe(true)
    spy.mockRestore()
    err.mockRestore()
  })

  it("stops a second close while the write runs, and closes once the write lands", async () => {
    const handler = await listen()
    let release!: () => void
    disk.hold = new Promise((resolve) => (release = resolve))
    usePresentationStore.getState().setTitle("Held write")
    const id = usePresentationStore.getState().draft!.id

    const first = { preventDefault: vi.fn() }
    const closing = handler(first)
    const second = { preventDefault: vi.fn() }
    await handler(second)
    expect(second.preventDefault).toHaveBeenCalled()
    expect(onDisk(disk.items, id)?.title).not.toBe("Held write")

    release()
    await closing
    expect(first.preventDefault).not.toHaveBeenCalled()
    expect(onDisk(disk.items, id)?.title).toBe("Held write")
    expect(askMock).not.toHaveBeenCalled()
  })

  it("writes a scheduled deck's saved row before its deck leaves the library", async () => {
    const ps = usePresentationStore.getState
    ps().insertSlide(null)
    ps().insertSlide(null)
    const [a, b, c] = ps().draft!.slides.map((x) => x.id)
    ps().saveEditor()
    useScheduleStore.getState().addPresentation(ps().items.find((p) => p.id === ps().draft!.id)!)
    const id = ps().draft!.id
    // Hide B and save, as Done does, then delete the deck and quit before the
    // schedule's own pause runs out.
    ps().setSlidesHidden([b], true)
    ps().saveEditor()
    ps().closeEditor()
    ps().removeItem(id)

    const { destroyed, onDisk: items } = await closeWindow()
    expect(destroyed).toBe(true)
    expect(onDisk(items, id)).toBeUndefined()
    const row = (disk.schedule as ScheduleItem[] | null)?.find(
      (r) => r.kind === "presentation" && r.presentationId === id,
    )
    expect(row?.kind === "presentation" && row.slides.map((x) => x.id)).toEqual([a, c])
  })

  it("has the row's copy on disk before the library drops its deck", async () => {
    const ps = usePresentationStore.getState
    ps().insertSlide(null)
    const [a, b] = ps().draft!.slides.map((x) => x.id)
    ps().saveEditor()
    const id = ps().draft!.id
    useScheduleStore.getState().addPresentation(ps().items.find((p) => p.id === id)!)
    // The deck is on disk, so removing it later is a delete the row must wait for.
    expect(await flushPresentations()).toBe(true)
    ps().setSlidesHidden([b], true)
    ps().saveEditor()
    ps().closeEditor()
    ps().removeItem(id)

    // The library's own pause runs out, with no quit.
    expect(await flushPresentations()).toBe(true)
    expect(onDisk(disk.items, id)).toBeUndefined()
    const row = (disk.scheduleAtLibrary as ScheduleItem[] | null)?.find(
      (r) => r.kind === "presentation" && r.presentationId === id,
    )
    expect(row?.kind === "presentation" && row.slides.map((x) => x.id)).toEqual([a])
  })

  it("holds a deck's delete back while the row's copy fails to write, then writes both", async () => {
    const ps = usePresentationStore.getState
    ps().insertSlide(null)
    const [a, b] = ps().draft!.slides.map((x) => x.id)
    ps().saveEditor()
    const id = ps().draft!.id
    useScheduleStore.getState().addPresentation(ps().items.find((p) => p.id === id)!)
    expect(await flushPresentations()).toBe(true)
    ps().setSlidesHidden([b], true)
    ps().saveEditor()
    ps().closeEditor()
    ps().removeItem(id)

    // The schedule write fails, so the library keeps the deck on disk.
    disk.failFile = "schedule.json"
    const writes = disk.libraryWrites
    expect(await flushPresentations()).toBe(false)
    expect(disk.libraryWrites).toBe(writes)
    expect(onDisk(disk.items, id)).toBeDefined()

    // The next try writes the row's copy, then the delete.
    disk.failFile = null
    expect(await flushPresentations()).toBe(true)
    expect(onDisk(disk.items, id)).toBeUndefined()
    const row = (disk.scheduleAtLibrary as ScheduleItem[] | null)?.find(
      (r) => r.kind === "presentation" && r.presentationId === id,
    )
    expect(row?.kind === "presentation" && row.slides.map((x) => x.id)).toEqual([a])
  })

  it("writes an edit to a scheduled deck that stays in the library without waiting on the schedule", async () => {
    const ps = usePresentationStore.getState
    ps().saveEditor()
    const id = ps().draft!.id
    useScheduleStore.getState().addPresentation(ps().items.find((p) => p.id === id)!)
    expect(await flushPresentations()).toBe(true)
    expect(await saveLatest()).toBe(true)

    // The schedule file cannot be written, and the deck is edited.
    disk.failFile = "schedule.json"
    ps().setTitle("Edited while the schedule fails")
    ps().saveEditor()
    ps().closeEditor()
    const writes = disk.libraryWrites
    expect(await flushPresentations()).toBe(true)
    expect(disk.libraryWrites).toBe(writes + 1)
    expect(onDisk(disk.items, id)?.title).toBe("Edited while the schedule fails")
    // The schedule file did not take the new title: its write failed.
    const row = (disk.schedule as ScheduleItem[] | null)?.find(
      (r) => r.kind === "presentation" && r.presentationId === id,
    )
    expect(row?.kind === "presentation" && row.title).not.toBe("Edited while the schedule fails")
  })

  it("fails when only the schedule write fails, and writes it again on the next try", async () => {
    const ps = usePresentationStore.getState
    ps().saveEditor()
    const deck = ps().items.find((p) => p.id === ps().draft!.id)!
    expect(await flushPresentations()).toBe(true)
    ps().closeEditor()
    disk.failFile = "schedule.json"
    useScheduleStore.getState().addPresentation(deck)
    const row = useScheduleStore.getState().items.at(-1)!
    expect(await saveLatest()).toBe(false)
    expect((disk.schedule as ScheduleItem[] | null)?.at(-1)?.id).not.toBe(row.id)

    // Nothing has changed since, but the row never reached the disk.
    disk.failFile = null
    expect(await saveLatest()).toBe(true)
    expect((disk.schedule as ScheduleItem[] | null)?.at(-1)?.id).toBe(row.id)
    // Once it is on disk, a save with nothing new writes nothing.
    const writes = disk.scheduleWrites
    expect(await saveLatest()).toBe(true)
    expect(disk.scheduleWrites).toBe(writes)
  })

  it("writes the library again on the next try after its write failed", async () => {
    const ps = usePresentationStore.getState
    ps().setTitle("Failed once")
    const id = ps().draft!.id
    // Done with the editor closed, so the retry has no draft to publish.
    disk.failFile = "presentations-library.json"
    ps().saveEditor()
    ps().closeEditor()
    expect(await saveLatest()).toBe(false)
    expect(onDisk(disk.items, id)).toBeUndefined()

    disk.failFile = null
    expect(await saveLatest()).toBe(true)
    expect(onDisk(disk.items, id)?.title).toBe("Failed once")
    const writes = disk.libraryWrites
    expect(await saveLatest()).toBe(true)
    expect(disk.libraryWrites).toBe(writes)
  })

  it("waits for a schedule change still in its pause", async () => {
    const ps = usePresentationStore.getState
    ps().saveEditor()
    const deck = ps().items.find((p) => p.id === ps().draft!.id)!
    expect(await flushPresentations()).toBe(true)
    ps().closeEditor()
    useScheduleStore.getState().addPresentation(deck)
    const row = useScheduleStore.getState().items.at(-1)!

    expect((await closeWindow()).destroyed).toBe(true)
    expect((disk.schedule as ScheduleItem[] | null)?.at(-1)?.id).toBe(row.id)
  })

  it("writes a schedule change made while the close write runs", async () => {
    const ps = usePresentationStore.getState
    ps().saveEditor()
    const deck = ps().items.find((p) => p.id === ps().draft!.id)!
    const handler = await listen()
    let release!: () => void
    disk.hold = new Promise((resolve) => (release = resolve))
    const writes = disk.libraryWrites
    const event = { preventDefault: vi.fn() }
    const closing = handler(event)
    // The deck's write is out and held when the row is added.
    await vi.waitFor(() => expect(disk.libraryWrites).toBe(writes + 1))
    useScheduleStore.getState().addPresentation(deck)
    const row = useScheduleStore.getState().items.at(-1)!
    release()
    disk.hold = null
    await closing
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect((disk.schedule as ScheduleItem[] | null)?.at(-1)?.id).toBe(row.id)
  })

  it("closes after one write when quit comes while Done is writing", async () => {
    const ps = usePresentationStore.getState
    ps().setTitle("Done then quit")
    const id = ps().draft!.id
    let release!: () => void
    disk.hold = new Promise((resolve) => (release = resolve))
    const writes = disk.libraryWrites

    const done = saveBeforeLeaving("studio")
    // Done's write is out. The operator quits before it lands.
    await new Promise((resolve) => setTimeout(resolve, 0))
    let closed = false
    const closing = closeWindow().then((r) => ((closed = true), r))
    release()
    disk.hold = null
    await Promise.all([done, closing])
    expect(closed).toBe(true)
    expect((await closing).destroyed).toBe(true)
    expect(await done).toBe(true)
    expect(disk.libraryWrites - writes).toBe(1)
    expect(onDisk(disk.items, id)?.title).toBe("Done then quit")
  })

  describe("a write that stalls", () => {
    let release: () => void
    beforeEach(() => {
      vi.useFakeTimers()
      disk.hold = new Promise((resolve) => (release = resolve))
    })
    // Let the held write land, so the next test's write isn't queued behind it.
    afterEach(async () => {
      release()
      await vi.runAllTimersAsync()
      vi.useRealTimers()
    })

    it("asks once whether to quit without saving, and Quit closes", async () => {
      const handler = await listen()
      let answer!: (quit: boolean) => void
      askMock.mockReturnValue(new Promise((resolve) => (answer = resolve)))

      const first = { preventDefault: vi.fn() }
      let closed = false
      void handler(first).then(() => (closed = true))
      await vi.advanceTimersByTimeAsync(SAVE_STALL_MS - 100)
      expect(askMock).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(askMock).toHaveBeenCalledTimes(1)
      expect(askMock).toHaveBeenCalledWith(
        // The write covers the schedule and settings too, so it can't name the deck.
        expect.stringContaining("still writing your latest changes to disk"),
        expect.objectContaining({
          title: "Quit without saving?",
          okLabel: "Quit without saving",
          cancelLabel: "Wait",
        }),
      )

      // Closing again while the question is open does not close or ask again.
      const second = { preventDefault: vi.fn() }
      await handler(second)
      await vi.advanceTimersByTimeAsync(SAVE_STALL_MS * 2)
      expect(second.preventDefault).toHaveBeenCalled()
      expect(askMock).toHaveBeenCalledTimes(1)
      expect(closed).toBe(false)

      answer(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(closed).toBe(true)
      expect(first.preventDefault).not.toHaveBeenCalled()
    })

    it("Wait keeps the window until the write lands", async () => {
      const handler = await listen()
      askMock.mockResolvedValue(false)
      usePresentationStore.getState().setTitle("Slow write")
      const id = usePresentationStore.getState().draft!.id

      const first = { preventDefault: vi.fn() }
      let closed = false
      void handler(first).then(() => (closed = true))
      await vi.advanceTimersByTimeAsync(SAVE_STALL_MS + 100)
      expect(askMock).toHaveBeenCalledTimes(1)
      expect(closed).toBe(false)

      release()
      await vi.advanceTimersByTimeAsync(100)
      expect(closed).toBe(true)
      expect(first.preventDefault).not.toHaveBeenCalled()
      expect(onDisk(disk.items, id)?.title).toBe("Slow write")
    })
  })
})

/**
 * A start where the deck library never loaded. Its decks are not written this
 * session, and the operator was told so at start.
 */
describe("a quit when the deck library never loaded", () => {
  async function restart() {
    vi.resetModules()
    disk.failOpen = true
    const [decks, schedule, { saveOnClose: onClose }] = await Promise.all([
      import("@/stores/presentation-store"),
      import("@/stores/schedule-store"),
      import("./save-on-close"),
    ])
    await decks.hydratePresentations().catch(() => {})
    await schedule.hydrateSchedule()
    schedule.useScheduleStore.getState().addMedia({
      id: "m1",
      kind: "image",
      src: "/a.png",
      path: "/a.png",
      name: "a",
      fit: "cover",
      loop: false,
      mute: false,
    })
    let handler: Handler | null = null
    await onClose({
      onCloseRequested: async (h: Handler) => {
        handler = h
        return () => {}
      },
    } as never)
    return { quit: handler!, rows: schedule.useScheduleStore.getState().items }
  }
  afterEach(() => void (disk.failOpen = false))

  it("saves the rest and doesn't ask about the decks", async () => {
    const { quit, rows } = await restart()
    const writes = disk.libraryWrites
    const event = { preventDefault: vi.fn() }
    await quit(event)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(askMock).not.toHaveBeenCalled()
    expect(disk.libraryWrites).toBe(writes)
    expect((disk.schedule as ScheduleItem[]).at(-1)?.id).toBe(rows.at(-1)!.id)
  })

  it("still asks when the schedule didn't save, and names only that", async () => {
    const { quit } = await restart()
    disk.failFile = "schedule.json"
    askMock.mockResolvedValue(false)
    const event = { preventDefault: vi.fn() }
    await quit(event)
    expect(event.preventDefault).toHaveBeenCalled()
    const [message, opts] = askMock.mock.calls.at(-1)!
    expect(message).toContain("couldn't write the schedule to disk")
    expect(opts.title).toBe("The schedule didn't save")
  })
})

/** Install the close handler and hand it back, as Tauri would call it. */
async function listen(): Promise<Handler> {
  let handler: Handler | null = null
  await saveOnClose({
    onCloseRequested: async (h: Handler) => {
      handler = h
      return () => {}
    },
  } as never)
  return handler!
}
