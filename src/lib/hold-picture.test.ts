// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { clipsLoaded, setMediaState } from "@/test/media-element"
import type { MediaItem } from "@/types"
import { loopFromStart } from "./media-trim"

const clip = { id: "v1", kind: "video", src: "", name: "Loop", loop: true, inPoint: 2 } as MediaItem

let box: HTMLElement
let v: HTMLVideoElement
const drawn = vi.fn()
const still = () => box.querySelector("canvas")

beforeEach(() => {
  vi.stubGlobal("__HARK_MEDIA__", "http://127.0.0.1:41234/tok")
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue()
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: drawn,
  } as never)
  clipsLoaded()
  drawn.mockClear()
  box = document.body.appendChild(document.createElement("div"))
  v = box.appendChild(document.createElement("video"))
  v.className = "h-full"
  v.style.objectFit = "cover"
  setMediaState(v, { ended: true, videoWidth: 1280, videoHeight: 720, duration: 10, seeking: true })
})

afterEach(() => {
  box.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** The jump has landed. */
const lands = () => {
  setMediaState(v, { seeking: false })
  v.dispatchEvent(new Event("seeked"))
}

it("keeps the last picture up until a trimmed loop is back at its start", () => {
  loopFromStart(v, clip)
  expect(drawn).toHaveBeenCalledWith(v, 0, 0)
  expect(still()).toMatchObject({ width: 1280, height: 720, className: "h-full" })
  // It lies over the clip, fitted the same way.
  expect(v.nextSibling).toBe(still())
  expect(still()!.style).toMatchObject({ position: "absolute", objectFit: "cover" })
  // An event from before the jump landed changes nothing.
  v.dispatchEvent(new Event("timeupdate"))
  expect(still()).not.toBeNull()
  lands()
  expect(still()).toBeNull()
})

it("goes with the clip when another one takes its place", async () => {
  loopFromStart(v, clip)
  v.replaceWith(document.createElement("video"))
  await Promise.resolve()
  expect(still()).toBeNull()

  box.replaceChildren(v)
  loopFromStart(v, clip)
  expect(still()).not.toBeNull()
  v.dispatchEvent(new Event("emptied"))
  expect(still()).toBeNull()
})

it("is not needed for a clip that starts at its first picture, or that had not ended", () => {
  loopFromStart(v, { ...clip, inPoint: undefined })
  expect(still()).toBeNull()
  setMediaState(v, { ended: false })
  loopFromStart(v, clip)
  expect(still()).toBeNull()
})

it("is not needed on Windows and macOS", () => {
  vi.stubGlobal("__HARK_MEDIA__", undefined)
  loopFromStart(v, clip)
  expect(still()).toBeNull()
})
