// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve([])),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))
vi.mock("@/lib/media-move", () => ({
  libraryPictures: vi.fn((paths: string[]) =>
    Promise.resolve(paths.map((p) => (p.includes("bad") ? null : `deck-media/${p}`))),
  ),
}))
vi.mock("@/engine/ai-deck/run", async (orig) => ({
  ...(await orig<typeof import("@/engine/ai-deck/run")>()),
  startJob: vi.fn(() => Promise.resolve()),
}))

import { open } from "@tauri-apps/plugin-dialog"
import { draft, MAX_PHOTOS, useDraft } from "@/engine/ai-deck/draft"
import { resetJobs, startJob, useJobStore } from "@/engine/ai-deck/run"
import { island } from "@/engine/island"
import { libraryPictures } from "@/lib/media-move"
import { useMediaStore } from "@/stores/media-store"
import { BuilderBar } from "./builder-bar"
import { Composer } from "./composer"
import { menuItem, mountEnv, openMenu, pressEnter, settle, type } from "./test-helpers"

let root: Root
let host: HTMLElement

beforeEach(() => {
  mountEnv()
  vi.mocked(startJob).mockClear()
  draft.clear()
  resetJobs()
  island.reset()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
  useMediaStore.setState({ items: [] })
  draft.clear()
  resetJobs()
})

const field = () =>
  host.querySelector<HTMLTextAreaElement>('textarea[aria-label="What\'s this presentation for?"]')!
const btn = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
  ) as HTMLButtonElement

