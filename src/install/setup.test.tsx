// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class {
    onmessage?: (message: unknown) => void
  },
}))

import { ROUND } from "./round"
import { SetupWindow, type About } from "./setup"
import { said, scenes } from "./scenes"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const LINUX: About = {
  platform: "linux",
  remove: false,
  version: "0.2.0",
  megabytes: 385,
  installed: null,
  terms: true,
  in_place: true,
}
const MAC: About = { ...LINUX, platform: "macos", in_place: false }

let host: HTMLElement
let root: Root

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal("matchMedia", () => new EventTarget())
  vi.useFakeTimers()
  invoke.mockReset().mockResolvedValue(undefined)
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const show = (about: About) => act(() => root.render(<SetupWindow about={about} />))
const buttons = () => [...host.querySelectorAll("button")].map((button) => button.textContent)
const press = (label: string) =>
  act(async () =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click(),
  )
const scene = () => host.querySelector(".scene")!.ariaLabel

it("offers what fits the copy that's already there", () => {
  show(LINUX)
  expect(host.textContent).toContain("Goes in your apps menu. No password needed.")
  expect(buttons()).toEqual(["NDI terms", "Just open it", "Install"])
  show({ ...MAC, terms: false })
  expect(host.textContent).toContain("Goes in your Applications folder.")
  expect(buttons()).toEqual(["Install"])
  show({ ...MAC, installed: { version: "0.1.0", is: "older" } })
  expect(host.textContent).toContain("This replaces version 0.1.0.")
  expect(buttons()).toEqual(["NDI terms", "Update"])
  show({ ...MAC, installed: { version: "0.2.0", is: "same" } })
  expect(buttons()).toEqual(["NDI terms", "Open Hark", "Reinstall"])
  show({ ...LINUX, installed: { version: "0.0.0", is: "older" } })
  expect(host.textContent).toContain("This replaces the Hark that's here.")
  show({ ...MAC, installed: { version: "0.3.0", is: "newer" } })
  expect(host.textContent).toContain("This computer has 0.3.0, which is newer.")
  expect(buttons()).toEqual(["NDI terms", "Open Hark", "Install"])
})

it("shows how far it is, then opens Hark", async () => {
  let finish = () => {}
  invoke.mockImplementation((command, args) => {
    if (command !== "setup_install") return Promise.resolve()
    args.progress.onmessage({ percent: 42, part: "verses" })
    return new Promise<void>((resolve) => (finish = resolve))
  })
  show(LINUX)
  await press("Install")
  expect(host.textContent).toContain("Copying the part that finds verses")
  expect(host.querySelector("[role=progressbar]")!.ariaValueNow).toBe("42")
  expect(buttons()).toEqual([])
  await act(async () => finish())
  expect(scene()).toBe("Hark is ready. It's in your apps menu.")
  await press("Open Hark")
  expect(invoke).toHaveBeenLastCalledWith("setup_open")
})

it("says what stopped it, and tries again", async () => {
  invoke.mockRejectedValueOnce({ kind: "no-room", megabytes: 212 })
  show(MAC)
  await press("Install")
  expect(host.textContent).toContain("Free up 212 MB")
  await press("Try again")
  expect(scene()).toBe("Hark is ready. It's in your Applications folder.")
})

it("still opens Hark when it can't be put in the apps menu", async () => {
  invoke.mockRejectedValueOnce({ kind: "no-folder" })
  show(LINUX)
  await press("Install")
  expect(host.textContent).toContain("~/.local/share")
  expect(buttons()).toEqual(["Just open it", "Try again"])
  await press("Just open it")
  expect(invoke).toHaveBeenLastCalledWith("setup_open_in_place")
})

it("keeps the operator's files unless they tick the box", async () => {
  invoke.mockResolvedValue("kept")
  show({ ...LINUX, remove: true })
  await press("Remove Hark")
  expect(invoke).toHaveBeenLastCalledWith("setup_remove", { deleteFiles: false })
  expect(host.textContent).toContain("Your files are still here")
})

it("deletes the operator's files when they tick the box", async () => {
  invoke.mockResolvedValue({ left: "/home/ama/files" })
  show({ ...LINUX, remove: true })
  act(() => host.querySelector("input")!.click())
  expect(host.textContent).toContain("Your files go too")
  await press("Remove Hark")
  expect(invoke).toHaveBeenLastCalledWith("setup_remove", { deleteFiles: true })
  expect(host.textContent).toContain("They're in /home/ama/files")
})

it("has a picture and words for every step of the round", () => {
  const drawn = new Map(scenes({ mark: "", photo: "" }, "linux"))
  expect(ROUND.filter((name) => !drawn.has(name))).toEqual([])
  expect([...drawn].filter(([, html]) => !said(html) || html.includes("undefined"))).toEqual([])
})
