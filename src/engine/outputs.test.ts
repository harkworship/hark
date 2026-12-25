import { beforeEach, describe, expect, it, vi } from "vitest"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { NDI_FEED_OFF, useNdiFeeds } from "@/stores/ndi-store"
import type { ScreenTrouble } from "@/lib/screens"
import { useOutputStore } from "@/stores/output-store"
import { island } from "./island"
import { APPLY_WAIT_MS, outputs, PENDING_WAIT_MS, startOutputEvents } from "./outputs"
import { ANSWER_WAIT_MS, RESTART_WAIT_MS } from "./room-page"

const replies = new Map<string, (answer: unknown) => void>()
const refusals = new Map<string, (error: unknown) => void>()
const handlers = new Map<string, (e: { payload: unknown }) => void>()
/** Every command asked for, in order, with its arguments. */
const asked: { cmd: string; args: unknown }[] = []

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => {
    asked.push({ cmd, args })
    return new Promise((resolve, reject) => {
      replies.set(cmd, resolve)
      refusals.set(cmd, reject)
    })
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
}))

const flush = () => new Promise<void>((r) => setTimeout(r, 0))

/** The room window answers the last push, as it does once it puts a cut up. */
function answer() {
  const push = asked.filter((a) => a.cmd === "set_live_output").at(-1)!
  const { cut } = (push.args as { payload: { cut: number } }).payload
  handlers.get("live-output-applied")!({ payload: cut })
}

beforeEach(() => {
  replies.clear()
  refusals.clear()
  handlers.clear()
  asked.length = 0
  island.reset()
  useOutputStore.setState(useOutputStore.getInitialState(), true)
})

const projector = {
  name: "Epson",
  position: { x: 1920, y: 0 },
  size: { width: 1920, height: 1080 },
}
const laptop = {
  name: "Built-in",
  position: { x: 0, y: 0 },
  size: { width: 1920, height: 1080 },
}

