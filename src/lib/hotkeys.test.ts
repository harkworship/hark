// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import {
  ACTIONS,
  ACTION_IDS,
  bindingFromEvent,
  conflictOf,
  formatBinding,
  holderOf,
  matchAction,
  matchBinding,
  parseBinding,
  reservedReason,
  resolveBindings,
  sanitizeOverrides,
  serializeBinding,
  withBinding,
} from "./hotkeys"

const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init)

describe("parsing and formatting", () => {
  it("round-trips every default", () => {
    for (const id of ACTION_IDS) {
      const b = parseBinding(ACTIONS[id].default)
      expect(b, id).not.toBeNull()
      expect(serializeBinding(b!)).toBe(ACTIONS[id].default)
    }
  })

  it("refuses text that is not a binding", () => {
    for (const bad of [null, 4, "", "Mod+", "Hyper+KeyK", "Alt+Mod+KeyK", "Mod+Mod+KeyK", "k"]) {
      expect(parseBinding(bad), String(bad)).toBeNull()
    }
  })

  it("writes PC and Mac labels", () => {
    const k = parseBinding("Mod+KeyK")!
    expect(formatBinding(k, false)).toBe("Ctrl K")
    expect(formatBinding(k, true)).toBe("⌘K")
    expect(formatBinding(parseBinding("Alt+KeyE")!, false)).toBe("Alt E")
    expect(formatBinding(parseBinding("Alt+KeyE")!, true)).toBe("⌥E")
    expect(formatBinding(parseBinding("Shift+Enter")!, false)).toBe("Shift Enter")
    expect(formatBinding(parseBinding("Shift+Enter")!, true)).toBe("⇧Enter")
    expect(formatBinding(parseBinding("Shift+Slash")!, false)).toBe("?")
    expect(formatBinding(parseBinding("ArrowLeft")!, false)).toBe("←")
    expect(formatBinding(parseBinding("Mod+Shift+Digit4")!, true)).toBe("⌘⇧4")
  })
})

describe("matching", () => {
  const b = resolveBindings({})

  it("matches letters by position, so Option on a Mac still finds the key", () => {
    expect(matchBinding(b.editDesk, key({ code: "KeyE", key: "´", altKey: true }))).toBe("exact")
  })

  it("takes Ctrl or the command key as the same modifier", () => {
    expect(matchBinding(b.findSong, key({ code: "KeyK", ctrlKey: true }))).toBe("exact")
    expect(matchBinding(b.findSong, key({ code: "KeyK", metaKey: true }))).toBe("exact")
    expect(matchBinding(b.findSong, key({ code: "KeyK" }))).toBeNull()
    expect(
      matchBinding(b.findSong, key({ code: "KeyK", ctrlKey: true, shiftKey: true })),
    ).toBeNull()
  })

  it("lets Shift ride along with a plain key only", () => {
    expect(
      matchBinding(b.nextSlide, key({ key: "ArrowRight", code: "ArrowRight", shiftKey: true })),
    ).toBe("loose")
    expect(matchBinding(b.blank, key({ code: "KeyB", altKey: true }))).toBeNull()
  })

  it("reads ? however the webview reports it", () => {
    expect(matchBinding(b.help, key({ key: "?", code: "Slash", shiftKey: true }))).toBe("exact")
    expect(matchBinding(b.help, key({ key: "?", code: "Minus", shiftKey: true }))).toBe("exact")
    expect(matchBinding(b.help, key({ key: "/", code: "Slash" }))).toBeNull()
  })

  it("prefers an exact match to a loose one", () => {
    const rebound = resolveBindings({ blank: "KeyH", help: "Shift+KeyH" })
    expect(matchAction(rebound, key({ code: "KeyH", shiftKey: true }))).toBe("help")
    expect(matchAction(rebound, key({ code: "KeyH" }))).toBe("blank")
  })

  it("builds a binding from a press, and not from a modifier alone", () => {
    expect(bindingFromEvent(key({ code: "KeyJ", ctrlKey: true }))).toEqual({
      mod: true,
      alt: false,
      shift: false,
      key: "KeyJ",
    })
    expect(bindingFromEvent(key({ code: "ControlLeft", key: "Control", ctrlKey: true }))).toBeNull()
  })
})

describe("keys Hark keeps", () => {
  it("rejects what the app and the OS need", () => {
    for (const s of [
      "Tab",
      "Escape",
      "Space",
      "Enter",
      "Mod+KeyC",
      "Mod+KeyV",
      "Mod+KeyX",
      "Mod+KeyA",
      "Mod+KeyZ",
      "Alt+F4",
      "Alt+Digit1",
      "Alt+Digit9",
      "Backspace",
    ]) {
      expect(reservedReason(parseBinding(s)!), s).not.toBeNull()
    }
  })

  it("allows Shift+Enter, Ctrl+K and a plain letter", () => {
    for (const s of ["Shift+Enter", "Alt+Enter", "Mod+KeyK", "KeyH", "Alt+KeyE", "Mod+Digit1"]) {
      expect(reservedReason(parseBinding(s)!), s).toBeNull()
    }
  })

  it("finds the action that has a key", () => {
    const b = resolveBindings({})
    expect(conflictOf("blank", parseBinding("Mod+KeyK")!, b)).toBe("findSong")
    expect(conflictOf("findSong", parseBinding("Mod+KeyK")!, b)).toBeNull()
  })
})

