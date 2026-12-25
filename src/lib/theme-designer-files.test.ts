// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, open, readFile } = vi.hoisted(() => ({
  invoke: vi.fn<() => Promise<unknown>>(),
  open: vi.fn<() => Promise<string | null>>(),
  readFile: vi.fn<() => Promise<Uint8Array>>(),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open }))
vi.mock("@tauri-apps/plugin-fs", () => ({ readFile }))

import { island } from "@/engine/island"
import { pickThemeBackgroundImage, pickThemeBackgroundVideo } from "./theme-designer-files"

/** Whether the file picked holds a picture that can be read. jsdom loads none. */
let damaged = false
const RealImage = globalThis.Image
afterEach(() => {
  globalThis.Image = RealImage
})

beforeEach(() => {
  damaged = false
  globalThis.Image = class {
    naturalWidth = 1600
    naturalHeight = 900
    onload = () => {}
    onerror = () => {}
    set src(_: string) {
      queueMicrotask(() => (damaged ? this.onerror() : this.onload()))
    }
  } as unknown as typeof Image
  island.reset()
  open.mockReset().mockResolvedValue("/usb/church.png")
  readFile.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]))
  invoke.mockReset().mockResolvedValue([{ kind: "video", path: "/library/loop.mp4", name: "loop" }])
})
const error = () => island.get().errors.at(-1) ?? null

describe("picking a background from disk", () => {
  it("gives back the picture or the video", async () => {
    expect(await pickThemeBackgroundImage()).toBe("data:image/png;base64,AQID")
    expect(await pickThemeBackgroundVideo()).toBe("/library/loop.mp4")
    expect(error()).toBeNull()
  })

  it("says nothing when the operator cancels", async () => {
    open.mockResolvedValue(null)
    expect(await pickThemeBackgroundImage()).toBeNull()
    expect(await pickThemeBackgroundVideo()).toBeNull()
    expect(error()).toBeNull()
  })

  it("says a picture couldn't be read", async () => {
    readFile.mockRejectedValue("permission denied")
    expect(await pickThemeBackgroundImage()).toBeNull()
    expect(error()).toMatchObject({
      tone: "error",
      title: "Couldn't use that picture",
      detail: "permission denied",
    })
  })

  it("gives back no damaged picture, and says so", async () => {
    damaged = true
    expect(await pickThemeBackgroundImage()).toBeNull()
    expect(error()).toMatchObject({
      tone: "error",
      title: "Couldn't use that picture",
      detail: "The file may be damaged. Open it on this computer to check it, or pick another.",
    })
  })

  it("takes the last pick's notice away once another file is picked", async () => {
    damaged = true
    await pickThemeBackgroundImage()
    expect(error()).not.toBeNull()
    damaged = false
    expect(await pickThemeBackgroundImage()).not.toBeNull()
    expect(error()).toBeNull()
  })

  it("says a video couldn't be copied", async () => {
    invoke.mockRejectedValue("No space left on device")
    expect(await pickThemeBackgroundVideo()).toBeNull()
    expect(error()).toMatchObject({ tone: "error", title: "Couldn't use that video" })
  })
})