describe("output visibility", () => {
  it("counts the room's frame as kept from before a load each time the events start", async () => {
    let stop = startOutputEvents()
    handlers.get("live-output-changed")!({ payload: { backgroundKey: "sent" } })
    expect(useOutputStore.getState().retainedKept).toBe(false)
    stop()
    stop = startOutputEvents()
    expect(useOutputStore.getState().retainedKept).toBe(true)
    stop()
  })

  it("names what the backend says the room shows, whatever kind it is", () => {
    const stop = startOutputEvents()
    const named = (payload: object) => {
      handlers.get("live-output-changed")!({ payload })
      return useOutputStore.getState().retainedTitle
    }
    const names = [
      { verse: { reference: "John 3:16" } },
      { media: { name: "Baptism" } },
      { slide: {} },
      { countdown: {} },
      {},
    ].map(named)
    stop()

    expect(names).toEqual(["John 3:16", "Baptism", "A slide", "Countdown", null])
  })

  it("follows the backend's answer when nothing changed meanwhile", async () => {
    const stop = startOutputEvents()
    replies.get("live_output_is_open")!(true)
    await flush()
    // An open screen also says which display it was last shown on.
    replies.get("live_output_shown_on")!({
      display: projector,
      chosen: true,
      checked: true,
      on: projector,
    })
    await flush()
    stop()

    expect(useOutputStore.getState().outputOpen).toBe(true)
    expect(useOutputStore.getState().shownOn.live).toEqual(projector)
    expect(useOutputStore.getState().shownAs.live).toEqual({ chosen: true, unconfirmed: false })
  })

  it("asks again when the backend couldn't say whether a screen is open", async () => {
    vi.useFakeTimers()
    const stop = startOutputEvents()
    refusals.get("live_output_is_open")!("busy")
    await vi.advanceTimersByTimeAsync(PENDING_WAIT_MS)
    replies.get("live_output_is_open")!(true)
    await vi.advanceTimersByTimeAsync(0)
    replies.get("live_output_shown_on")!(null)
    await vi.advanceTimersByTimeAsync(0)
    stop()
    vi.useRealTimers()

    expect(useOutputStore.getState().outputOpen).toBe(true)
  })

  it("gives up asking after a while, and logs it once", async () => {
    vi.useFakeTimers()
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const stop = startOutputEvents()
    for (let n = 0; n < 40; n++) {
      refusals.get("live_output_is_open")!("busy")
      await vi.advanceTimersByTimeAsync(PENDING_WAIT_MS)
    }
    const asks = asked.filter((a) => a.cmd === "live_output_is_open").length
    stop()
    vi.useRealTimers()

    expect(asks).toBe(20)
    expect(logged).toHaveBeenCalledTimes(1)
    logged.mockRestore()
  })

  it("keeps apart where a show sent the window and where it was read back", async () => {
    const stop = startOutputEvents()
    replies.get("live_output_is_open")!(true)
    await flush()
    // Before this window reloaded, a show sent the window to the projector,
    // and the read-back found it still on the laptop.
    replies.get("live_output_shown_on")!({
      display: projector,
      chosen: true,
      checked: true,
      on: laptop,
    })
    await flush()
    stop()

    expect(useOutputStore.getState().shownOn.live).toEqual(projector)
    expect(useOutputStore.getState().shownAs.live).toEqual({ chosen: true, unconfirmed: true })
  })

  it("knows a show that fell back to another display wasn't the choice", async () => {
    const stop = startOutputEvents()
    replies.get("live_output_is_open")!(true)
    await flush()
    // A show without a read-back says nothing against the display.
    replies.get("live_output_shown_on")!({
      display: laptop,
      chosen: false,
      checked: false,
      on: null,
    })
    await flush()
    expect(useOutputStore.getState().shownAs.live).toEqual({ chosen: false, unconfirmed: false })
    // A closed screen keeps nothing of how it was shown.
    handlers.get("screen-hidden")!({ payload: "live" })
    stop()

    expect(useOutputStore.getState().shownAs.live).toEqual({ chosen: true, unconfirmed: false })
  })

  it("keeps a hide that lands while an older refresh is out", async () => {
    useOutputStore.setState({ outputOpen: true })
    const stop = startOutputEvents()
    // The operator hides the output after the refresh asked but before it answered.
    handlers.get("screen-hidden")!({ payload: "live" })
    replies.get("live_output_is_open")!(true)
    await flush()
    stop()

    expect(useOutputStore.getState().outputOpen).toBe(false)
  })

  it("keeps a hide that lands while it is still asking which display the screen is on", async () => {
    const stop = startOutputEvents()
    replies.get("live_output_is_open")!(true)
    await flush()
    handlers.get("screen-hidden")!({ payload: "live" })
    replies.get("live_output_shown_on")!({
      display: projector,
      chosen: true,
      checked: true,
      on: projector,
    })
    await flush()
    stop()

    expect(useOutputStore.getState().outputOpen).toBe(false)
    expect(useOutputStore.getState().shownOn.live).toBeNull()
  })

  it("keeps a screen closed when it is hidden on its own while a show waits", async () => {
    const stop = startOutputEvents()
    replies.get("live_output_is_open")!(false)
    await flush()
    // A pick waits for the read-back. The screen covers the operator's
    // display, and Esc there hides it before the reply comes.
    const shown = outputs.show("live", undefined, true)
    await flush()
    // A hidden room window gets Program first.
    replies.get("set_live_output")?.(undefined)
    await flush()
    answer()
    await flush()
    handlers.get("screen-hidden")!({ payload: "live" })
    const display = {
      name: "Built-in",
      position: { x: 0, y: 0 },
      size: { width: 1920, height: 1080 },
    }
    replies.get("show_live_output")!({
      chosen: true,
      display,
      index: 0,
      on: display,
      hidden: false,
    })
    expect(await shown).toBeNull()
    stop()

    expect(useOutputStore.getState().outputOpen).toBe(false)
  })
})

