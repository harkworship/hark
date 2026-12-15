// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

import { island } from "@/engine/island"
import { useSummaryDeck } from "@/engine/summary-deck"
import { useCloudStore } from "@/stores/cloud-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSummaryRowMeta } from "./use-summary-deck"

let root: Root
let host: HTMLElement

function Row() {
  const meta = useSummaryRowMeta(useSermonSummaryStore.getState().presentationId)
  return <span>{meta?.text}</span>
}

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  island.reset()
  useCloudStore.setState({ phase: "signedIn", offline: false })
  useSettingsStore.setState({ summariesEnabled: true })
  useSermonSummaryStore.getState().reset()
  useSermonSummaryStore.getState().setEnabled(true)
  useSummaryDeck.setState({
    decks: {
      [useSermonSummaryStore.getState().presentationId]: {
        startedAt: Date.now(),
        points: 3,
        title: "",
        themeId: null,
      },
    },
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<Row />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useSummaryDeck.setState({ decks: {} })
  useCloudStore.setState({ phase: "unknown" })
  useSettingsStore.setState({ summariesEnabled: true })
  useSermonSummaryStore.getState().reset()
})

it("reads Updating while rewrites can come", () => {
  expect(host.textContent).toContain("Updating")
  expect(host.textContent).not.toContain("Not updating")
})

it("reads Not updating once signed out, as the island chip says", () => {
  act(() => useCloudStore.setState({ phase: "signedOut" }))
  expect(host.textContent).toContain("Not updating")
})

it("reads Not updating after a rewrite failed", () => {
  act(() => useSermonSummaryStore.getState().setError("Server error"))
  expect(host.textContent).toContain("Not updating")
})

it("says neither when summaries are off in Settings", () => {
  act(() => useSettingsStore.setState({ summariesEnabled: false }))
  expect(host.textContent).not.toContain("pdating")
})

it("reads Not updating while sign-in is still going", () => {
  act(() => useCloudStore.setState({ phase: "signingIn" }))
  expect(host.textContent).toContain("Not updating")
})
