import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { saved, save } = vi.hoisted(() => ({
  saved: new Map<string, unknown>(),
  save: vi.fn(() => Promise.resolve()),
}))
// desks.json parses, so the check before the store opens passes.
// set_saved_value writes to the open store and answers with the set's number.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, a: { key: string; value: unknown; order: number }) =>
    Promise.resolve(cmd === "set_saved_value" ? (saved.set(a.key, a.value), a.order) : undefined),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() =>
    Promise.resolve({
      get: (k: string) => Promise.resolve(saved.get(k)),
      set: (k: string, v: unknown) => Promise.resolve(void saved.set(k, v)),
      save,
      length: () => Promise.resolve(saved.size),
    }),
  ),
}))

import { island } from "@/engine/island"
import { missingPieces, shortcutFor, templateLayout } from "./model"
import { activeDesk, cleanDesks, desks, hydrateDesks, NAME_MAX, shownLayout } from "./store"

const ids = () => desks.get().desks.map((d) => d.id)
const names = () => desks.get().desks.map((d) => d.name)

describe("loading saved desks", () => {
  it("opens on the saved desk and drops what it can not trust", async () => {
    saved.set("saved", {
      desks: [
        {
          id: "a",
          name: "  Youth  ",
          pieces: {
            preview: { x: 0, y: 0, w: 4, h: 4 },
            nope: {},
            // Coercing this would throw. Only this piece is dropped.
            program: { x: { toString: null }, y: 0, w: 4, h: 4 },
          },
        },
        { id: "a", name: "Twin", pieces: {} },
        { id: 7, name: "Bad id", pieces: {} },
        { id: "b", name: "", pieces: null },
      ],
      activeId: "b",
    })
    // A fresh store module, since hydrating loads once per module.
    vi.resetModules()
    const { desks, hydrateDesks } = await import("./store")
    await hydrateDesks()
    const s = desks.get()
    expect(s.desks).toEqual([
      { id: "a", name: "Youth", pieces: { preview: { x: 0, y: 0, w: 4, h: 4 } } },
      { id: "b", name: "Desk", pieces: {} },
    ])
    expect(s.activeId).toBe("b")
  })

  it("loads a desk saved before the sermon pieces, and offers them to add", () => {
    // The Sermon desk as Hark made it before the summary and timer pieces.
    const before = {
      transcript: { x: 0, y: 0, w: 4, h: 12 },
      preview: { x: 4, y: 0, w: 4, h: 5 },
      program: { x: 8, y: 0, w: 4, h: 5 },
      heard: { x: 4, y: 5, w: 4, h: 7 },
      search: { x: 8, y: 5, w: 4, h: 7 },
    }
    const [desk] = cleanDesks([{ id: "sermon", name: "Sermon", pieces: before }])!
    expect(desk!.pieces).toEqual(before)
    expect(missingPieces(desk!.pieces)).toEqual([
      "schedule",
      "slides",
      "summary",
      "timer",
      "captions",
    ])
  })

  it("moves a Main saved before the Figma grid to the new layout, and keeps a changed one", () => {
    const oldMain = {
      schedule: { x: 0, y: 0, w: 3, h: 6 },
      transcript: { x: 0, y: 6, w: 3, h: 6 },
      preview: { x: 3, y: 0, w: 3, h: 5 },
      program: { x: 6, y: 0, w: 3, h: 5 },
      slides: { x: 3, y: 5, w: 6, h: 2 },
      search: { x: 3, y: 7, w: 6, h: 5 },
      heard: { x: 9, y: 0, w: 3, h: 12 },
    }
    const changed = { ...oldMain, heard: { x: 9, y: 0, w: 3, h: 10 } }
    const [untouched, mine] = cleanDesks([
      { id: "main", name: "Main", pieces: oldMain },
      { id: "mine", name: "Mine", pieces: changed },
    ])!
    expect(untouched!.pieces).toEqual(templateLayout("main"))
    expect(mine!.pieces).toEqual(changed)
  })

  it("falls back to the first-run desks when nothing usable was saved", () => {
    expect(cleanDesks(undefined)).toBeNull()
    expect(cleanDesks([{ name: "no id" }])).toBeNull()
  })
})