describe("showing a hidden room window", () => {
  it("sends Program before it shows the window", async () => {
    const shown = outputs.show("live", undefined, true)
    await flush()
    expect(asked.map((a) => a.cmd)).toEqual(["set_live_output"])
    replies.get("set_live_output")!(undefined)
    await flush()
    // Even with nothing held, the window may still hold what it had when it
    // was hidden, so the show waits for its answer.
    expect(asked.map((a) => a.cmd)).toEqual(["set_live_output"])
    answer()
    await flush()
    expect(asked.map((a) => a.cmd)).toEqual(["set_live_output", "show_live_output"])
    replies.get("show_live_output")!({ chosen: true, display: laptop, index: 0, on: laptop })
    await shown
    // The show stops listening for the window's answer.
    expect(handlers.has("live-output-applied")).toBe(false)
    // Nothing is sent after the show, so no frame lands once the room sees it.
    expect(asked.map((a) => a.cmd)).toEqual(["set_live_output", "show_live_output"])
  })

  it("waits for the window to put up Program when it held a frame", async () => {
    vi.useFakeTimers()
    try {
      // After a reload, the backend still holds a verse that left Program.
      useOutputStore.setState({ retainedOnAir: true })
      const shown = outputs.show("live", undefined, true)
      await vi.advanceTimersByTimeAsync(0)
      const push = asked.find((a) => a.cmd === "set_live_output")!
      const cut = (push.args as { payload: { cut: number } }).payload.cut
      expect(cut).toEqual(expect.any(Number))
      replies.get("set_live_output")!(undefined)
      await vi.advanceTimersByTimeAsync(0)
      // The push landed in the backend, but the window hasn't put it up.
      expect(asked.some((a) => a.cmd === "show_live_output")).toBe(false)
      // An answer for another push doesn't count.
      handlers.get("live-output-applied")!({ payload: cut - 1 })
      await vi.advanceTimersByTimeAsync(0)
      expect(asked.some((a) => a.cmd === "show_live_output")).toBe(false)
      handlers.get("live-output-applied")!({ payload: cut })
      await vi.advanceTimersByTimeAsync(0)
      expect(asked.map((a) => a.cmd)).toEqual(["set_live_output", "show_live_output"])
      replies.get("show_live_output")!({ chosen: true, display: laptop, index: 0, on: laptop })
      await shown
    } finally {
      vi.useRealTimers()
    }
  })

  it("waits for the answer when Show comes before the kept frame after a reload", async () => {
    vi.useFakeTimers()
    try {
      // This window reloaded. The backend hasn't said yet what it kept, so
      // nothing here knows the room window holds an old verse.
      const stop = startOutputEvents()
      replies.get("live_output_is_open")!(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(useOutputStore.getState().retainedOnAir).toBe(false)
      const shown = outputs.show("live")
      await vi.advanceTimersByTimeAsync(0)
      const push = asked.find((a) => a.cmd === "set_live_output")!
      expect((push.args as { payload: { cut?: number } }).payload.cut).toEqual(expect.any(Number))
      replies.get("set_live_output")!(undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(asked.some((a) => a.cmd === "show_live_output")).toBe(false)
      answer()
      await vi.advanceTimersByTimeAsync(0)
      expect(asked.some((a) => a.cmd === "show_live_output")).toBe(true)
      replies.get("show_live_output")!({ chosen: true, display: laptop, index: 0, on: null })
      await shown
      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps the window hidden, and says so, when the window never answers", async () => {
    vi.useFakeTimers()
    try {
      useOutputStore.setState({ retainedOnAir: true })
      const shown = outputs.toggle("live")
      await vi.advanceTimersByTimeAsync(0)
      replies.get("set_live_output")!(undefined)
      await vi.advanceTimersByTimeAsync(APPLY_WAIT_MS)
      // The page may have locked up, so it is started again, once.
      expect(asked.map((a) => a.cmd)).toEqual(["set_live_output", "restart_live_output"])
      await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
      await shown
      expect(asked.some((a) => a.cmd === "show_live_output")).toBe(false)
      expect(useOutputStore.getState().outputOpen).toBe(false)
      const notice = island.get().notice!
      expect(notice).toMatchObject({ tone: "warn", title: "The room screen stays hidden" })

      // Retry sends Program again and shows the window once it answers.
      notice.action!.run()
      await vi.advanceTimersByTimeAsync(0)
      replies.get("set_live_output")!(undefined)
      await vi.advanceTimersByTimeAsync(0)
      answer()
      await vi.advanceTimersByTimeAsync(0)
      replies.get("show_live_output")!({ chosen: true, display: laptop, index: 0, on: null })
      await vi.advanceTimersByTimeAsync(0)
      expect(useOutputStore.getState().outputOpen).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it("shows the window once a page that never answered is back with Program", async () => {
    vi.useFakeTimers()
    const stop = startOutputEvents()
    try {
      const shown = outputs.toggle("live")
      await vi.advanceTimersByTimeAsync(0)
      replies.get("set_live_output")!(undefined)
      await vi.advanceTimersByTimeAsync(APPLY_WAIT_MS)
      expect(island.get().notice).toMatchObject({ title: "Restarting the room screen" })
      expect(asked.some((a) => a.cmd === "show_live_output")).toBe(false)

      handlers.get("live-output-answered")!({ payload: Number.MAX_SAFE_INTEGER })
      await vi.advanceTimersByTimeAsync(0)
      replies.get("show_live_output")!({ chosen: true, display: laptop, index: 0, on: null })
      await shown
      expect(useOutputStore.getState().outputOpen).toBe(true)
    } finally {
      stop()
      vi.useRealTimers()
    }
  })

  it("keeps the window hidden, and says so, when the push fails", async () => {
    const shown = outputs.toggle("live")
    await flush()
    refusals.get("set_live_output")!("The backend didn't take the frame.")
    await shown
    expect(asked.map((a) => a.cmd)).toEqual(["set_live_output"])
    expect(useOutputStore.getState().outputOpen).toBe(false)
    expect(island.get().notice).toMatchObject({ title: "The room screen stays hidden" })
    expect(island.get().notice?.action?.label).toBe("Retry")
  })
})

describe("a frame the room leaves unanswered", () => {
  const errors = () => island.get().errors.map((e) => e.title)

  it("is said while the room is on, and no longer once it is off", async () => {
    vi.useFakeTimers()
    const stop = startOutputEvents()
    try {
      useOutputStore.setState({ outputOpen: true })
      handlers.get("live-output-changed")!({ payload: { backgroundKey: "sent", push: 5 } })
      await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS)
      expect(errors()).toEqual(["The room screen stopped answering"])

      // The stage display going off says nothing about the room.
      handlers.get("screen-hidden")!({ payload: "stage" })
      expect(errors()).toEqual(["The room screen stopped answering"])
      handlers.get("screen-hidden")!({ payload: "live" })
      expect(errors()).toEqual([])
    } finally {
      stop()
      vi.useRealTimers()
    }
  })

  it("isn't asked about when this window only read what the backend kept", async () => {
    vi.useFakeTimers()
    const stop = startOutputEvents()
    try {
      useOutputStore.setState({ outputOpen: true })
      await vi.advanceTimersByTimeAsync(0)
      replies.get("get_live_output")!({ backgroundKey: "kept", push: 5 })
      await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS)
      expect(errors()).toEqual([])
    } finally {
      stop()
      vi.useRealTimers()
    }
  })
})

describe("a push to the room that fails", () => {
  it("keeps the window hidden even when the room answers that cut", async () => {
    void outputs.toggle("live")
    await flush()
    // The backend refused the frame, yet an answer for this cut still comes,
    // as when the room window put up a frame a refused push left behind.
    refusals.get("set_live_output")!("The backend didn't take the frame.")
    answer()
    await flush()
    expect(asked.some((a) => a.cmd === "show_live_output")).toBe(false)
    expect(useOutputStore.getState().outputOpen).toBe(false)
    expect(island.get().notice).toMatchObject({ title: "The room screen stays hidden" })
  })

  it("says the room stays hidden at once, without waiting for an answer", async () => {
    vi.useFakeTimers()
    try {
      void outputs.toggle("live")
      await vi.advanceTimersByTimeAsync(0)
      refusals.get("set_live_output")!("The backend didn't take the frame.")
      await vi.advanceTimersByTimeAsync(0)
      // No time passed, so this is not the answer wait running out.
      expect(island.get().notice).toMatchObject({ title: "The room screen stays hidden" })
      expect(asked.some((a) => a.cmd === "show_live_output")).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it("leaves the room up when Retry is pressed after it was shown another way", async () => {
    const first = outputs.toggle("live")
    await flush()
    refusals.get("set_live_output")!("The backend didn't take the frame.")
    await first
    const notice = island.get().notice!
    expect(notice).toMatchObject({ title: "The room screen stays hidden" })

    // The operator presses Show again, and this time the room shows.
    const second = outputs.toggle("live")
    await flush()
    replies.get("set_live_output")!(undefined)
    await flush()
    answer()
    await flush()
    replies.get("show_live_output")!({ chosen: true, display: laptop, index: 0, on: laptop })
    await second
    expect(useOutputStore.getState().outputOpen).toBe(true)

    // The old notice's Retry is still there. It must not hide the room.
    asked.length = 0
    notice.action!.run()
    await flush()
    expect(asked.map((a) => a.cmd)).toEqual([])
    expect(useOutputStore.getState().outputOpen).toBe(true)
  })
})

describe("a read-back that stays pending", () => {
  it("stops asking after the last ask and keeps what the backend said", async () => {
    vi.useFakeTimers()
    try {
      const stop = startOutputEvents()
      const pending = { display: projector, chosen: true, checked: true, pending: true, on: null }
      let asks = 0
      // The backend keeps saying the read-back is still running.
      for (;;) {
        replies.get("live_output_is_open")!(true)
        await vi.advanceTimersByTimeAsync(0)
        replies.get("live_output_shown_on")!(pending)
        await vi.advanceTimersByTimeAsync(0)
        asks++
        const before = asked.length
        await vi.advanceTimersByTimeAsync(PENDING_WAIT_MS)
        if (asked.length === before || asks > 25) break
      }
      expect(asks).toBe(20)
      // Nothing more is asked, however long it waits.
      const before = asked.length
      await vi.advanceTimersByTimeAsync(PENDING_WAIT_MS * 40)
      expect(asked.length).toBe(before)
      expect(useOutputStore.getState().outputOpen).toBe(true)
      expect(useOutputStore.getState().shownOn.live).toEqual(projector)
      expect(useOutputStore.getState().shownAs.live).toEqual({ chosen: true, unconfirmed: true })
      stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("pressing Show again while a show is out", () => {
  it("starts no second show, and a later press works again", async () => {
    const first = outputs.toggle("live")
    const second = outputs.toggle("live")
    await flush()
    replies.get("set_live_output")!(undefined)
    await flush()
    answer()
    await flush()
    expect(asked.map((a) => a.cmd)).toEqual(["set_live_output", "show_live_output"])
    replies.get("show_live_output")!({ chosen: true, display: laptop, index: 0, on: laptop })
    await Promise.all([first, second])
    expect(asked.map((a) => a.cmd)).toEqual(["set_live_output", "show_live_output"])
    expect(useOutputStore.getState().outputOpen).toBe(true)

    // Once it ends, a press after the screen was hidden shows it again.
    useOutputStore.setState({ outputOpen: false })
    const third = outputs.toggle("live")
    await flush()
    expect(asked.map((a) => a.cmd)).toEqual([
      "set_live_output",
      "show_live_output",
      "set_live_output",
    ])
    refusals.get("set_live_output")!("The backend didn't take the frame.")
    await third
  })

  it("does not mark a screen open when it was hidden while Show was running", async () => {
    const stop = startOutputEvents()
    replies.get("stage_display_is_open")!(false)
    await flush()

    const showing = outputs.show("stage")
    await flush()
    // The window manager hides the stage window after it appears, before
    // the Show reply lands.
    handlers.get("screen-hidden")!({ payload: "stage" })
    replies.get("show_stage_display")!(true)
    await showing
    // The hide event already closed it. The show reply then asks nothing.
    await flush()
    stop()

    expect(useOutputStore.getState().stageOpen).toBe(false)
  })

  it("asks the backend where a screen is when an older show's reply lands after a newer one", async () => {
    const stop = startOutputEvents()
    replies.get("stage_display_is_open")!(false)
    await flush()

    const toProjector = outputs.show("stage", projector)
    const older = replies.get("show_stage_display")!
    const toLaptop = outputs.show("stage", laptop)
    replies.get("show_stage_display")!({ display: laptop, chosen: true })
    await toLaptop
    older({ display: projector, chosen: true })
    await toProjector
    expect(useOutputStore.getState().shownOn.stage).toEqual(laptop)
    // The backend handled the laptop show last.
    replies.get("stage_display_is_open")!(true)
    await flush()
    replies.get("stage_display_shown_on")!({
      display: laptop,
      chosen: true,
      checked: false,
      on: null,
    })
    await flush()
    stop()

    expect(useOutputStore.getState().stageOpen).toBe(true)
    expect(useOutputStore.getState().shownOn.stage).toEqual(laptop)
  })

  it("marks a screen open when nothing hid it while Show ran", async () => {
    const stop = startOutputEvents()
    replies.get("stage_display_is_open")!(false)
    await flush()

    const showing = outputs.show("stage")
    await flush()
    replies.get("show_stage_display")!(true)
    await showing
    stop()

    expect(useOutputStore.getState().stageOpen).toBe(true)
  })
})

describe("a screen window that can't keep up", () => {
  const trouble = (screen: "live" | "stage", what: ScreenTrouble["what"]) =>
    handlers.get("screen-trouble")!({ payload: { screen, what } })
  const said = () => island.get().errors.map((e) => e.title)
  let stop: () => void

  beforeEach(() => {
    island.reset()
    useNdiFeeds.setState({ audience: NDI_FEED_OFF, stage: NDI_FEED_OFF })
    stop = startOutputEvents()
    return () => {
      stop()
      island.reset()
    }
  })

  it("tells the operator which screen may be behind, and what to do", () => {
    trouble("live", "content")
    expect(said()).toEqual(["The room screen may be behind"])
    expect(island.get().errors[0].detail).toBe(
      "Check what the room sees. If it's wrong, press Show again, or close Hark and open it again.",
    )
    island.reset()
    trouble("stage", "content")
    expect(said()).toEqual(["The stage screen may be behind"])
    expect(island.get().errors[0].detail).toBe(
      "Check what it shows. If it's wrong, press Show again, or close Hark and open it again.",
    )
  })

  it("says it once however often it comes in", () => {
    trouble("live", "content")
    trouble("live", "content")
    expect(said()).toHaveLength(1)
  })

  it("says a picture or video won't show, apart from a screen that is behind", () => {
    trouble("live", "content")
    trouble("live", "media")
    expect(said()).toContain("A picture or video won't show on the room screen")
    expect(said()).toHaveLength(2)
    expect(island.get().errors.map((e) => e.detail)).toContain(
      "Its file may have moved, or it can't be played. Show something else, or add the file again.",
    )
  })

  it("says a screen stayed up after Esc, until it hides", () => {
    trouble("live", "hide")
    trouble("live", "hide")
    expect(said()).toEqual(["The room screen didn't hide"])
    expect(island.get().errors[0].detail).toBe("Press Esc there again, or hide it under Screens.")
    handlers.get("screen-hidden")!({ payload: "live" })
    expect(said()).toEqual([])
  })

  it("stops saying a file won't show once something else is on, not when it is paused", () => {
    const frame = (backgroundKey: string, at = 0) =>
      handlers.get("live-output-changed")!({ payload: { backgroundKey, at } })
    frame("media:clip")
    trouble("live", "media")
    trouble("stage", "media")
    trouble("live", "theme")
    frame("media:clip", 5)
    expect(said()).toHaveLength(3)

    frame("theme:grace")
    expect(said()).toEqual(["The theme's picture won't show on the room screen"])
  })

  it("stops saying a theme's picture won't show once a verse airs without it", () => {
    const [base] = BUILTIN_THEMES
    const look = (url: string) => ({
      ...base,
      background: { ...base.background, type: "image", image: { url } },
    })
    const air = (url: string, shown: object) =>
      handlers.get("live-output-changed")!({ payload: { theme: look(url), ...shown } })
    const john = { verse: { reference: "John 3:16" }, foregroundKey: "a" }
    air("gone.jpg", john)
    trouble("live", "theme")

    // The next verse has the same picture, and a slide or clip draws no theme.
    air("gone.jpg", { verse: { reference: "John 3:17" }, foregroundKey: "b" })
    air("sea.jpg", { slide: {} })
    air("sea.jpg", { media: { name: "Baptism" } })
    air("sea.jpg", {})
    expect(said()).toEqual(["The theme's picture won't show on the room screen"])

    air("sea.jpg", john)
    expect(said()).toEqual([])
  })

  it.each(["live", "stage"] as const)(
    "stops saying the %s screen couldn't change once it does",
    async (screen) => {
      const hide = screen === "live" ? "hide_live_output" : "hide_stage_display"
      useOutputStore.setState({ outputOpen: true, stageOpen: true })
      const failing = outputs.toggle(screen)
      refusals.get(hide)!("the window is gone")
      await failing
      expect(said()).toEqual([
        screen === "live" ? "Couldn't change the output" : "Couldn't change the stage display",
      ])

      const again = outputs.toggle(screen)
      replies.get(hide)!(null)
      await again
      expect(said()).toEqual([])
    },
  )

  it("speaks up about NDI only for a feed that is in use", () => {
    trouble("live", "ndi")
    expect(said()).toEqual([])
    useNdiFeeds.setState({ audience: { ...NDI_FEED_OFF, on: true } })
    trouble("stage", "ndi")
    expect(said()).toEqual([])
    trouble("live", "ndi")
    expect(said()).toEqual(["NDI may not be getting the picture"])
    expect(island.get().errors[0].detail).toBe(
      "If the stream looks wrong, press Show again, or turn NDI off and on under Screens.",
    )
  })
})
