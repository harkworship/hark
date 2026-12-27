import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const calls: [string, { deviceId?: string | null; run?: number } | undefined][] = []
const handlers = new Map<string, (e: { payload: unknown }) => void>()
let refuse = false

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: { deviceId?: string | null; run?: number }) => {
    calls.push([cmd, args])
    return cmd === "start_sound_levels" && refuse
      ? Promise.reject(new Error("no input"))
      : Promise.resolve(null)
  },
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
  emit: () => Promise.resolve(),
}))
vi.mock("./notify", () => ({
  notify: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warn: vi.fn(), clear: vi.fn() },
}))

import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { soundMedia } from "@/lib/sound-background"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSoundBackground } from "@/stores/sound-background-store"
import { notify } from "./notify"
import { startSoundBackground, toggleSoundBackground } from "./sound-background"

const levels = () => calls.filter(([c]) => c.endsWith("sound_levels"))
const open = () => levels().at(-1)?.[0] === "start_sound_levels"
const run = () => levels().at(-1)![1]!.run!
const send = (event: string, payload: unknown) => handlers.get(event)!({ payload })
const settle = () => new Promise<void>((r) => setTimeout(r, 0))
const sing = () =>
  useBroadcastStore
    .getState()
    .setProgram({ reference: "Hymn", segments: [{ text: "Amazing grace" }] }, null, null, "song")
const clear = () => useBroadcastStore.getState().clearProgram()

describe("following the music", () => {
  let stop: () => void
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    refuse = false
    useSettingsStore.setState(useSettingsStore.getInitialState())
    useSettingsStore.setState({ soundBackground: true, audioDeviceId: "mic" })
    useSoundBackground.setState(useSoundBackground.getInitialState())
    useSettingsDialogStore.setState({ isOpen: false })
    useOutputStore.setState({ outputOpen: true })
    useBroadcastStore.setState({ themes: BUILTIN_THEMES, songThemeId: BUILTIN_THEMES[0]!.id })
    clear()
    calls.length = 0
    vi.mocked(notify.warn).mockClear()
    stop = startSoundBackground()
  })
  afterEach(() => {
    stop()
    vi.restoreAllMocks()
  })

  it("opens the input only while a song is on screen", () => {
    expect(levels()).toEqual([])
    sing()
    expect(levels()).toEqual([["start_sound_levels", { deviceId: "mic", run: run() }]])
    sing()
    expect(levels()).toHaveLength(1)
    clear()
    expect(open()).toBe(false)
  })

  it("never opens an input while the setting is off", () => {
    useSettingsStore.setState({ soundBackground: false })
    sing()
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "sound" })
    expect(open()).toBe(false)
  })

  it("closes the input when paused, when the room screen is off, and when it is turned off", () => {
    sing()
    toggleSoundBackground()
    expect(open()).toBe(false)
    toggleSoundBackground()
    expect(open()).toBe(true)
    useOutputStore.setState({ outputOpen: false })
    expect(open()).toBe(false)
    useOutputStore.setState({ outputOpen: true })
    expect(open()).toBe(true)
    useSettingsStore.setState({ soundBackground: false })
    expect(open()).toBe(false)
  })

  it("closes the input for a paused schedule item, whose light stays up", () => {
    useBroadcastStore
      .getState()
      .setProgram({ reference: "Sound background", segments: [] }, soundMedia(), null, null)
    expect(open()).toBe(true)
    toggleSoundBackground()
    expect(open()).toBe(false)
    expect(useBroadcastStore.getState().programSound).not.toBeNull()
    toggleSoundBackground()
    expect(open()).toBe(true)
  })

  it("follows the chosen input, and changes over at once", () => {
    sing()
    useSettingsStore.setState({ soundDeviceId: "mixer" })
    expect(levels().at(-1)![1]!.deviceId).toBe("mixer")
  })

  it("tells the operator once when the music can't be heard, and again after it came back", () => {
    sing()
    send("sound_input_lost", run())
    expect(notify.warn).toHaveBeenCalledOnce()
    clear()
    sing()
    send("sound_input_lost", run())
    expect(notify.warn).toHaveBeenCalledOnce()
    send("sound_input_back", run())
    send("sound_input_lost", run())
    expect(notify.warn).toHaveBeenCalledTimes(2)
  })

  it("says so when the input can't be opened, and ignores news of an old one", async () => {
    refuse = true
    sing()
    await settle()
    expect(notify.warn).toHaveBeenCalledOnce()
    const old = run()
    refuse = false
    useSettingsStore.setState({ soundDeviceId: "mixer" })
    send("sound_input_lost", old)
    expect(useSoundBackground.getState().lost).toBe(false)
  })

  it("goes still and says so when the room screen can't keep up", () => {
    sing()
    send("sound_background_stuck", "busy")
    send("sound_background_stuck", "busy")
    expect(notify.warn).toHaveBeenCalledOnce()
    expect(useBroadcastStore.getState().programSound).toBeNull()
    expect(open()).toBe(false)
    vi.mocked(notify.warn).mock.calls[0]![1]!.action!.run()
    expect(open()).toBe(true)
  })

  it("points to Settings when its key is pressed while it is off", () => {
    useSettingsStore.setState({ soundBackground: false })
    toggleSoundBackground()
    expect(notify.info).toHaveBeenCalled()
    expect(useSoundBackground.getState().paused).toBe(false)
  })
})
