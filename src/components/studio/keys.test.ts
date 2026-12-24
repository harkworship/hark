import { afterEach, describe, expect, it, vi } from "vitest"
import { canvasCommand, gridCommand } from "./keys"
import { hexToHsv, hsvToHex, normalizeHex, documentColours } from "./colour"

describe("canvasCommand", () => {
  it("nudges with arrows, 10 px with Shift", () => {
    expect(canvasCommand({ key: "ArrowLeft" })).toEqual({ kind: "nudge", dx: -1, dy: 0 })
    expect(canvasCommand({ key: "ArrowDown", shiftKey: true })).toEqual({
      kind: "nudge",
      dx: 0,
      dy: 10,
    })
  })

  it("resizes with Alt and rotates with Alt Shift", () => {
    expect(canvasCommand({ key: "ArrowRight", altKey: true })).toEqual({
      kind: "resize",
      dw: 1,
      dh: 0,
    })
    expect(canvasCommand({ key: "ArrowUp", altKey: true, shiftKey: true })).toEqual({
      kind: "resize",
      dw: 0,
      dh: -10,
    })
    expect(canvasCommand({ key: "ArrowLeft", altKey: true, shiftKey: true })).toEqual({
      kind: "rotate",
      deg: -15,
    })
  })

  it("maps the plain keys", () => {
    expect(canvasCommand({ key: "Delete" })).toEqual({ kind: "delete" })
    expect(canvasCommand({ key: "Backspace" })).toEqual({ kind: "delete" })
    expect(canvasCommand({ key: "Escape" })).toEqual({ kind: "escape" })
    expect(canvasCommand({ key: "Enter" })).toEqual({ kind: "edit" })
    expect(canvasCommand({ key: "Tab", shiftKey: true })).toEqual({ kind: "cycle", back: true })
    // Shift+Tab as WebKitGTK names it.
    expect(canvasCommand({ key: "Unidentified", code: "Tab", shiftKey: true })).toEqual({
      kind: "cycle",
      back: true,
    })
    expect(canvasCommand({ key: "q" })).toBeNull()
  })

  it("maps the Ctrl shortcuts, on Cmd too", () => {
    const ctrl = (key: string, extra = {}) => canvasCommand({ key, ctrlKey: true, ...extra })
    expect(ctrl("z")).toEqual({ kind: "undo" })
    expect(ctrl("Z", { shiftKey: true })).toEqual({ kind: "redo" })
    expect(ctrl("y")).toEqual({ kind: "redo" })
    expect(ctrl("c")).toEqual({ kind: "copy" })
    expect(ctrl("x")).toEqual({ kind: "cut" })
    expect(ctrl("v")).toEqual({ kind: "paste" })
    expect(ctrl("d")).toEqual({ kind: "duplicate" })
    expect(ctrl("a")).toEqual({ kind: "selectAll" })
    expect(ctrl("g")).toEqual({ kind: "group" })
    expect(ctrl("G", { shiftKey: true })).toEqual({ kind: "ungroup" })
    expect(ctrl("L", { shiftKey: true })).toEqual({ kind: "lock" })
    expect(ctrl("l")).toBeNull()
    // A German keyboard swaps Y and Z. The letter printed on the key counts.
    expect(ctrl("y", { code: "KeyZ" })).toEqual({ kind: "redo" })
    expect(ctrl("z", { code: "KeyY" })).toEqual({ kind: "undo" })
    // A Russian one has no Latin letters, so there the place of the key counts.
    expect(ctrl("я", { code: "KeyZ" })).toEqual({ kind: "undo" })
    expect(ctrl("н", { code: "KeyY" })).toEqual({ kind: "redo" })
    expect(ctrl("]")).toEqual({ kind: "forward" })
    expect(ctrl("[")).toEqual({ kind: "backward" })
    expect(ctrl("ъ", { code: "BracketRight" })).toEqual({ kind: "forward" })
    expect(ctrl("ü", { code: "BracketLeft" })).toEqual({ kind: "backward" })
    // German, Italian and Spanish ones have + there, and Ctrl with + zooms.
    expect(ctrl("+", { code: "BracketRight" })).toBeNull()
    expect(ctrl("=", { code: "BracketRight" })).toBeNull()
    expect(canvasCommand({ key: "c", metaKey: true })).toEqual({ kind: "copy" })
  })

  it("matches letters by code on other layouts", () => {
    expect(canvasCommand({ key: "я", code: "KeyZ", ctrlKey: true })).toEqual({ kind: "undo" })
  })

  it("lets Ctrl arrows through for the app", () => {
    expect(canvasCommand({ key: "ArrowLeft", ctrlKey: true })).toBeNull()
    expect(canvasCommand({ key: "d", altKey: true })).toBeNull()
  })
})

