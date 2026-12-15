// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }))

import { useUiStore } from "@/stores/ui-store"
import { KeyPrompts } from "./key-prompts"

let root: Root
let host: HTMLElement

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  useUiStore.setState({ keyPrompt: null })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<KeyPrompts />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it("opens the Deepgram key dialog for its ask", () => {
  expect(document.body.textContent).not.toContain("Deepgram")
  act(() => useUiStore.getState().setKeyPrompt("deepgram"))
  expect(document.body.textContent).toContain("Deepgram")
})
