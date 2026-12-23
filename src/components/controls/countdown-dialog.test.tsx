// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

vi.mock("@/lib/theme-designer-files", () => ({ pickThemeBackgroundVideo: vi.fn() }))

import { pickThemeBackgroundVideo } from "@/lib/theme-designer-files"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { CountdownDialog } from "./countdown-dialog"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: Root
const startCountdown = vi.fn()

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)
const press = (name: string) => act(async () => button(name)!.click())

/** Press Choose video, and hand back what ends the copy. */
async function choose(): Promise<(path: string | null) => Promise<void>> {
  let arrive!: (path: string | null) => void
  vi.mocked(pickThemeBackgroundVideo).mockReturnValueOnce(new Promise((r) => (arrive = r)))
  await press("Choose video")
  return (path) => act(async () => arrive(path))
}

beforeEach(async () => {
  startCountdown.mockClear()
  useBroadcastStore.setState({ startCountdown })
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root.render(<CountdownDialog open onOpenChange={() => {}} />))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
})

/** Type into Minutes, one value after another. */
const minutes = () => document.querySelector<HTMLInputElement>('input[type="number"]')!
const typeMinutes = (value: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    set.call(minutes(), value)
    minutes().dispatchEvent(new Event("input", { bubbles: true }))
  })

it("waits for a length before it can go live, and leaves an empty field empty", async () => {
  for (const value of ["", "0", "0.001", "-3"]) {
    await typeMinutes(value)
    expect(minutes().value).toBe(value)
    expect(button("Go live")!.disabled).toBe(true)
  }
  await typeMinutes("0.5")
  expect(button("Go live")!.disabled).toBe(false)
})

it("runs for a day at most, since a longer timer would end at once", async () => {
  await typeMinutes("99999")
  expect(minutes().value).toBe("1440")
  const before = Date.now()
  await press("Go live")
  const { endsAtEpochMs } = startCountdown.mock.calls[0][0]
  expect(endsAtEpochMs - before).toBeGreaterThanOrEqual(86_400_000)
  expect(endsAtEpochMs - Date.now()).toBeLessThanOrEqual(86_400_000)
})

it("waits for the video, so the countdown never goes live without it", async () => {
  const arrive = await choose()
  expect(button("Go live")!.disabled).toBe(true)
  await arrive("/library/loop.mp4")
  await press("Go live")
  expect(startCountdown).toHaveBeenCalledWith(
    expect.objectContaining({ backgroundVideoPath: "/library/loop.mp4" }),
  )
})

it("can go live without a video that takes too long, which then stays off the next one", async () => {
  const arrive = await choose()
  await press("Skip video")
  await press("Go live")
  expect(startCountdown.mock.calls[0][0].backgroundVideoPath).toBeUndefined()
  await arrive("/library/loop.mp4")
  await press("Go live")
  expect(startCountdown.mock.calls[1][0].backgroundVideoPath).toBeUndefined()
})

it("lets you go live again after a pick that was cancelled", async () => {
  const arrive = await choose()
  await arrive(null)
  expect(button("Go live")!.disabled).toBe(false)
})
