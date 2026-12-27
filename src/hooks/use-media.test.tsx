// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, open } = vi.hoisted(() => ({
  invoke:
    vi.fn<
      (
        cmd: string,
        args: { paths?: string[] },
        sent?: { headers: { name: string } },
      ) => Promise<unknown>
    >(),
  open: vi.fn<() => Promise<string[] | null>>(),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => p }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open }))

import { island } from "@/engine/island"
import { useMediaStore } from "@/stores/media-store"
import { pass } from "@/test/clock"
import { importMediaPaths, useMedia } from "./use-media"

/** The files that can't be copied, by name. */
const unreadable = new Set<string>()
const nameOf = (path: string) => path.split("/").pop()!

let media: ReturnType<typeof useMedia>
function Uses({ give }: { give: (it: typeof media) => void }) {
  give(useMedia())
  return null
}

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  island.reset()
  unreadable.clear()
  useMediaStore.setState({ items: [] })
  open.mockReset()
  invoke.mockReset()
  // The backend stops at the first file it can't copy.
  invoke.mockImplementation((_cmd, { paths = [] }) => {
    const bad = paths.find((p) => unreadable.has(nameOf(p)))
    if (bad) return Promise.reject(`copy ${bad}: No space left on device`)
    return Promise.resolve(
      paths.map((p) => ({ kind: "image", path: `/library/${nameOf(p)}`, name: nameOf(p) })),
    )
  })
  await act(async () =>
    createRoot(document.createElement("div")).render(<Uses give={(it) => (media = it)} />),
  )
})

const names = () =>
  useMediaStore
    .getState()
    .items.map((i) => i.name)
    .sort()
const error = () => island.get().errors.at(-1) ?? null