describe("BuilderBar", () => {
  it("has the field, a Slides chip on Auto, an attach button and a disabled Build", async () => {
    await act(async () => root.render(<BuilderBar />))
    expect(host.textContent).toContain("Hark Builder")
    expect(field().placeholder).toBe("What's this presentation for?")
    expect(btn("Slides: Auto")).toBeTruthy()
    expect(btn("Attach photos or notes")).toBeTruthy()
    expect(btn("Build").disabled).toBe(true)
    // No second row until something is attached.
    expect(host.textContent).not.toContain("Remove the photos")
  })

  it("starts the job with the words, the count and no pictures when Build is pressed", async () => {
    await act(async () => root.render(<BuilderBar />))
    type(field(), "Easter welcome")
    expect(btn("Build").disabled).toBe(false)

    openMenu(btn("Slides: Auto"))
    await act(async () => menuItem("8")!.click())
    expect(btn("Slides: 8")).toBeTruthy()

    await act(async () => btn("Build").click())
    expect(startJob).toHaveBeenCalledTimes(1)
    expect(startJob).toHaveBeenCalledWith({
      onSaved: expect.any(Function),
      kind: "builder",
      brief: "Easter welcome",
      slides: 8,
      pictures: [],
    })
    expect(field().value).toBe("Easter welcome")
    const job = vi.mocked(startJob).mock.calls[0][0]
    if (job.kind !== "builder") throw new Error("Expected a Builder job")
    await act(async () => job.onSaved?.())
    expect(field().value).toBe("")
  })

  it("keeps attachments and later edits when a previous job finishes", async () => {
    draft.setNotes({ path: "/tmp/n.md", name: "n.md" })
    await act(async () => root.render(<BuilderBar />))
    type(field(), "First")
    await act(async () => btn("Build").click())
    const job = vi.mocked(startJob).mock.calls[0][0]
    if (job.kind !== "builder") throw new Error("Expected a Builder job")
    type(field(), "Next")
    await act(async () => job.onSaved?.())
    expect(field().value).toBe("Next")
    expect(useDraft.getState().notes?.name).toBe("n.md")
  })

  it("builds once, from the words at Build, when they change while the photos are copied", async () => {
    let copied!: (refs: (string | null)[]) => void
    vi.mocked(libraryPictures).mockImplementationOnce(
      () => new Promise((resolve) => (copied = resolve)),
    )
    draft.setPhotos([{ id: "a", src: "asset://a", path: "a.jpg", name: "a" }])
    await act(async () => root.render(<BuilderBar />))
    type(field(), "Easter")
    await act(async () => btn("Build").click())
    expect(btn("Building one presentation").disabled).toBe(true)

    type(field(), "Easter morning")
    pressEnter(field())
    await settle()
    await act(async () => copied(["deck-media/a.jpg"]))
    await settle()

    expect(startJob).toHaveBeenCalledTimes(1)
    expect(startJob).toHaveBeenCalledWith(
      expect.objectContaining({
        brief: "Easter",
        pictures: [{ id: "Y1", src: "deck-media/a.jpg" }],
      }),
    )
    const job = vi.mocked(startJob).mock.calls[0][0]
    if (job.kind !== "builder") throw new Error("Expected a Builder job")
    await act(async () => job.onSaved?.())
    expect(field().value).toBe("Easter morning")
  })

  it("builds on Enter in the field, and not on an empty one", async () => {
    await act(async () => root.render(<BuilderBar />))
    pressEnter(field())
    await settle()
    expect(startJob).not.toHaveBeenCalled()

    type(field(), "Youth night notices")
    pressEnter(field())
    await settle()
    expect(startJob).toHaveBeenCalledWith(expect.objectContaining({ brief: "Youth night notices" }))
  })

  it.each([
    ["Collage", "collage"],
    ["Modern Minimal", "minimal"],
    ["Cinematic", "cinematic"],
    ["Dark Luxury", "luxury"],
    ["Editorial", "editorial"],
    ["Abstract Gradient", "gradient"],
    ["Nature Photography", "nature"],
    ["Modern Worship", "worship"],
    ["Kids Ministry", "kids"],
  ])("shares %s and the slide count between the first deck and the grid", async (name, kit) => {
    await act(async () => root.render(<Composer onStartBlank={vi.fn()} onImport={vi.fn()} />))
    openMenu(btn("Style: Auto"))
    await act(async () => menuItem(name)!.click())
    openMenu(btn("Slides: Auto"))
    await act(async () => menuItem("6")!.click())
    await act(async () => root.render(<BuilderBar />))
    expect(btn(`Style: ${name}`)).toBeTruthy()
    type(field(), "Sunday")
    await act(async () => btn("Build").click())
    expect(startJob).toHaveBeenCalledWith(expect.objectContaining({ kit, slides: 6 }))
    openMenu(btn(`Style: ${name}`))
    await act(async () => menuItem("Auto")!.click())
    await act(async () => btn("Build").click())
    expect(vi.mocked(startJob).mock.calls.at(-1)![0]).not.toHaveProperty("kit")
  })

  it("grows a row per line of the brief, up to four", async () => {
    await act(async () => root.render(<BuilderBar />))
    expect(field().rows).toBe(1)
    await act(async () => draft.setBrief("Easter\nmorning"))
    expect(field().rows).toBe(2)
    await act(async () => draft.setBrief("a\nb\nc\nd\ne\nf"))
    expect(field().rows).toBe(4)
  })

  it("leaves Auto out of the spec", async () => {
    await act(async () => root.render(<BuilderBar />))
    type(field(), "Psalm 23")
    await act(async () => btn("Build").click())
    expect(vi.mocked(startJob).mock.calls[0]![0]).not.toHaveProperty("slides")
  })

  it("lets the Slides menu go back to Auto", async () => {
    await act(async () => root.render(<BuilderBar />))
    draft.setSlides(12)
    await settle()
    openMenu(btn("Slides: 12"))
    expect(menuItem("12")!.getAttribute("aria-checked")).toBe("true")
    await act(async () => menuItem("Auto")!.click())
    expect(useDraft.getState().slides).toBeNull()
  })

  it("ticks the picked style in the Style menu, and no other", async () => {
    await act(async () => root.render(<BuilderBar />))
    const ticked = () =>
      [...document.querySelectorAll('[role="menuitemradio"][aria-checked="true"]')].map(
        (el) => el.textContent,
      )
    openMenu(btn("Style: Auto"))
    expect(ticked()).toEqual(["Auto"])
    await act(async () => menuItem("Collage")!.click())
    openMenu(btn("Style: Collage"))
    expect(ticked()).toEqual(["Collage"])
  })

  it("shows removable chips only when something is attached", async () => {
    await act(async () => root.render(<BuilderBar />))
    await act(async () => {
      draft.setNotes({ path: "/tmp/n.docx", name: "Sunday notes.docx" })
      draft.setPhotos([
        { id: "a", src: "a.jpg", path: "a.jpg", name: "a" },
        { id: "b", src: "b.jpg", path: "b.jpg", name: "b" },
      ])
    })
    expect(host.textContent).toContain("2 photos")
    expect(host.textContent).toContain("Sunday notes.docx")
    // Notes alone are enough to build.
    expect(btn("Build").disabled).toBe(false)

    await act(async () => btn("Remove the photos").click())
    expect(host.textContent).not.toContain("2 photos")
    await act(async () => btn("Remove the notes").click())
    expect(host.textContent).not.toContain("Sunday notes.docx")
    expect(btn("Build").disabled).toBe(true)
  })

  it("sends the notes path and numbered pictures, and leaves out a photo Hark couldn't keep", async () => {
    await act(async () => root.render(<BuilderBar />))
    draft.setNotes({ path: "/tmp/n.docx", name: "n.docx" })
    draft.setPhotos([
      { id: "a", src: "asset://a", path: "a.jpg", name: "a" },
      { id: "b", src: "asset://b", path: "bad.jpg", name: "b" },
      { id: "c", src: "asset://c", path: "c.jpg", name: "c" },
    ])
    await settle()
    await act(async () => btn("Build").click())
    await settle()
    expect(startJob).toHaveBeenCalledWith({
      onSaved: expect.any(Function),
      kind: "builder",
      brief: "",
      pictures: [
        { id: "Y1", src: "deck-media/a.jpg" },
        { id: "Y3", src: "deck-media/c.jpg" },
      ],
      notes: "/tmp/n.docx",
    })
  })

  it("builds from a Markdown file picked in the attach menu without typing a brief", async () => {
    vi.mocked(open).mockResolvedValueOnce("/home/me/Notes/Psalm 23.md")
    await act(async () => root.render(<BuilderBar />))
    openMenu(btn("Attach photos or notes"))
    await act(async () => menuItem("Notes (Word, PDF, text or Markdown)")!.click())
    await settle()
    expect(useDraft.getState().notes).toEqual({
      path: "/home/me/Notes/Psalm 23.md",
      name: "Psalm 23.md",
    })
    expect(host.textContent).toContain("Psalm 23.md")
    await act(async () => btn("Build").click())
    expect(startJob).toHaveBeenCalledWith({
      onSaved: expect.any(Function),
      kind: "builder",
      brief: "",
      pictures: [],
      notes: "/home/me/Notes/Psalm 23.md",
    })
  })

  it("picks photos from Your photos", async () => {
    useMediaStore.setState({
      items: [
        {
          id: "m1",
          kind: "image",
          name: "Cross",
          src: "asset://cross",
          path: "/lib/media/cross.jpg",
        },
        { id: "m2", kind: "image", name: "Hill", src: "asset://hill", path: "/lib/media/hill.jpg" },
      ] as never,
    })
    await act(async () => root.render(<BuilderBar />))
    openMenu(btn("Attach photos or notes"))
    await act(async () => menuItem("Photos from Your photos")!.click())
    await settle()
    expect(document.body.textContent).toContain("Your photos")
    const cross = document.querySelector<HTMLButtonElement>('button[title="Cross"]')!
    await act(async () => cross.click())
    expect(cross.getAttribute("aria-pressed")).toBe("true")
    await act(async () => btn("Use 1 photo").click())
    expect(useDraft.getState().photos.map((p) => [p.id, p.path])).toEqual([
      ["m1", "/lib/media/cross.jpg"],
    ])
    expect(host.textContent).toContain("1 photo")
  })

  it("says why a photo can't be picked once the most are, and takes it after one is let go", async () => {
    useMediaStore.setState({
      items: Array.from({ length: MAX_PHOTOS + 1 }, (_, i) => ({
        id: `m${i}`,
        kind: "image",
        name: `Photo ${i}`,
        src: `asset://${i}`,
        path: `/lib/media/${i}.jpg`,
      })) as never,
    })
    await act(async () => root.render(<BuilderBar />))
    openMenu(btn("Attach photos or notes"))
    await act(async () => menuItem("Photos from Your photos")!.click())
    await settle()
    const photo = (i: number) =>
      document.querySelector<HTMLButtonElement>(`button[title="Photo ${i}"]`)!
    const on = (i: number) => photo(i).getAttribute("aria-pressed") === "true"
    for (let i = 0; i < MAX_PHOTOS; i++) await act(async () => photo(i).click())
    expect(on(MAX_PHOTOS - 1)).toBe(true)
    expect(island.get().notice).toBeNull()

    await act(async () => photo(MAX_PHOTOS).click())
    expect(on(MAX_PHOTOS)).toBe(false)
    expect(island.get().notice).toMatchObject({
      title: "Hark Builder can use up to 12 photos",
      detail: "Take one out, then pick this one.",
    })

    await act(async () => photo(0).click())
    expect(island.get().notice).toBeNull()
    await act(async () => photo(MAX_PHOTOS).click())
    expect(on(MAX_PHOTOS)).toBe(true)
    expect(island.get().notice).toBeNull()
  })

  it("says Building one presentation and can't be pressed while a job runs", async () => {
    await act(async () => root.render(<BuilderBar />))
    type(field(), "Easter welcome")
    await act(async () => useJobStore.setState({ phase: "running", kind: "builder", title: "x" }))
    const b = btn("Building one presentation")
    expect(b.disabled).toBe(true)
    expect(btn("Build")).toBeUndefined()
    // Enter does nothing either, and the words stay.
    pressEnter(field())
    await settle()
    expect(startJob).not.toHaveBeenCalled()
    expect(field().value).toBe("Easter welcome")
  })

  it("keeps the words when a job couldn't start", async () => {
    vi.mocked(startJob).mockReturnValueOnce(null)
    await act(async () => root.render(<BuilderBar />))
    type(field(), "Easter welcome")
    await act(async () => btn("Build").click())
    await settle()
    expect(field().value).toBe("Easter welcome")
  })
})

