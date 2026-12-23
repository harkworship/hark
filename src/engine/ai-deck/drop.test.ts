// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock, openMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), openMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openMock }))

import { dragCarries, dropKind, pickNotes, route, stashDropped } from "./drop"

/** jsdom's File can't read its own bytes, so give it the method. */
const file = (name: string, bytes: number[] = [120]) => {
  const f = new File([new Uint8Array(bytes)], name)
  Object.defineProperty(f, "arrayBuffer", {
    value: () => Promise.resolve(new Uint8Array(bytes).buffer),
  })
  return f
}

describe("dropKind", () => {
  it("sends decks to Import, notes to the Builder, and the rest away", () => {
    expect(dropKind("Sunday.pptx")).toBe("deck")
    expect(dropKind("Sunday.HARKPRES")).toBe("deck")
    expect(dropKind("Notes.docx")).toBe("notes")
    expect(dropKind("notes.PDF")).toBe("notes")
    expect(dropKind("sermon.TXT")).toBe("notes")
    expect(dropKind("sunday.Md")).toBe("notes")
    expect(dropKind("talk.markdown")).toBe("notes")
    expect(dropKind("Photo.jpg")).toBe("other")
    expect(dropKind("old.ppt")).toBe("other")
    expect(dropKind("sermon.docx.exe")).toBe("other")
    expect(dropKind("pptx")).toBe("other")
  })
})

describe("route", () => {
  it("splits a drop by type and keeps only the first notes file", () => {
    const r = route([
      file("a.pptx"),
      file("n1.pdf"),
      file("n2.docx"),
      file("p.png"),
      file("b.harkpres"),
    ])
    expect(r.decks.map((f) => f.name)).toEqual(["a.pptx", "b.harkpres"])
    expect(r.notes?.name).toBe("n1.pdf")
    expect(r.other.map((f) => f.name)).toEqual(["p.png"])
  })

  it("has nothing in it for an empty drop", () => {
    expect(route([])).toEqual({ decks: [], notes: null, other: [] })
  })
})

describe("dragCarries", () => {
  const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

  it("ignores a drag that holds no files", () => {
    expect(dragCarries(["text/plain"])).toBeNull()
  })

  it("reads the kind from the types, because names come only on drop", () => {
    expect(dragCarries(["Files"], [{ type: PPTX }])).toBe("deck")
    expect(dragCarries(["Files"], [{ type: DOCX }])).toBe("notes")
    expect(dragCarries(["Files"], [{ type: "application/pdf" }])).toBe("notes")
    for (const type of ["text/plain", "text/markdown", "text/x-markdown"]) {
      expect(dragCarries(["Files"], [{ type }])).toBe("notes")
    }
    expect(dragCarries(["Files"], [{ type: "image/png" }])).toBe("other")
  })

  it("leaves the action open when a drag could be a deck or notes", () => {
    for (const type of ["", "application/octet-stream"]) {
      expect(dragCarries(["Files"], [{ type }])).toBe("unknown")
    }
    expect(dragCarries(["Files"])).toBe("unknown")
  })
})

describe("stashDropped", () => {
  beforeEach(() => invokeMock.mockReset())

  it("keeps the bytes through stash_notes and returns the path with the name", async () => {
    invokeMock.mockResolvedValueOnce("/data/notes-drop/Psalm 23.docx")
    const f = file("Psalm 23.docx", [104, 105])
    const notes = await stashDropped(f)
    expect(invokeMock).toHaveBeenCalledWith("stash_notes", new Uint8Array([104, 105]), {
      headers: { name: "Psalm%2023.docx" },
    })
    expect(notes).toEqual({ path: "/data/notes-drop/Psalm 23.docx", name: "Psalm 23.docx" })
  })

  it("refuses an oversized text drop before loading it into the webview", async () => {
    const notes = new File([new Uint8Array(400_004)], "sermon.md")
    const read = vi.fn().mockResolvedValue(new ArrayBuffer(0))
    Object.defineProperty(notes, "arrayBuffer", { value: read })
    await expect(stashDropped(notes)).rejects.toContain("too big")
    expect(read).not.toHaveBeenCalled()
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it("lets Rust's refusal through", async () => {
    invokeMock.mockRejectedValueOnce("Hark can't use this file.")
    await expect(stashDropped(file("a.docx"))).rejects.toBe("Hark can't use this file.")
  })
})

describe("pickNotes", () => {
  beforeEach(() => openMock.mockReset())

  it("asks for one supported notes file and returns its path and name", async () => {
    openMock.mockResolvedValueOnce("C:\\Users\\me\\Notes\\Easter.docx")
    expect(await pickNotes()).toEqual({
      path: "C:\\Users\\me\\Notes\\Easter.docx",
      name: "Easter.docx",
    })
    expect(openMock).toHaveBeenCalledWith({
      multiple: false,
      filters: [{ name: "Notes", extensions: ["docx", "pdf", "txt", "md", "markdown"] }],
    })
  })

  it("returns null when the picker is closed", async () => {
    openMock.mockResolvedValueOnce(null)
    expect(await pickNotes()).toBeNull()
  })
})
