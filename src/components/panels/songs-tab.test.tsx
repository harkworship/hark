// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    if (cmd === "list_hymnals")
      return Promise.resolve([
        {
          slug: "sda",
          name: "SDA Hymnal",
          language: "en",
          family: null,
          builtin: true,
          songCount: 2,
        },
      ])
    if (cmd === "list_songs" || cmd === "search_songs") return Promise.resolve([])
    return Promise.resolve(null)
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { startKeymap } from "@/engine/keymap"
import { scheduleActions } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import { SongsTab } from "./songs-tab"

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

/** A mouse press as the webview sends it, from pointerdown to click. */
const press = async (el: Element) => {
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
  })
}
const key = (k: string, target: Element = document.activeElement ?? document.body) => {
  const e = new KeyboardEvent("keydown", {
    key: k,
    code: k === " " ? "Space" : k,
    bubbles: true,
    cancelable: true,
  })
  target.dispatchEvent(e)
  return e
}

describe("the hymnal select", () => {
  let root: Root
  let stop: () => void
  const trigger = () => document.querySelector<HTMLElement>("[role=combobox]")!
  const option = (name: string) =>
    [...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) =>
      o.textContent?.includes(name),
    )!

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    Element.prototype.hasPointerCapture = () => false
    Element.prototype.releasePointerCapture = () => {}
    useSongStore.setState({ selectedHymnal: null, selectedSong: null })
    document.body.innerHTML = ""
    stop = startKeymap()
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SongsTab />))
    await settle()
  })

  afterEach(() => {
    act(() => root.unmount())
    stop()
  })

  it("leaves Space to Take after a hymnal picked with the mouse", async () => {
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
    try {
      await press(trigger())
      await vi.waitFor(() => expect(option("SDA Hymnal")).toBeDefined())
      await press(option("SDA Hymnal"))
      await vi.waitFor(() => expect(document.querySelector("[role=listbox]")).toBeNull())
      await settle()
      expect(useSongStore.getState().selectedHymnal).toBe("sda")
      expect(document.activeElement).not.toBe(trigger())
      await act(async () => void key(" "))
      expect(document.querySelector("[role=listbox]")).toBeNull()
      expect(take).toHaveBeenCalledTimes(1)
    } finally {
      take.mockRestore()
    }
  })

  it("gives focus back to the select after a hymnal picked from the keyboard", async () => {
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
    try {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
      act(() => trigger().focus())
      await act(async () => void key("Enter"))
      await vi.waitFor(() => expect(option("SDA Hymnal")).toBeDefined())
      act(() => option("SDA Hymnal").focus())
      await act(async () => void key("Enter"))
      await vi.waitFor(() => expect(document.querySelector("[role=listbox]")).toBeNull())
      await vi.waitFor(() => expect(document.activeElement).toBe(trigger()))
      expect(useSongStore.getState().selectedHymnal).toBe("sda")
      expect(take).not.toHaveBeenCalled()
    } finally {
      take.mockRestore()
    }
  })

  it("leaves Space to Take after a mouse pick in a list opened from the keyboard", async () => {
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
    try {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
      act(() => trigger().focus())
      await act(async () => void key("Enter"))
      await vi.waitFor(() => expect(option("SDA Hymnal")).toBeDefined())
      await press(option("SDA Hymnal"))
      await vi.waitFor(() => expect(document.querySelector("[role=listbox]")).toBeNull())
      await settle()
      expect(useSongStore.getState().selectedHymnal).toBe("sda")
      expect(document.activeElement).not.toBe(trigger())
    } finally {
      take.mockRestore()
    }
  })

  it("gives focus back to the select after a pick from the keys in a list opened with the mouse", async () => {
    await press(trigger())
    await vi.waitFor(() => expect(option("SDA Hymnal")).toBeDefined())
    act(() => option("SDA Hymnal").focus())
    await act(async () => void key("Enter"))
    await vi.waitFor(() => expect(document.querySelector("[role=listbox]")).toBeNull())
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger()))
    expect(useSongStore.getState().selectedHymnal).toBe("sda")
  })

  it("leaves Space to Take after a list opened with the mouse closes on a click outside it", async () => {
    await press(trigger())
    await vi.waitFor(() => expect(option("SDA Hymnal")).toBeDefined())
    await press(document.body)
    await vi.waitFor(() => expect(document.querySelector("[role=listbox]")).toBeNull())
    await settle()
    expect(document.activeElement).not.toBe(trigger())
    expect(useSongStore.getState().selectedHymnal).toBeNull()
  })
})
