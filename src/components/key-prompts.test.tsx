// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"

const rust = vi.hoisted(() => ({ calls: [] as string[] }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    rust.calls.push(cmd)
    return cmd === "cloud_sign_in" ? new Promise(() => {}) : Promise.resolve(null)
  },
}))

import { useCloudStore } from "@/stores/cloud-store"
import { useUiStore } from "@/stores/ui-store"
import { KeyPrompts } from "./key-prompts"

let root: Root
let host: HTMLElement

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  rust.calls.length = 0
  useCloudStore.setState({ phase: "signedOut", email: null, signInError: null })
  useUiStore.setState({ keyPrompt: null })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<KeyPrompts />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const button = (name: string) =>
  [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)

it("asks for a free Hark Cloud account, and signs in from the dialog", () => {
  expect(document.body.textContent).not.toContain("Sign in to Hark Cloud")
  act(() => useUiStore.getState().setKeyPrompt("cloud"))
  expect(document.body.textContent).toContain("need a free Hark Cloud account")
  expect(document.querySelector('[role=dialog] [data-mark="hark-cloud"]')).not.toBeNull()

  act(() => button("Sign in")!.click())
  expect(rust.calls).toContain("cloud_sign_in")
  expect(useUiStore.getState().keyPrompt).toBeNull()
  expect(useCloudStore.getState().phase).toBe("signingIn")
})

it("closes with Not now and does not sign in", () => {
  act(() => useUiStore.getState().setKeyPrompt("cloud"))
  act(() => button("Not now")!.click())
  expect(useUiStore.getState().keyPrompt).toBeNull()
  expect(rust.calls).not.toContain("cloud_sign_in")
})

it("leaves the Deepgram ask to its own dialog", () => {
  act(() => useUiStore.getState().setKeyPrompt("deepgram"))
  expect(document.body.textContent).not.toContain("Sign in to Hark Cloud")
})