describe("BuilderBar without the service", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("says it needs the internet when offline, and can't build", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
    draft.setBrief("Easter welcome")
    await act(async () => root.render(<BuilderBar />))
    expect(host.querySelector('[role="status"]')!.textContent).toBe(
      "Hark Builder needs the internet",
    )
    expect(field()).toBeNull()
    expect(btn("Build").disabled).toBe(true)
    expect(btn("Slides: Auto").disabled).toBe(true)
    await act(async () => btn("Build").click())
    expect(startJob).not.toHaveBeenCalled()
  })

  it("blocks a first build offline and preserves notes when the connection returns", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
    draft.setNotes({ path: "/tmp/n.md", name: "n.md" })
    await act(async () => root.render(<Composer onStartBlank={vi.fn()} onImport={vi.fn()} />))
    expect(btn("Build").disabled).toBe(true)
    expect(host.querySelector('[role="status"]')).toBeTruthy()
    online.mockReturnValue(true)
    await act(async () => void window.dispatchEvent(new Event("online")))
    expect(btn("Build").disabled).toBe(false)
    expect(useDraft.getState().notes?.name).toBe("n.md")
  })

  it("comes back when the connection does", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
    await act(async () => root.render(<BuilderBar />))
    expect(field()).toBeNull()
    online.mockReturnValue(true)
    await act(async () => void window.dispatchEvent(new Event("online")))
    expect(field()).toBeTruthy()
  })
})

