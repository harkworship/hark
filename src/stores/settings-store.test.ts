import { beforeEach, describe, expect, it, vi } from "vitest"

const mockGet = vi.fn()
const mockSet = vi.fn()
const mockSave = vi.fn()
const mockLoad = vi.fn()
const mockInvoke = vi.fn()

vi.mock("@tauri-apps/plugin-store", () => ({
  load: (...args: unknown[]) => mockLoad(...args),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

async function flushSave(): Promise<void> {
  // Advance past the debounce window, then let the chained
  // pendingSave promise resolve.
  await vi.advanceTimersByTimeAsync(300)
  await Promise.resolve()
  await Promise.resolve()
}

describe("settings store", () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    mockGet.mockReset()
    mockSet.mockReset()
    mockSave.mockReset()
    mockLoad.mockReset()
    mockInvoke.mockReset()
    mockLoad.mockResolvedValue({
      get: mockGet,
      set: mockSet,
      save: mockSave,
    })
    mockInvoke.mockResolvedValue(undefined)
    vi.resetModules()
  })

  it("hydrate merges persisted values over defaults", async () => {
    mockGet.mockImplementation(async (key: string) => {
      if (key === "gain") return 1.6
      if (key === "sttProvider") return "whisper"
      if (key === "deepgramApiKey") return "dg-key"
      return null
    })

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    const state = useSettingsStore.getState()
    expect(state.gain).toBe(1.6)
    expect(state.sttProvider).toBe("whisper")
    expect(state.deepgramApiKey).toBe("dg-key")
    // Defaults remain for keys with null
    expect(state.addHeardToSchedule).toBe(true)
    expect(state.confidenceThreshold).toBe(0.8)
  })

  it("loads settings saved before the summary theme existed, and keeps a saved pick", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "gain" ? 2 : null))
    const first = await import("./settings-store")
    await first.hydrateSettings()
    expect(first.useSettingsStore.getState().summaryThemeId).toBe("")

    vi.resetModules()
    mockGet.mockImplementation(async (key: string) => (key === "summaryThemeId" ? "mine" : null))
    const next = await import("./settings-store")
    await next.hydrateSettings()
    expect(next.useSettingsStore.getState().summaryThemeId).toBe("mine")

    vi.resetModules()
    mockGet.mockImplementation(async (key: string) => (key === "summaryThemeId" ? 7 : null))
    const bad = await import("./settings-store")
    await bad.hydrateSettings()
    expect(bad.useSettingsStore.getState().summaryThemeId).toBe("")
  })

  it("falls back to the default for every saved value of the wrong kind", async () => {
    const saved: Record<string, unknown> = {
      deepgramApiKey: 12,
      audioDeviceId: { id: "usb-mic" },
      gain: "loud",
      addHeardToSchedule: "no",
      autoTake: "false",
      sttProvider: "siri",
      saveTranscripts: 1,
      preacherCanShowHeard: "true",
      preacherCanBlank: 1,
      defaultTransition: { type: "explode", durationMs: "long" },
      numberHymnal: "",
      aiAcceleration: "npu",
      tourOffered: "yes",
      keyLayout: "new",
    }
    mockGet.mockImplementation(async (key: string) => saved[key] ?? null)
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    const defaults = useSettingsStore.getState()
    await hydrateSettings()

    // Something was saved, so this isn't a first launch.
    expect(useSettingsStore.getState()).toEqual({ ...defaults, setupDone: true })
  })

  it("keeps every good saved value as it was", async () => {
    const saved: Record<string, unknown> = {
      deepgramApiKey: "dg-key",
      audioDeviceId: "usb-mic",
      gain: 0,
      addHeardToSchedule: false,
      autoTake: true,
      confidenceThreshold: 0.93,
      sttProvider: "deepgram",
      saveTranscripts: true,
      preacherCanShowHeard: true,
      preacherCanBlank: true,
      defaultTransition: { type: "wipe", durationMs: 900, easing: "linear", direction: "left" },
      numberHymnal: "user-1",
      hymnalsOff: ["popular"],
      aiAcceleration: "cpu",
      sermonTargetMinutes: 50,
      setupDone: false,
      tourOffered: true,
      hotkeys: { blank: "KeyH" },
      keyLayout: 2,
      keepWordsLarge: false,
      wordSize: 140,
      summariesEnabled: false,
      autoSaveSummaries: true,
      summaryFolder: "/home/a/Sermons",
      summaryThemeId: "mine",
    }
    mockGet.mockImplementation(async (key: string) => saved[key] ?? null)
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState()).toMatchObject(saved)
  })

  it("loads a transition saved by an older version, and keeps Mic boost on its slider", async () => {
    mockGet.mockImplementation(async (key: string) =>
      key === "defaultTransition" ? { type: "scale", duration: 700 } : key === "gain" ? 9 : null,
    )
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    const { defaultTransition, gain } = useSettingsStore.getState()
    expect(defaultTransition).toMatchObject({ type: "zoom", durationMs: 700 })
    expect(gain).toBe(2)
  })

  it("falls back to the default for a saved key that is broken, and boots", async () => {
    mockGet.mockImplementation(async (key: string) =>
      key === "hotkeys"
        ? { blank: "KeyH", nextSlide: "Tab", openBible: 5, nope: "KeyQ", help: "Mod+KeyK" }
        : null,
    )

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    expect(useSettingsStore.getState().hotkeys).toEqual({ blank: "KeyH" })
  })

  it("keeps words large by default, saves Keep words large and loads it back", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "keepWordsLarge" ? "yes" : null))
    const first = await import("./settings-store")
    await first.hydrateSettings()
    // A saved value that is not on or off falls back to on.
    expect(first.useSettingsStore.getState().keepWordsLarge).toBe(true)

    first.useSettingsStore.getState().setKeepWordsLarge(false)
    await flushSave()
    expect(mockSet).toHaveBeenCalledWith("keepWordsLarge", false)

    vi.resetModules()
    mockGet.mockImplementation(async (key: string) => (key === "keepWordsLarge" ? false : null))
    const next = await import("./settings-store")
    await next.hydrateSettings()
    expect(next.useSettingsStore.getState().keepWordsLarge).toBe(false)
  })

  it("shows words at their theme's size by default, saves Word size and loads it back", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "wordSize" ? "big" : null))
    const first = await import("./settings-store")
    await first.hydrateSettings()
    // A saved value that is not a number falls back to the theme's size.
    expect(first.useSettingsStore.getState().wordSize).toBe(100)

    first.useSettingsStore.getState().setWordSize(150)
    await flushSave()
    expect(mockSet).toHaveBeenCalledWith("wordSize", 150)

    vi.resetModules()
    mockGet.mockImplementation(async (key: string) => (key === "wordSize" ? 150 : null))
    const next = await import("./settings-store")
    await next.hydrateSettings()
    expect(next.useSettingsStore.getState().wordSize).toBe(150)
  })

  it("keeps Word size between the theme's size and twice it, in tens", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "wordSize" ? 900 : null))
    const { clampWordSize, hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState().wordSize).toBe(200)

    useSettingsStore.getState().setWordSize(40)
    expect(useSettingsStore.getState().wordSize).toBe(100)
    useSettingsStore.getState().setWordSize(134)
    expect(useSettingsStore.getState().wordSize).toBe(130)
    expect(clampWordSize(Number.NaN)).toBe(100)
    expect(clampWordSize(Infinity)).toBe(100)
  })

  it("boots with a saved hotkeys value that is not a map", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "hotkeys" ? "KeyH" : null))

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    expect(useSettingsStore.getState().hotkeys).toEqual({})
  })

  it("tells an operator from the older key layout once, and saves that it did", async () => {
    mockGet.mockImplementation(async (key: string) =>
      key === "setupDone" ? true : key === "hotkeys" ? { livePrev: "ArrowLeft" } : null,
    )

    const { hydrateSettings, takeKeyNotice, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    expect(takeKeyNotice()).toEqual({
      moved: true,
      clashed: [
        {
          action: "livePrev",
          oldKey: { mod: false, shift: false, alt: false, key: "ArrowLeft" },
          nowRuns: "prevSlide",
        },
      ],
      taken: [],
    })
    expect(takeKeyNotice()).toBeNull()
    expect(useSettingsStore.getState().hotkeys).toEqual({})
    await flushSave()
    expect(mockSet).toHaveBeenCalledWith("keyLayout", 3)
    expect(mockSave).toHaveBeenCalledTimes(1)
  })

  it("says nothing about keys on a fresh install or one already on this layout", async () => {
    mockGet.mockResolvedValue(null)
    let mod = await import("./settings-store")
    await mod.hydrateSettings()
    expect(mod.takeKeyNotice()).toBeNull()

    vi.resetModules()
    mockGet.mockImplementation(async (key: string) =>
      key === "setupDone" ? true : key === "keyLayout" ? 2 : null,
    )
    mod = await import("./settings-store")
    await mod.hydrateSettings()
    expect(mod.takeKeyNotice()).toBeNull()
    await flushSave()
    expect(mockSave).not.toHaveBeenCalled()
  })

  it("says once that Clear has no key, when the operator already used C, and keeps theirs", async () => {
    const disk = new Map<string, unknown>([
      ["setupDone", true],
      ["keyLayout", 2],
      ["hotkeys", { findSong: "KeyC" }],
    ])
    mockGet.mockImplementation(async (key: string) => disk.get(key))
    mockSet.mockImplementation(async (key: string, value: unknown) => {
      disk.set(key, value)
    })
    let settings = await import("./settings-store")
    await settings.hydrateSettings()
    expect(settings.takeKeyNotice()).toEqual({
      moved: false,
      clashed: [],
      taken: [{ action: "clear", by: "findSong" }],
    })
    expect(settings.useSettingsStore.getState().hotkeys).toEqual({ findSong: "KeyC" })
    await settings.flushSettings()

    vi.resetModules()
    settings = await import("./settings-store")
    await settings.hydrateSettings()
    expect(settings.takeKeyNotice()).toBeNull()
    expect(settings.useSettingsStore.getState().hotkeys).toEqual({ findSong: "KeyC" })
  })

  it("takes the settings of the retired summary service out of the file on the next save", async () => {
    const oldKey = "openrouterApiKey"
    const disk = new Map<string, unknown>([
      [oldKey, "sk-old"],
      ["summaryModel", "some/model"],
      ["gain", 2],
    ])
    const mockDelete = vi.fn(async (key: string) => void disk.delete(key))
    mockLoad.mockResolvedValue({ get: mockGet, set: mockSet, save: mockSave, delete: mockDelete })
    mockGet.mockImplementation(async (key: string) => disk.get(key))
    mockSet.mockImplementation(async (key: string, value: unknown) => {
      disk.set(key, value)
    })
    const settings = await import("./settings-store")
    await settings.hydrateSettings()
    expect(settings.useSettingsStore.getState()).not.toHaveProperty(oldKey)
    await settings.flushSettings()

    expect(disk.has(oldKey)).toBe(false)
    expect(disk.has("summaryModel")).toBe(false)
    expect(disk.get("gain")).toBe(2)
    expect(mockSave).toHaveBeenCalledTimes(1)

    // Nothing is left to take out, so the next save does not try again.
    settings.useSettingsStore.getState().setGain(3)
    await flushSave()
    expect(mockDelete).toHaveBeenCalledTimes(2)
  })

  it("saves a clash-only cleanup so the warning does not come back next launch", async () => {
    const disk = new Map<string, unknown>([
      ["keyLayout", 2],
      ["hotkeys", { blank: "Alt+Enter", findSong: "KeyH", nextSlide: "Tab" }],
    ])
    mockGet.mockImplementation(async (key: string) => disk.get(key))
    mockSet.mockImplementation(async (key: string, value: unknown) => {
      disk.set(key, value)
    })
    let settings = await import("./settings-store")
    await settings.hydrateSettings()
    expect(settings.takeKeyNotice()).toEqual({
      moved: false,
      clashed: [
        {
          action: "blank",
          oldKey: { mod: false, shift: false, alt: true, key: "Enter" },
          nowRuns: "showTopHeard",
        },
      ],
      taken: [],
    })
    await settings.flushSettings()
    expect(disk.get("hotkeys")).toEqual({ findSong: "KeyH" })
    expect(mockSave).toHaveBeenCalledTimes(1)
    vi.resetModules()
    settings = await import("./settings-store")
    await settings.hydrateSettings()
    expect(settings.takeKeyNotice()).toBeNull()
  })

  it("defaults the summary settings and keeps good saved ones", async () => {
    mockGet.mockImplementation(async () => null)
    let settings = await import("./settings-store")
    await settings.hydrateSettings()
    let s = settings.useSettingsStore.getState()
    expect([s.summariesEnabled, s.autoSaveSummaries, s.summaryFolder]).toEqual([true, false, ""])

    vi.resetModules()
    const saved: Record<string, unknown> = {
      summariesEnabled: false,
      autoSaveSummaries: true,
      summaryFolder: "/home/a/Sermons",
    }
    mockGet.mockImplementation(async (key: string) => saved[key] ?? null)
    settings = await import("./settings-store")
    await settings.hydrateSettings()
    s = settings.useSettingsStore.getState()
    expect([s.summariesEnabled, s.autoSaveSummaries, s.summaryFolder]).toEqual([
      false,
      true,
      "/home/a/Sermons",
    ])
  })

  it("drops summary settings of the wrong shape from an old or edited file", async () => {
    const saved: Record<string, unknown> = {
      summariesEnabled: "yes",
      autoSaveSummaries: 1,
      summaryFolder: { path: "/x" },
    }
    mockGet.mockImplementation(async (key: string) => saved[key] ?? null)
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    const s = useSettingsStore.getState()
    expect([s.summariesEnabled, s.autoSaveSummaries, s.summaryFolder]).toEqual([true, false, ""])
  })

  it("ignores a saved cooldownMs, which is a fixed value now", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "cooldownMs" ? 9000 : null))

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    expect(useSettingsStore.getState()).not.toHaveProperty("cooldownMs")
    expect(mockGet).not.toHaveBeenCalledWith("cooldownMs")
  })

  it("ignores the old autoMode key, so heard verses still join the schedule", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "autoMode" ? false : null))

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    expect(useSettingsStore.getState().addHeardToSchedule).toBe(true)
    expect(mockGet).not.toHaveBeenCalledWith("autoMode")
  })

  it("loads a settings file that still holds the removed OpenAI and Claude keys", async () => {
    mockGet.mockImplementation(async (key: string) => {
      if (key === "openaiApiKey") return "sk-old"
      if (key === "claudeApiKey") return "sk-ant-old"
      if (key === "gain") return 1.5
      return null
    })

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    const state = useSettingsStore.getState() as unknown as Record<string, unknown>
    expect(state.gain).toBe(1.5)
    expect(state).not.toHaveProperty("openaiApiKey")
    expect(state).not.toHaveProperty("claudeApiKey")
  })

  it("hydrate leaves first launch setup to do on a fresh install", async () => {
    mockGet.mockResolvedValue(null)

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(useSettingsStore.getState().tourOffered).toBe(false)
  })

  it("hydrate counts setup as done for a copy of Hark from before setup with a mic or key", async () => {
    for (const [key, value] of [
      ["audioDeviceId", "usb-mic"],
      ["deepgramApiKey", "dg-key"],
    ]) {
      vi.resetModules()
      // Older copies never stored setupDone at all.
      mockGet.mockImplementation(async (k: string) => (k === key ? value : undefined))
      const { hydrateSettings, useSettingsStore } = await import("./settings-store")
      await hydrateSettings()
      expect(useSettingsStore.getState().setupDone).toBe(true)
    }
  })

  it("hydrate counts setup as done for a Whisper copy from before setup on the default mic", async () => {
    mockGet.mockImplementation(async (k: string) => (k === "sttProvider" ? "whisper" : undefined))
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState().setupDone).toBe(true)
  })

  it("hydrate brings back setup that was started and not finished", async () => {
    // Setup saved the mic and the key, then Hark closed before Start listening.
    mockGet.mockImplementation(async (k: string) =>
      k === "audioDeviceId"
        ? "usb-mic"
        : k === "deepgramApiKey"
          ? "dg-key"
          : k === "setupDone"
            ? false
            : undefined,
    )
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState().setupDone).toBe(false)
  })

  it("hydrate with no persisted values falls back to defaults", async () => {
    mockGet.mockResolvedValue(null)

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    const before = useSettingsStore.getState()
    await hydrateSettings()
    const after = useSettingsStore.getState()

    expect(after.gain).toBe(before.gain)
    expect(after.sttProvider).toBe(before.sttProvider)
    expect(after.addHeardToSchedule).toBe(before.addHeardToSchedule)
  })

  it("saves the logo and loads it back, and starts with none", async () => {
    mockGet.mockResolvedValue(null)
    const first = await import("./settings-store")
    await first.hydrateSettings()
    expect(first.useSettingsStore.getState().logo).toBeNull()

    const logo = { kind: "presentation" as const, id: "easter", slideSeconds: 20, sound: true }
    first.useSettingsStore.getState().setLogo(logo)
    await flushSave()
    expect(mockSet).toHaveBeenCalledWith("logo", logo)

    vi.resetModules()
    mockGet.mockImplementation(async (key: string) => (key === "logo" ? logo : null))
    const next = await import("./settings-store")
    await next.hydrateSettings()
    expect(next.useSettingsStore.getState().logo).toEqual(logo)

    // Taking it away is saved too, or it would be back at the next launch.
    next.useSettingsStore.getState().setLogo(null)
    await flushSave()
    expect(mockSet).toHaveBeenCalledWith("logo", null)
  })

  it.each([
    ["not a logo", "church.png", null],
    ["of no item", { kind: "media", id: "" }, null],
    ["of an unknown kind", { kind: "song", id: "a" }, null],
    [
      "with settings missing or wrong",
      { kind: "media", id: "a", slideSeconds: 0.01 },
      { kind: "media", id: "a", slideSeconds: 10, sound: false },
    ],
  ])("mends a saved logo that is %s", async (_what, saved, loaded) => {
    mockGet.mockImplementation(async (key: string) => (key === "logo" ? saved : null))
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState().logo).toEqual(loaded)
  })

  it("a setter call after hydration writes the full snapshot to disk", async () => {
    mockGet.mockResolvedValue(null)

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    useSettingsStore.getState().setGain(1.75)

    // Debounced, so nothing is written yet.
    expect(mockSet).not.toHaveBeenCalled()
    expect(mockSave).not.toHaveBeenCalled()

    await flushSave()

    expect(mockSet).toHaveBeenCalledWith("gain", 1.75)
    expect(mockSave).toHaveBeenCalledTimes(1)
  })

  it("rapid setter calls coalesce into a single save", async () => {
    mockGet.mockResolvedValue(null)

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    const { setGain } = useSettingsStore.getState()
    setGain(1.1)
    setGain(1.2)
    setGain(1.3)

    await flushSave()

    expect(mockSave).toHaveBeenCalledTimes(1)
    expect(mockSet).toHaveBeenCalledWith("gain", 1.3)
  })

  it("concurrent hydrate calls attach only one subscription", async () => {
    mockGet.mockResolvedValue(null)

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    // Start two hydrations at once. The second caller must not attach a
    // duplicate subscription that would double every write.
    await Promise.all([hydrateSettings(), hydrateSettings()])

    useSettingsStore.getState().setGain(1.5)
    await flushSave()

    expect(mockSave).toHaveBeenCalledTimes(1)
  })

  it("makes a second caller wait until the saved settings are in", async () => {
    // The disk answers only when told to, as a slow one would.
    let answer = () => {}
    const ready = new Promise<void>((resolve) => (answer = resolve))
    mockGet.mockImplementation((key: string) => ready.then(() => (key === "gain" ? 1.6 : null)))

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    void hydrateSettings()
    let done = false
    const second = hydrateSettings().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(1000)
    expect(done).toBe(false)

    answer()
    await second
    expect(useSettingsStore.getState().gain).toBe(1.6)
  })

  it("hydrate rejects on a load failure and keeps the defaults", async () => {
    mockLoad.mockRejectedValue(new Error("store not available"))

    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await expect(hydrateSettings()).rejects.toThrow("store not available")

    expect(useSettingsStore.getState().gain).toBe(1.0)
  })

  it("tells the operator once when a save fails after a good load", async () => {
    mockGet.mockResolvedValue(null)
    mockSave.mockRejectedValue(new Error("disk full"))
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    const { island } = await import("@/engine/island")
    island.reset()
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()

    useSettingsStore.getState().setAddHeardToSchedule(false)
    await flushSave()
    useSettingsStore.getState().setAutoTake(false)
    await flushSave()

    // Every failure uses the same id, so the second replaces the first.
    const errors = island.get().errors
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      title: "Couldn't save the settings",
      id: "save-failed:settings.json",
    })
    expect(errors[0].detail).toContain("disk full")
    errorSpy.mockRestore()
  })

  it("keeps the confidence threshold between 0.80 and 1", async () => {
    mockGet.mockResolvedValue(null)
    const { useSettingsStore } = await import("./settings-store")
    const { setConfidenceThreshold } = useSettingsStore.getState()
    const threshold = () => useSettingsStore.getState().confidenceThreshold

    setConfidenceThreshold(0.5)
    expect(threshold()).toBe(0.8)
    setConfidenceThreshold(1.4)
    expect(threshold()).toBe(1)
    setConfidenceThreshold(0.92)
    expect(threshold()).toBe(0.92)
    setConfidenceThreshold(Number.NaN)
    expect(threshold()).toBe(0.92)
  })

  it("keeps the sermon target in whole minutes from 1 to 240", async () => {
    mockGet.mockResolvedValue(null)
    const { clampSermonMinutes, useSettingsStore } = await import("./settings-store")
    const { setSermonTargetMinutes } = useSettingsStore.getState()
    const target = () => useSettingsStore.getState().sermonTargetMinutes

    expect(target()).toBe(35)
    setSermonTargetMinutes(0)
    expect(target()).toBe(1)
    setSermonTargetMinutes(500)
    expect(target()).toBe(240)
    setSermonTargetMinutes(42.6)
    expect(target()).toBe(43)
    setSermonTargetMinutes(Number.NaN)
    expect(target()).toBe(43)
    expect(clampSermonMinutes("40")).toBe(35)
  })

  it("persists the sermon target and clamps a bad saved one", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "sermonTargetMinutes" ? 900 : null))
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState().sermonTargetMinutes).toBe(240)

    useSettingsStore.getState().setSermonTargetMinutes(30)
    await flushSave()
    expect(mockSet).toHaveBeenCalledWith("sermonTargetMinutes", 30)
  })

  it("raises a saved threshold of 0.5 to 0.80 on hydrate", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "confidenceThreshold" ? 0.5 : null))
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.8)
  })

  it("starts with Remote control off even when an older version saved it on", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "remoteControl" ? true : null))
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState().remoteControl).toBe(false)
    expect(mockGet).not.toHaveBeenCalledWith("remoteControl")

    useSettingsStore.getState().setRemoteControl(true)
    useSettingsStore.getState().setGain(1.2)
    await flushSave()
    expect(mockSet).not.toHaveBeenCalledWith("remoteControl", expect.anything())
  })

  it("aiAcceleration defaults to 'auto'", async () => {
    mockGet.mockResolvedValue(null)
    const { useSettingsStore } = await import("./settings-store")
    expect(useSettingsStore.getState().aiAcceleration).toBe("auto")
  })

  it("setAiAcceleration updates state, tells Rust and is saved", async () => {
    mockGet.mockResolvedValue(null)
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    mockInvoke.mockClear()

    useSettingsStore.getState().setAiAcceleration("cpu")

    expect(useSettingsStore.getState().aiAcceleration).toBe("cpu")
    expect(mockInvoke).toHaveBeenCalledWith("set_ai_acceleration", { mode: "cpu" })
    await flushSave()
    expect(mockSet).toHaveBeenCalledWith("aiAcceleration", "cpu")
  })

  it("hydrate syncs aiAcceleration to Rust backend", async () => {
    mockGet.mockImplementation(async (key: string) => {
      if (key === "aiAcceleration") return "cpu"
      return null
    })
    const { hydrateSettings } = await import("./settings-store")
    await hydrateSettings()
    expect(mockInvoke).toHaveBeenCalledWith("set_ai_acceleration", { mode: "cpu" })
  })

  it("numberHymnal defaults to 'sda'", async () => {
    mockGet.mockResolvedValue(null)
    const { useSettingsStore } = await import("./settings-store")
    expect(useSettingsStore.getState().numberHymnal).toBe("sda")
  })

  it("setNumberHymnal updates state, tells Rust and is saved", async () => {
    mockGet.mockResolvedValue(null)
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    mockInvoke.mockClear()

    useSettingsStore.getState().setNumberHymnal("hymnal360")

    expect(useSettingsStore.getState().numberHymnal).toBe("hymnal360")
    expect(mockInvoke).toHaveBeenCalledWith("set_number_hymnal", { slug: "hymnal360" })
    await flushSave()
    expect(mockSet).toHaveBeenCalledWith("numberHymnal", "hymnal360")
  })

  it("hydrate uses persisted numberHymnal value when syncing to backend", async () => {
    mockGet.mockImplementation(async (key: string) => {
      if (key === "numberHymnal") return "hymnal360"
      return null
    })
    const { hydrateSettings } = await import("./settings-store")
    await hydrateSettings()
    expect(mockInvoke).toHaveBeenCalledWith("set_number_hymnal", { slug: "hymnal360" })
  })

  it("every hymnal is on until one is turned off", async () => {
    mockGet.mockResolvedValue(null)
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState().hymnalsOff).toEqual([])
    expect(mockInvoke).toHaveBeenCalledWith("set_hymnals_off", { slugs: [] })
  })

  it("turning hymnals off tells Rust and is saved", async () => {
    mockGet.mockResolvedValue(null)
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    mockInvoke.mockClear()
    await useSettingsStore.getState().setHymnalsOff(["sda"])
    expect(useSettingsStore.getState().hymnalsOff).toEqual(["sda"])
    expect(mockInvoke).toHaveBeenCalledWith("set_hymnals_off", { slugs: ["sda"] })
    await flushSave()
    expect(mockSet).toHaveBeenCalledWith("hymnalsOff", ["sda"])
  })

  it("hydrate sends the saved off hymnals to Rust, keeping only slugs", async () => {
    mockGet.mockImplementation(async (key: string) =>
      key === "hymnalsOff" ? ["popular", 3, null, "user-1"] : null,
    )
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState().hymnalsOff).toEqual(["popular", "user-1"])
    expect(mockInvoke).toHaveBeenCalledWith("set_hymnals_off", { slugs: ["popular", "user-1"] })
  })

  it("a saved off list that isn't a list turns every hymnal on", async () => {
    mockGet.mockImplementation(async (key: string) => (key === "hymnalsOff" ? "sda" : null))
    const { hydrateSettings, useSettingsStore } = await import("./settings-store")
    await hydrateSettings()
    expect(useSettingsStore.getState().hymnalsOff).toEqual([])
  })
})