describe("default keys", () => {
  it("steps Preview on ← →, the screen on ↑ ↓ and the schedule on Page Up and Down", () => {
    expect(ACTIONS.prevSlide.default).toBe("ArrowLeft")
    expect(ACTIONS.nextSlide.default).toBe("ArrowRight")
    expect(ACTIONS.livePrev.default).toBe("ArrowUp")
    expect(ACTIONS.liveNext.default).toBe("ArrowDown")
    expect(ACTIONS.prevItem.default).toBe("PageUp")
    expect(ACTIONS.nextItem.default).toBe("PageDown")
  })

  it("shows the top of Heard today on Alt+Enter, a key nothing reserves", () => {
    expect(ACTIONS.showTopHeard.default).toBe("Alt+Enter")
    expect(reservedReason(parseBinding("Alt+Enter")!)).toBeNull()
  })
})

describe("saved overrides", () => {
  it("keeps good ones and drops a default said again", () => {
    expect(sanitizeOverrides({ blank: "KeyH", findSong: "Mod+KeyK" })).toEqual({ blank: "KeyH" })
  })

  it("falls back to the default for anything broken", () => {
    expect(sanitizeOverrides(null)).toEqual({})
    expect(sanitizeOverrides("Mod+KeyK")).toEqual({})
    expect(sanitizeOverrides([1, 2])).toEqual({})
    expect(
      sanitizeOverrides({
        blank: 7,
        openBible: "garbage",
        nextSlide: "Tab",
        nope: "KeyQ",
        help: {},
      }),
    ).toEqual({})
  })

  it("drops an override that lands on another action's key", () => {
    expect(sanitizeOverrides({ blank: "Mod+KeyJ" })).toEqual({})
    expect(sanitizeOverrides({ blank: "KeyH", help: "KeyH" })).toEqual({ blank: "KeyH" })
  })

  it("sends a key saved before the defaults moved back to its own default", () => {
    // ← used to step the screen. It now steps Preview, so the old save gives way.
    const saved = sanitizeOverrides({ livePrev: "ArrowLeft", liveNext: "ArrowRight" })
    expect(saved).toEqual({})
    const bindings = resolveBindings(saved)
    expect(formatBinding(bindings.livePrev)).toBe("↑")
    expect(formatBinding(bindings.liveNext)).toBe("↓")
    expect(formatBinding(bindings.prevSlide)).toBe("←")
    expect(formatBinding(bindings.nextSlide)).toBe("→")
  })

  it("gives way from the later action when two overrides share a key", () => {
    expect(sanitizeOverrides({ nextSlide: "KeyN", liveNext: "KeyN" })).toEqual({
      nextSlide: "KeyN",
    })
  })

  it("keeps a swap, where each action takes the other's key", () => {
    const swapped = { findSong: "Mod+KeyJ", openBible: "Mod+KeyK" }
    expect(sanitizeOverrides(swapped)).toEqual(swapped)
  })

  it("does not store a key that is the default", () => {
    expect(withBinding({ blank: "KeyH" }, "blank", parseBinding("KeyB")!)).toEqual({})
    expect(withBinding({}, "blank", parseBinding("KeyH")!)).toEqual({ blank: "KeyH" })
  })
})

describe("Clear on C, for an operator who already used C", () => {
  const theirs = { findSong: "KeyC" }

  it("leaves their key alone, and Clear without one", () => {
    expect(sanitizeOverrides(theirs)).toEqual(theirs)
    const keys = resolveBindings(theirs)
    expect(matchAction(keys, key({ code: "KeyC" }))).toBe("findSong")
    expect(formatBinding(keys.clear)).toBe("")
    expect(holderOf("clear", theirs)).toBe("findSong")
  })

  it("answers to no key at all, not even one with no code", () => {
    const { clear } = resolveBindings(theirs)
    expect(matchBinding(clear, key({ code: "KeyC" }))).toBeNull()
    expect(matchBinding(clear, key({ code: "", key: "" }))).toBeNull()
  })

  it("has C once theirs moves off it, or the key they choose", () => {
    expect(formatBinding(resolveBindings({ findSong: "KeyH" }).clear)).toBe("C")
    expect(holderOf("clear", { findSong: "KeyH" })).toBeNull()
    expect(formatBinding(resolveBindings({ ...theirs, clear: "KeyX" }).clear)).toBe("X")
    expect(holderOf("clear", { ...theirs, clear: "KeyX" })).toBeNull()
  })
})

describe("the sermon key", () => {
  it("is Alt+S on the key code, and a press of it finds the action", () => {
    expect(ACTIONS.sermon.default).toBe("Alt+KeyS")
    expect(matchAction(resolveBindings({}), key({ code: "KeyS", altKey: true }))).toBe("sermon")
  })

  it("can be rebound, and the old key then does nothing", () => {
    const rebound = resolveBindings({ sermon: "Alt+KeyM" })
    expect(matchAction(rebound, key({ code: "KeyM", altKey: true }))).toBe("sermon")
    expect(matchAction(rebound, key({ code: "KeyS", altKey: true }))).toBeNull()
  })

  it("clashes with no other default", () => {
    const b = resolveBindings({})
    expect(conflictOf("sermon", parseBinding("Alt+KeyS")!, b)).toBeNull()
  })
})