describe("desks", () => {
  beforeAll(() => {
    // Keep notices from earlier tests out of the way.
    island.reset()
    // Start from desks the file holds, so changes save after the wait.
    saved.set("saved", { desks: desks.get().desks, activeId: "main" })
    return hydrateDesks()
  })

  beforeEach(() => {
    vi.useFakeTimers()
    desks.reset()
    island.reset()
    save.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("starts with Main, Worship and Sermon on Main", () => {
    expect(names()).toEqual(["Main", "Worship", "Sermon"])
    expect(activeDesk(desks.get()).id).toBe("main")
  })

  it("switches desks and offers the way back on the island", () => {
    desks.switchToIndex(2)
    expect(desks.get().activeId).toBe("sermon")
    const notice = island.get().notice!
    expect(notice.title).toBe("Sermon desk")
    expect(notice.action!.label).toBe(`Main ${shortcutFor(0)}`)
    notice.action!.run()
    expect(desks.get().activeId).toBe("main")
  })

  it("says desk once for a desk whose own name ends in it", () => {
    desks.create("Harvest desk", "empty")
    desks.switchTo("main")
    desks.switchToIndex(3)
    expect(island.get().notice!.title).toBe("Harvest desk")
  })

  it("does not bring the way back again once a newer notice replaced it", () => {
    desks.switchToIndex(2)
    expect(island.get().notice?.action?.label).toContain("Main")
    island.notify({ tone: "success", title: "Saved" })
    vi.advanceTimersByTime(4000)
    expect(island.get().notice).toBeNull()
  })

  it("leaves a warning, an error or a busy notice up when switching", () => {
    for (const tone of ["warn", "error", "busy"] as const) {
      desks.reset()
      island.reset()
      island.notify({ id: "disk", tone, title: "Disk is full" })
      desks.switchTo("sermon")
      expect(desks.get().activeId).toBe("sermon")
      // An error stands in the island's error list, the others in the notice slot.
      const standing = tone === "error" ? island.get().errors[0] : island.get().notice
      expect(standing).toMatchObject({ id: "disk", title: "Disk is full" })
      expect(island.get().notice?.id).not.toBe("desk-switch")
    }
    // An info notice is fine to replace.
    island.notify({ tone: "info", title: "Saved" })
    desks.switchTo("main")
    expect(island.get().notice!.title).toBe("Main desk")
  })

  it("ignores a ⌥ number with no desk behind it", () => {
    desks.switchToIndex(8)
    expect(desks.get().activeId).toBe("main")
    expect(island.get().notice).toBeNull()
  })

  const id = (r: ReturnType<typeof desks.create>) => {
    if (r === "taken") throw new Error("name was taken")
    return r.id
  }

  it("refuses a new desk with a name another desk has, and changes nothing", () => {
    expect(desks.create(" WORSHIP ", "empty")).toBe("taken")
    expect(names()).toEqual(["Main", "Worship", "Sermon"])
    expect(desks.get().activeId).toBe("main")
  })

  it("makes a desk from a template, a copy or nothing, and goes to it", () => {
    const fromTemplate = id(desks.create("  Youth night  ", "worship"))
    expect(activeDesk(desks.get())).toEqual({
      id: fromTemplate,
      name: "Youth night",
      pieces: templateLayout("worship"),
    })
    const copy = id(desks.create("Copy", "copy"))
    expect(activeDesk(desks.get()).pieces).toEqual(templateLayout("worship"))
    expect(activeDesk(desks.get()).pieces).not.toBe(
      desks.get().desks.find((d) => d.id === fromTemplate)!.pieces,
    )
    expect(desks.get().activeId).toBe(copy)
    desks.create("x".repeat(60), "empty")
    expect(activeDesk(desks.get()).pieces).toEqual({})
    expect(activeDesk(desks.get()).name).toHaveLength(40)
  })

  it("renames, but never to nothing", () => {
    expect(desks.rename("main", "  Sunday  ")).toBe("ok")
    expect(desks.rename("worship", "   ")).toBe("blank")
    expect(names()).toEqual(["Sunday", "Worship", "Sermon"])
  })

  it("refuses a name another desk has, ignoring case and spaces", () => {
    expect(desks.rename("main", " WORSHIP ")).toBe("taken")
    expect(names()).toEqual(["Main", "Worship", "Sermon"])
    // Changing only the case of its own name is fine.
    expect(desks.rename("main", "MAIN")).toBe("ok")
    expect(names()[0]).toBe("MAIN")
  })

  it("gives a blank new desk a name no other desk has", () => {
    desks.create("", "empty")
    desks.create("  ", "empty")
    expect(names().slice(3)).toEqual(["New desk", "New desk 2"])
  })

  it("refuses a long name that is already taken", () => {
    const long = "A".repeat(NAME_MAX)
    expect(desks.create(long, "empty")).not.toBe("taken")
    expect(desks.create(long, "empty")).toBe("taken")
  })

  it("makes a copy's name differ from other desks by case too", () => {
    desks.rename("worship", "main COPY")
    desks.duplicate("main")
    expect(names()).toContain("Main copy 2")
  })

  it("says why Alt+number does nothing while editing", () => {
    desks.startEdit()
    desks.switchToIndex(1)
    expect(desks.get().activeId).toBe("main")
    expect(island.get().notice).toMatchObject({
      tone: "info",
      title: "Finish editing the desk to switch desks.",
    })
    // No desk behind the number, nothing to say.
    island.reset()
    desks.switchToIndex(8)
    expect(island.get().notice).toBeNull()
  })

  it("asks before Esc drops changes, and only when there are some", () => {
    desks.startEdit()
    desks.escapeEdit()
    expect(desks.get().edit).toBeNull()

    desks.startEdit()
    desks.removePiece("schedule")
    desks.escapeEdit()
    expect(desks.get().edit?.discarding).toBe(true)
    desks.keepEditing()
    expect(desks.get().edit?.discarding).toBe(false)
    desks.escapeEdit()
    desks.cancelEdit()
    expect(desks.get().edit).toBeNull()
  })

  it("duplicates right after the source with a name of its own", () => {
    desks.duplicate("main")
    desks.duplicate("main")
    expect(names()).toEqual(["Main", "Main copy 2", "Main copy", "Worship", "Sermon"])
  })

  it("keeps copies of a full-length name apart after a reload", () => {
    const long = "A".repeat(NAME_MAX)
    desks.rename("main", long)
    desks.duplicate("main")
    desks.duplicate("main")
    const copies = names().slice(0, 3)
    expect(copies).toEqual([
      long,
      `${"A".repeat(NAME_MAX - 7)} copy 2`,
      `${"A".repeat(NAME_MAX - 5)} copy`,
    ])
    // A reload cleans each name, which cuts it at NAME_MAX.
    const reloaded = cleanDesks(desks.get().desks)!.map((d) => d.name)
    expect(reloaded.slice(0, 3)).toEqual(copies)
  })

  it("never cuts an emoji in half, so the desks still save", () => {
    // Half an emoji is a lone surrogate. JSON sends it as \ud83c, and Rust
    // refuses the save. Each name has an emoji right across one cut.
    const loneHalf = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    const sent = () => JSON.stringify({ desks: desks.get().desks })

    // The cut at NAME_MAX, on rename and on reload.
    desks.rename("main", `${"A".repeat(NAME_MAX - 1)}🎹`)
    expect(names()[0]).toBe(`${"A".repeat(NAME_MAX - 1)}🎹`)
    expect(
      cleanDesks([{ id: "x", name: `${"B".repeat(NAME_MAX - 1)}🎹`, pieces: {} }])![0]!.name,
    ).toBe(`${"B".repeat(NAME_MAX - 1)}🎹`)
    // The cut before " copy".
    desks.rename("worship", `${"W".repeat(NAME_MAX - 6)}🎹WWWW`)
    desks.duplicate("worship")
    // The cut before " copy 2".
    desks.rename("sermon", `${"S".repeat(NAME_MAX - 8)}🎹SSSSSS`)
    desks.duplicate("sermon")
    desks.duplicate("sermon")
    expect(names()).toContain(`${"W".repeat(NAME_MAX - 6)}🎹 copy`)
    expect(names()).toContain(`${"S".repeat(NAME_MAX - 8)}🎹 copy 2`)

    for (const name of names()) expect(name).not.toMatch(loneHalf)
    expect(sent()).not.toMatch(/\\ud[89a-f]/i)
    expect(JSON.parse(sent())).toEqual({ desks: desks.get().desks })
    // A reload keeps every name as it is.
    expect(cleanDesks(desks.get().desks)!.map((d) => d.name)).toEqual(names())
  })

  it("reorders, which moves the ⌥ keys", () => {
    desks.reorder("sermon", 0)
    expect(ids()).toEqual(["sermon", "main", "worship"])
    desks.reorder("sermon", 99)
    expect(ids()).toEqual(["main", "worship", "sermon"])
  })

  it("deletes, moves off a deleted desk and keeps the last one", () => {
    desks.switchTo("worship")
    desks.remove("worship")
    expect(ids()).toEqual(["main", "sermon"])
    expect(desks.get().activeId).toBe("sermon")
    desks.remove("sermon")
    expect(desks.get().activeId).toBe("main")
    desks.remove("main")
    expect(ids()).toEqual(["main"])
  })

  describe("edit layout", () => {
    beforeEach(() => desks.switchTo("sermon"))

    it("keeps changes in a draft until Done", () => {
      desks.startEdit()
      desks.removePiece("schedule")
      expect(shownLayout(desks.get()).schedule).toBeUndefined()
      expect(activeDesk(desks.get()).pieces.schedule).toBeDefined()
      desks.toggleEdit()
      expect(desks.get().edit).toBeNull()
      expect(activeDesk(desks.get()).pieces.schedule).toBeUndefined()
    })

    it("throws the draft away on cancel", () => {
      desks.startEdit()
      desks.removePiece("schedule")
      desks.cancelEdit()
      expect(activeDesk(desks.get()).pieces).toEqual(templateLayout("sermon"))
    })

    it("places a piece only where it fits", () => {
      desks.startEdit()
      expect(desks.place("search", { x: 4, y: 0, w: 4, h: 5 })).toBe(false)
      expect(desks.get().edit!.undo).toHaveLength(0)
      expect(desks.place("transcript", { x: 0, y: 0, w: 3, h: 8 })).toBe(false)
      expect(desks.place("transcript", { x: 0, y: 0, w: 3, h: 5 })).toBe(true)
      expect(desks.get().edit!.draft.transcript).toEqual({ x: 0, y: 0, w: 3, h: 5 })
      expect(desks.place("transcript", { x: 0, y: 0, w: 3, h: 5 })).toBe(true)
      expect(desks.get().edit!.undo).toHaveLength(1)
    })

    it("adds a piece at a free spot, or says there is no room", () => {
      desks.startEdit()
      expect(desks.add("search")).toBe(false)
      expect(island.get().notice).toMatchObject({ tone: "warn", title: "No room for Search" })
      desks.removePiece("schedule")
      expect(desks.add("search")).toBe(true)
      expect(desks.get().edit!.draft.search).toEqual({ x: 9, y: 0, w: 3, h: 4 })
      expect(desks.add("search")).toBe(false)
    })

    it("undoes one step at a time", () => {
      desks.startEdit()
      desks.removePiece("schedule")
      desks.add("search")
      desks.undo()
      expect(desks.get().edit!.draft.search).toBeUndefined()
      expect(desks.get().edit!.draft.schedule).toBeUndefined()
      desks.undo()
      expect(desks.get().edit!.draft).toEqual(templateLayout("sermon"))
      desks.undo()
      expect(desks.get().edit!.undo).toHaveLength(0)
    })

    it("does not switch or delete the desk being edited", () => {
      desks.startEdit()
      desks.switchTo("main")
      desks.remove("sermon")
      expect(desks.get().activeId).toBe("sermon")
      expect(ids()).toContain("sermon")
    })

    it("does nothing to pieces outside edit mode", () => {
      desks.cancelEdit()
      expect(desks.place("search", { x: 0, y: 0, w: 2, h: 2 })).toBe(false)
      expect(desks.add("schedule")).toBe(false)
      desks.removePiece("schedule")
      expect(activeDesk(desks.get()).pieces).toEqual(templateLayout("sermon"))
    })
  })

  it("saves desks once things settle, and never an open edit", async () => {
    desks.switchTo("worship")
    desks.rename("worship", "Songs")
    expect(save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(1)
    const one = saved.get("saved") as { desks: { name: string }[]; activeId: string }
    expect(one.activeId).toBe("worship")
    expect(one.desks[1]!.name).toBe("Songs")

    desks.startEdit()
    desks.removePiece("search")
    await vi.advanceTimersByTimeAsync(1000)
    expect(save).toHaveBeenCalledTimes(1)
  })
})