describe("Composer (the empty view)", () => {
  const props = { onStartBlank: vi.fn(), onImport: vi.fn() }
  beforeEach(() => {
    props.onStartBlank.mockClear()
    props.onImport.mockClear()
  })

  it("has the big field, Try chips, both Add buttons, the online line and Build", async () => {
    await act(async () => root.render(<Composer {...props} />))
    expect(host.querySelector("textarea")).toBeTruthy()
    for (const t of ["Easter welcome", "Sermon on Psalm 23", "Youth night notices"]) {
      expect(btn(t)).toBeTruthy()
    }
    expect(btn("Add photos")).toBeTruthy()
    expect(btn("Add notes")).toBeTruthy()
    expect(host.textContent).toContain("Your notes and photos are sent online to build the deck")
    expect(btn("Build").disabled).toBe(true)
  })

  it("fills the brief from a Try chip, then builds it", async () => {
    await act(async () => root.render(<Composer {...props} />))
    await act(async () => btn("Sermon on Psalm 23").click())
    expect(host.querySelector("textarea")!.value).toBe("Sermon on Psalm 23")
    await act(async () => btn("Build").click())
    expect(startJob).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "builder", brief: "Sermon on Psalm 23" }),
    )
  })

  it("builds on Enter and keeps Shift+Enter for a new line", async () => {
    await act(async () => root.render(<Composer {...props} />))
    const area = host.querySelector("textarea")!
    type(area, "Harvest")
    pressEnter(area, true)
    await settle()
    expect(startJob).not.toHaveBeenCalled()
    pressEnter(area)
    await settle()
    expect(startJob).toHaveBeenCalledTimes(1)
  })

  it("has Start blank and Import a deck tiles, with a neutral border on Start blank", async () => {
    await act(async () => root.render(<Composer {...props} />))
    const blank = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith("Start blank"),
    )!
    const imp = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith("Import a deck"),
    )!
    expect(blank.className).toContain("border-field-edge")
    expect(blank.className).not.toContain("border-action")
    await act(async () => blank.click())
    await act(async () => imp.click())
    expect(props.onStartBlank).toHaveBeenCalledTimes(1)
    expect(props.onImport).toHaveBeenCalledTimes(1)
  })

  it("never says Claude to the operator", async () => {
    await act(async () => root.render(<Composer {...props} />))
    expect(host.textContent).not.toMatch(/claude/i)
  })
})