describe("gridCommand", () => {
  it("moves focus by one or by a row", () => {
    expect(gridCommand({ key: "ArrowRight" }, 4)).toEqual({
      kind: "focus",
      delta: 1,
      extend: false,
    })
    expect(gridCommand({ key: "ArrowUp", shiftKey: true }, 4)).toEqual({
      kind: "focus",
      delta: -4,
      extend: true,
    })
  })

  it("moves the picked slides with Ctrl", () => {
    expect(gridCommand({ key: "ArrowDown", ctrlKey: true }, 3)).toEqual({ kind: "move", delta: 3 })
  })

  it("maps open, toggle, delete, duplicate, select all and escape", () => {
    expect(gridCommand({ key: "Enter" }, 3)).toEqual({ kind: "open" })
    expect(gridCommand({ key: " " }, 3)).toEqual({ kind: "toggle" })
    expect(gridCommand({ key: "Delete" }, 3)).toEqual({ kind: "delete" })
    expect(gridCommand({ key: "d", ctrlKey: true }, 3)).toEqual({ kind: "duplicate" })
    expect(gridCommand({ key: "a", metaKey: true }, 3)).toEqual({ kind: "selectAll" })
    expect(gridCommand({ key: "Escape" }, 3)).toEqual({ kind: "escape" })
    expect(gridCommand({ key: "d" }, 3)).toBeNull()
  })
})

describe("colour", () => {
  it("normalizes short, long and alpha hex", () => {
    expect(normalizeHex("#ABC")).toBe("#aabbcc")
    expect(normalizeHex(" 112233 ")).toBe("#112233")
    expect(normalizeHex("#11223344")).toBe("#112233")
    expect(normalizeHex("red")).toBeNull()
  })

  it("round trips hex through hsv", () => {
    for (const hex of [
      "#000000",
      "#ffffff",
      "#ff0000",
      "#00ff00",
      "#0000ff",
      "#7fb4d6",
      "#c0ffee",
    ]) {
      expect(hsvToHex(hexToHsv(hex))).toBe(hex)
    }
    expect(hexToHsv("#ff0000")).toEqual({ h: 0, s: 1, v: 1 })
    expect(hexToHsv("#0000ff").h).toBe(240)
  })

  it("lists document colours, most used first", () => {
    expect(documentColours(["#FFF", "#000000", "#ffffff", null, "nope", "#000", "#fff"])).toEqual([
      "#ffffff",
      "#000000",
    ])
  })
})

describe("key hints", () => {
  afterEach(() => vi.unstubAllGlobals())

  const namesOn = async (userAgent: string) => {
    vi.stubGlobal("navigator", { userAgent })
    vi.resetModules()
    return (await import("./keys")).KEY
  }

  it("names the keys as this computer labels them", async () => {
    const pc = await namesOn("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
    expect([pc.copy, pc.forward, pc.ungroup]).toEqual(["Ctrl C", "Ctrl ]", "Ctrl Shift G"])
    const mac = await namesOn("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")
    expect([mac.copy, mac.forward, mac.ungroup]).toEqual(["⌘C", "⌘]", "⌘⇧G"])
  })
})
