// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"

// The real engine runs. Only the calls into the app's Rust side are stood in for.
const { pending } = vi.hoisted(() => ({
  pending: {
    finish: (() => {}) as (r: { title: string; points: string[]; minutes_left: null }) => void,
  },
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) =>
    cmd === "cloud_summarize"
      ? new Promise((resolve) => (pending.finish = resolve))
      : Promise.resolve(),
  ),
}))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn() }))

import { island } from "@/engine/island"
import { startSermonLoop } from "@/engine/sermon"
import { useCloudStore } from "@/stores/cloud-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { SummaryPiece } from "./summary-piece"

let root: Root
let host: HTMLElement
let stopLoop: () => void

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  island.reset()
  useCloudStore.setState({ phase: "signedIn", email: "a@b.c", minutesLeft: null })
  useSermonSummaryStore.getState().reset()
  useTranscriptStore.setState({ isTranscribing: false, segments: [] })
  stopLoop = startSermonLoop()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<SummaryPiece />))
})

afterEach(async () => {
  act(() => root.unmount())
  host.remove()
  act(() => useTranscriptStore.setState({ isTranscribing: false }))
  // A stop can send a last rewrite. Let it land, so the next test can send one.
  await act(async () => pending.finish({ title: "", points: [], minutes_left: null }))
  pending.finish = () => {}
  stopLoop()
})

const hear = (text: string) =>
  act(() => useTranscriptStore.getState().addSegment({ text } as never))
const sermonOn = (on: boolean) => act(() => useSermonSummaryStore.setState({ enabled: on }))
const rewriteNow = () =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Rewrite now")!

it("counts the stop's words, not the announcements, while the last rewrite after Sermon off is out", async () => {
  sermonOn(true)
  act(() => useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" }))
  hear("grace comes first")
  act(() => useSermonSummaryStore.getState().applyResult("Grace.", ["Grace."], 3, 1))
  hear("and the close")
  // Sermon off sends the last rewrite. The mic stays on for the announcements.
  sermonOn(false)
  hear("coffee is in the hall")
  expect(host.textContent).toContain("Updating · 6 words heard")

  await act(async () => pending.finish({ title: "", points: ["Grace."], minutes_left: null }))
})

it("keeps Rewrite now off when Sermon off stopped a sermon with no words and an announcement follows", () => {
  sermonOn(true)
  act(() => useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" }))
  sermonOn(false)
  hear("coffee is in the hall")
  expect(rewriteNow().disabled).toBe(true)
})

it("counts the stop's words when late words land after a mic stop, and takes them in once the sermon carries on", () => {
  sermonOn(true)
  act(() => useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" }))
  hear("grace comes first")
  act(() => useSermonSummaryStore.getState().applyResult("Grace.", ["Grace."], 3, 1))
  // The operator stops the mic. The provider's last words land after it.
  act(() => useTranscriptStore.setState({ isTranscribing: false }))
  hear("and stays")
  expect(host.textContent).toContain("3 words heard")
  // Listening again within ten minutes carries the same sermon on, late words too.
  act(() => useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" }))
  expect(host.textContent).toContain("5 words heard")
})