describe("importing media", () => {
  it("adds what was picked, and says nothing", async () => {
    open.mockResolvedValue(["/usb/a.png", "/usb/b.png", "/usb/notes.txt"])
    await act(() => media.importFiles())
    expect(names()).toEqual(["a.png", "b.png"])
    expect(error()).toBeNull()
  })

  it("gives back what is in the library for each file, one that was there already too", async () => {
    const [first] = await act(() => importMediaPaths(["/usb/a.png"]))
    unreadable.add("b.png")
    const got = await act(() => importMediaPaths(["/usb/a.png", "/usb/b.png", "/usb/c.png"]))
    expect(got.map((m) => m.name).sort()).toEqual(["a.png", "c.png"])
    expect(got).toContainEqual(first)
    expect(names()).toEqual(["a.png", "c.png"])
  })

  it("adds the files it can copy and names the ones it can't", async () => {
    unreadable.add("b.png")
    await act(() => media.importPaths(["/usb/a.png", "/usb/b.png", "/usb/c.png"]))
    expect(names()).toEqual(["a.png", "c.png"])
    expect(error()).toMatchObject({ tone: "error", title: "Couldn't import b.png" })
    expect(error()!.detail).toContain("No space left on device")
  })

  it("takes an old notice away once another import starts", async () => {
    unreadable.add("b.png")
    await act(() => media.importPaths(["/usb/b.png"]))
    expect(error()).not.toBeNull()
    await act(() => media.importPaths(["/usb/a.png"]))
    expect(error()).toBeNull()

    await act(() => media.importDroppedFiles([new File(["x"], "notes.txt")]))
    expect(error()).toMatchObject({ title: "Hark can't use notes.txt" })
    await act(() => media.importPaths(["/usb/c.png"]))
    expect(error()).toBeNull()
  })

  it("counts them when there are many", async () => {
    for (const n of ["a.png", "b.png", "c.png"]) unreadable.add(n)
    await act(() => media.importPaths(["/usb/a.png", "/usb/b.png", "/usb/c.png"]))
    expect(names()).toEqual([])
    expect(error()).toMatchObject({ tone: "error", title: "Couldn't import 3 files" })
  })

  it("says so when the file picker won't open", async () => {
    open.mockRejectedValue("no portal")
    await act(() => media.importFiles())
    expect(error()).toMatchObject({ tone: "error", title: "Hark couldn't open the file picker" })
  })

  it("names the file being copied once an import is slow, and not before", async () => {
    vi.useFakeTimers()
    try {
      const copied: ((files: unknown[]) => void)[] = []
      invoke.mockImplementation(() => new Promise((done) => copied.push(done)))
      const working = () => island.get().notice?.title ?? null

      const importing = media.importPaths(["/usb/baptism.mp4", "/usb/sermon.mp4"])
      await pass(500)
      expect(working()).toBeNull()
      await pass(200)
      expect(working()).toBe("Importing baptism.mp4…")
      copied[0]([{ kind: "video", path: "/library/baptism.mp4", name: "baptism" }])
      await pass(0)
      expect(working()).toBe("Importing sermon.mp4…")
      copied[1]([{ kind: "video", path: "/library/sermon.mp4", name: "sermon" }])
      await act(() => importing)
      expect(working()).toBeNull()
      expect(names()).toEqual(["baptism", "sermon"])

      const quick = media.importPaths(["/usb/a.png"])
      copied[2]([{ kind: "image", path: "/library/a.png", name: "a" }])
      await act(() => quick)
      await pass(1000)
      expect(working()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps naming the import still running when another one finishes first", async () => {
    vi.useFakeTimers()
    try {
      const copied: ((files: unknown[]) => void)[] = []
      invoke.mockImplementation(() => new Promise((done) => copied.push(done)))
      const working = () => island.get().notice?.title ?? null

      const long = media.importPaths(["/usb/baptism.mp4"])
      const short = media.importPaths(["/usb/a.png"])
      await pass(700)
      copied[1]([{ kind: "image", path: "/library/a.png", name: "a" }])
      await act(() => short)
      expect(working()).toBe("Importing baptism.mp4…")
      copied[0]([{ kind: "video", path: "/library/baptism.mp4", name: "baptism" }])
      await act(() => long)
      expect(working()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("doesn't bring back a file deleted while the rest were still being copied", async () => {
    await act(() => media.importPaths(["/usb/old.png"]))
    const copied: ((files: unknown[]) => void)[] = []
    invoke.mockImplementation((cmd) =>
      cmd === "import_media"
        ? new Promise((done) => copied.push(done))
        : Promise.resolve(undefined),
    )
    // Old is in the library already, so the backend answers with the copy it has.
    const importing = media.importPaths(["/usb/old.png", "/usb/new.mp4"])
    copied[0]([{ kind: "image", path: "/library/old.png", name: "old.png" }])
    await vi.waitFor(() => expect(copied).toHaveLength(2))
    act(() => media.remove(useMediaStore.getState().items[0].id))
    copied[1]([{ kind: "video", path: "/library/new.mp4", name: "new.mp4" }])
    await act(() => importing)
    expect(names()).toEqual(["new.mp4"])
  })

  it("does the same for files dropped on the library", async () => {
    invoke.mockImplementation((_cmd, _bytes, sent) => {
      const name = sent!.headers.name
      return name === "b.png"
        ? Promise.reject("write b.png: No space left on device")
        : Promise.resolve([{ kind: "image", path: name, name }])
    })
    const file = (name: string) => new File(["x"], name)
    await act(() => media.importDroppedFiles([file("a.png"), file("b.png")]))
    expect(names()).toEqual(["a.png"])
    expect(error()).toMatchObject({ tone: "error", title: "Couldn't import b.png" })
  })

  describe("a drop of files it can't use", () => {
    const file = (name: string) => new File(["x"], name)

    it("names the file and says which kinds work", async () => {
      await act(() => media.importDroppedFiles([file("notes.pdf")]))
      expect(names()).toEqual([])
      expect(error()).toMatchObject({ tone: "error", title: "Hark can't use notes.pdf" })
      expect(error()!.detail).toMatch(/PNG.*MP4/)
    })

    it("still adds the rest, and names each one left out", async () => {
      invoke.mockImplementation(() =>
        Promise.resolve([{ kind: "image", path: "a.png", name: "a.png" }]),
      )
      await act(() =>
        media.importDroppedFiles([file("notes.pdf"), file("a.png"), file("song.mp3")]),
      )
      expect(names()).toEqual(["a.png"])
      expect(error()).toMatchObject({ title: "Hark can't use 2 files" })
      expect(error()!.detail).toContain("notes.pdf, song.mp3")
    })
  })
})
