// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeAll, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { readNdiFeeds } from "@/lib/ndi-lifecycle"
import { VideoSection } from "./video-section"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)
const status = () => document.querySelector('[role="status"]')?.textContent

// Module state in the NDI lifecycle starts fresh in this file, as it does
// after a webview reload.
it("keeps the picture settings locked while Hark can't tell if the feed is off, and reads it again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  invoke.mockImplementation((cmd: string) =>
    cmd === "get_ndi_status" ? Promise.reject("NDI runtime busy") : Promise.resolve(),
  )
  const root = createRoot(document.body.appendChild(document.createElement("div")))
  act(() => root.render(<VideoSection />))
  const size = () => document.getElementById("feed-size") as HTMLButtonElement

  // The boot read fails, so the feed may still be on, not off.
  await act(() => readNdiFeeds())
  expect(status()).toBe("Video feed may still be on")
  expect(size().disabled).toBe(true)

  // Read again still gets no answer. It stays unknown and the button keeps focus.
  const again = button("Read again")!
  again.focus()
  await act(async () => {
    again.click()
    await new Promise((r) => setTimeout(r, 0))
  })
  expect(status()).toBe("Video feed may still be on")
  expect(document.activeElement).toBe(again)

  // A stop that fails with no read-back keeps it unknown too.
  invoke.mockImplementation((cmd: string) =>
    cmd === "get_ndi_status" || cmd === "stop_ndi"
      ? Promise.reject("NDI runtime busy")
      : Promise.resolve(),
  )
  await act(async () => {
    button("Stop feed")!.click()
    await new Promise((r) => setTimeout(r, 0))
  })
  expect(invoke).toHaveBeenCalledWith("stop_ndi", { outputId: "hark-audience" })
  expect(status()).toBe("Video feed may still be on")
  expect(size().disabled).toBe(true)

  // Read again finds it off. The settings unlock and focus moves on to Open Screens.
  invoke.mockImplementation(() => Promise.resolve(null))
  button("Read again")!.focus()
  await act(async () => {
    button("Read again")!.click()
    await new Promise((r) => setTimeout(r, 0))
  })
  expect(status()).toBe("Video feed is off")
  expect(size().disabled).toBe(false)
  expect(document.activeElement).toBe(button("Open Screens"))
  act(() => root.unmount())
})
