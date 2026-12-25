// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const result = { slug: "new", name: "New", imported: 10, skipped: 2, errors: [] as string[] }

const { invoke, open } = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open }))

import { island } from "@/engine/island"
import { ManageHymnalsDialog } from "./manage-hymnals-dialog"
import { useSettingsStore } from "@/stores/settings-store"
import { useSongStore } from "@/stores/song-store"

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

describe("hymnal import notice", () => {
  let root: Root

  beforeEach(async () => {
    invoke.mockReset()
    open.mockReset().mockResolvedValue("/hymns.json")
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "import_hark_hymnal" ? result : cmd === "list_hymnals" ? [] : null),
    )
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    island.reset()
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<ManageHymnalsDialog open onOpenChange={() => {}} />))
    await settle()
  })

  afterEach(() => {
    act(() => root.unmount())
  })

  async function press(label: string) {
    const button = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(label),
    )!
    await act(async () => button.click())
    await settle()
  }
  const importJson = () => press("Hark JSON")

  it.each([
    ["Hark JSON", "file"],
    ["OpenLyrics", "file"],
    ["Text folder", "folder"],
  ])("says so when the picker behind %s doesn't open", async (label, what) => {
    open.mockRejectedValue("no portal")
    await press(label)
    expect(island.get().errors).toMatchObject([
      { title: `Hark couldn't open the ${what} picker`, detail: "no portal" },
    ])
    expect(invoke.mock.calls.filter(([cmd]) => String(cmd).startsWith("import"))).toEqual([])
  })

  it("posts one warning that counts the skipped songs and quotes the first reason", async () => {
    result.errors = ["Row 4: no title", "Row 9: no lyrics"]
    await importJson()

    expect(island.get().notice).toMatchObject({
      tone: "warn",
      title: 'Imported 10 songs into "New", 2 skipped',
      detail: "Row 4: no title (+1 more)",
    })
    expect(island.get().alarm).toContain("Row 4: no title")
  })

  it("counts every skipped song, though only the first twenty reasons come back", async () => {
    result.skipped = 35
    result.errors = Array.from({ length: 20 }, (_, i) => `Row ${i + 1}: no lyrics`)
    await importJson()
    result.skipped = 2

    expect(island.get().notice).toMatchObject({
      title: 'Imported 10 songs into "New", 35 skipped',
      detail: "Row 1: no lyrics (+34 more)",
    })
  })

  it("shows only the last failure, and takes it down once an import works", async () => {
    result.errors = []
    const works = invoke.getMockImplementation()!
    const fails = (why: string) =>
      invoke.mockImplementation((cmd: string) =>
        cmd === "import_hark_hymnal" ? Promise.reject(why) : works(cmd),
      )
    fails("That isn't a hymnal Hark can open.")
    await importJson()
    fails("It has no songs Hark can read.")
    await importJson()
    expect(island.get().errors).toMatchObject([
      { title: "Couldn't import that hymnal", detail: "It has no songs Hark can read." },
    ])

    invoke.mockImplementation(works)
    await importJson()
    expect(island.get().errors).toEqual([])
    expect(island.get().notice).toMatchObject({ tone: "success" })
  })

  it("takes the last failure down once another file is picked and being named", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "import_hark_hymnal" ? Promise.reject("It may be damaged.") : Promise.resolve([]),
    )
    await importJson()
    expect(island.get().errors).toHaveLength(1)

    await press("OpenLyrics")
    expect(document.body.textContent).toContain("Hymnal name")
    expect(island.get().errors).toEqual([])
  })

  it("says it worked when nothing went wrong", async () => {
    result.errors = []
    await importJson()

    expect(island.get().notice).toMatchObject({ tone: "success" })
    expect(island.get().alarm).toBe("")
  })

  it("chooses the hymnal's own entry when the import is another language of it", async () => {
    const h = (slug: string, family: string | null) => ({
      slug,
      name: slug,
      language: "en",
      family,
      songCount: 1,
    })
    const list = [h("sda", null), h("pcg", "pcg"), h("new", "pcg")]
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "import_hark_hymnal" ? result : cmd === "list_hymnals" ? list : []),
    )
    useSettingsStore.setState({ hymnalsOff: [] })
    useSongStore.setState({ selectedHymnal: "sda" })
    await importJson()

    // The chooser has one entry for both languages, under the first of them.
    expect(useSongStore.getState().selectedHymnal).toBe("pcg")
    expect(invoke).toHaveBeenLastCalledWith(
      "list_songs",
      expect.objectContaining({ hymnal: "pcg" }),
    )

    // One on its own is chosen by its own name.
    list[2] = h("new", null)
    await importJson()
    expect(useSongStore.getState().selectedHymnal).toBe("new")
  })

  it("loads the hymnal list once when it opens, and not again when it re-renders", async () => {
    const lists = () => invoke.mock.calls.filter(([cmd]) => cmd === "list_hymnals").length
    expect(lists()).toBe(1)

    await act(async () => root.render(<ManageHymnalsDialog open onOpenChange={() => {}} />))
    await settle()
    expect(lists()).toBe(1)

    await act(async () => root.render(<ManageHymnalsDialog open={false} onOpenChange={() => {}} />))
    await act(async () => root.render(<ManageHymnalsDialog open onOpenChange={() => {}} />))
    await settle()
    expect(lists()).toBe(2)
  })
})

describe("turning hymnals off and on", () => {
  let root: Root
  const onOpenChange = vi.fn()
  const hymnal = (slug: string, name: string, builtin = true) => ({
    slug,
    name,
    language: "en",
    family: null,
    builtin,
    sortOrder: 0,
    songCount: 3,
  })
  const HYMNALS = [
    hymnal("sda", "SDA Hymnal"),
    hymnal("popular", "Popular Hymns"),
    hymnal("mine", "My Songs", false),
  ]

  beforeEach(async () => {
    invoke.mockReset()
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "list_hymnals" ? HYMNALS : cmd.endsWith("_songs") ? [] : null),
    )
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    island.reset()
    useSettingsStore.setState({ hymnalsOff: [], numberHymnal: "sda" })
    useSongStore.setState({ hymnals: [], selectedHymnal: null, query: "" })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    onOpenChange.mockReset()
    open.mockReset().mockResolvedValue("/hymns.zip")
    await act(async () => root.render(<ManageHymnalsDialog open onOpenChange={onOpenChange} />))
    await settle()
  })

  afterEach(() => {
    act(() => root.unmount())
  })

  const toggle = (name: string) =>
    document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="Use ${name}"]`)!
  const row = (name: string) => toggle(name).closest("[data-hymnal]")!
  async function flip(name: string) {
    await act(async () => toggle(name).click())
    await settle()
  }

  it("gives every hymnal a switch, built-in and added alike, on to start with", () => {
    for (const name of ["SDA Hymnal", "Popular Hymns", "My Songs"]) {
      expect(toggle(name).getAttribute("aria-checked")).toBe("true")
    }
  })

  it("turning a hymnal off keeps it in the list, dimmed, and tells Rust", async () => {
    await flip("Popular Hymns")

    expect(toggle("Popular Hymns").getAttribute("aria-checked")).toBe("false")
    expect(row("Popular Hymns").textContent).toContain("Off")
    expect(row("Popular Hymns").querySelector(".opacity-50")!.textContent).toContain("Popular")
    expect(row("SDA Hymnal").querySelector(".opacity-50")).toBeNull()
    expect(useSettingsStore.getState().hymnalsOff).toEqual(["popular"])
    expect(invoke).toHaveBeenCalledWith("set_hymnals_off", { slugs: ["popular"] })
  })

  it("turning one back on brings it back", async () => {
    await flip("Popular Hymns")
    await flip("Popular Hymns")

    expect(toggle("Popular Hymns").getAttribute("aria-checked")).toBe("true")
    expect(useSettingsStore.getState().hymnalsOff).toEqual([])
  })

  it("shows which hymnal hymn numbers go to", () => {
    expect(row("SDA Hymnal").textContent).toContain("Hymn numbers")
    expect(row("Popular Hymns").textContent).not.toContain("Hymn numbers")
  })

  it("with the number hymnal off, says where numbers go now, and back again", async () => {
    await flip("SDA Hymnal")
    expect(island.get().notice).toMatchObject({ title: "Hymn numbers now go to Popular Hymns" })
    expect(row("Popular Hymns").textContent).toContain("Hymn numbers")
    expect(row("SDA Hymnal").textContent).not.toContain("Hymn numbers")

    await flip("SDA Hymnal")
    expect(island.get().notice).toMatchObject({ title: "Hymn numbers go to SDA Hymnal again" })
  })

  it("with every hymnal off, says Hark won't hear any", async () => {
    await flip("SDA Hymnal")
    await flip("Popular Hymns")
    await flip("My Songs")
    expect(island.get().notice).toMatchObject({ title: "Every hymnal is off" })
  })

  it("says in plain words that a hymnal couldn't be deleted, with the reason under it", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "delete_hymnal"
        ? Promise.reject("database is locked")
        : Promise.resolve(cmd === "list_hymnals" ? HYMNALS : cmd.endsWith("_songs") ? [] : null),
    )
    const bin = row("My Songs").querySelector<HTMLButtonElement>('[title="Delete hymnal"]')!
    await act(async () => bin.click())
    const remove = [...document.querySelectorAll("button")].find((b) => b.textContent === "Remove")!
    await act(async () => remove.click())
    await settle()
    expect(island.get().errors).toMatchObject([
      { title: `Couldn't delete "My Songs"`, detail: "database is locked" },
    ])
  })

  it("when Rust can't take the change, puts the switch back and says so", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "set_hymnals_off"
        ? Promise.reject(new Error("bridge down"))
        : Promise.resolve(cmd === "list_hymnals" ? HYMNALS : cmd.endsWith("_songs") ? [] : null),
    )
    await flip("SDA Hymnal")

    expect(toggle("SDA Hymnal").getAttribute("aria-checked")).toBe("true")
    expect(useSettingsStore.getState().hymnalsOff).toEqual([])
    expect(island.get().errors.map((n) => n.title)).toEqual(["Couldn't turn SDA Hymnal off"])
    expect(row("SDA Hymnal").textContent).toContain("Hymn numbers")
  })

  it("moves the song list off a hymnal that is turned off and searches again", async () => {
    useSongStore.setState({ selectedHymnal: "popular" })
    invoke.mockClear()
    await flip("Popular Hymns")

    expect(useSongStore.getState().selectedHymnal).toBe("sda")
    expect(invoke).toHaveBeenCalledWith("list_songs", expect.objectContaining({ hymnal: "sda" }))
  })

  const bin = (name: string) =>
    row(name).querySelector<HTMLButtonElement>('[title="Delete hymnal"]')!
  const question = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
  const answer = (text: string) =>
    act(async () =>
      [...question()!.querySelectorAll("button")].find((b) => b.textContent === text)!.click(),
    )

  it("asks before deleting a hymnal, so a double click on the bin deletes nothing", async () => {
    await act(async () => bin("My Songs").click())
    // The second press lands on whatever is there by then, which can be the
    // question's own Remove.
    const second = () => new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 })
    await act(async () => void row("My Songs").querySelectorAll("button")[1]!.click())
    await act(async () => {
      const remove = [...question()!.querySelectorAll("button")].at(-1)!
      remove.dispatchEvent(second())
    })
    await settle()
    expect(invoke).not.toHaveBeenCalledWith("delete_hymnal", expect.anything())
    expect(question()!.textContent).toContain("Remove My Songs from the library?")
    expect(question()!.textContent).toContain("3 songs")
    expect(document.activeElement!.textContent).toBe("Keep it")

    await answer("Keep it")
    await settle()
    expect(question()).toBeNull()
    expect(document.activeElement).toBe(bin("My Songs"))
    expect(invoke).not.toHaveBeenCalledWith("delete_hymnal", expect.anything())
  })

  it("deleting a hymnal that is off forgets it was off", async () => {
    await flip("My Songs")
    await act(async () => bin("My Songs").click())
    await answer("Remove")
    await settle()

    expect(invoke).toHaveBeenCalledWith("delete_hymnal", { slug: "mine" })
    expect(useSettingsStore.getState().hymnalsOff).toEqual([])
    // The bin goes with its row, so focus waits on the dialog.
    expect(document.activeElement!.getAttribute("role")).toBe("dialog")
  })

  const esc = () =>
    act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      )
    })

  it("takes a deleted hymnal's songs out of a search through every hymnal", async () => {
    useSongStore.setState({ selectedHymnal: null, query: "grace" })
    await act(async () => bin("My Songs").click())
    const remove = [...document.querySelectorAll("button")].find((b) => b.textContent === "Remove")!
    invoke.mockClear()
    await act(async () => remove.click())
    await settle()
    expect(invoke).toHaveBeenLastCalledWith(
      "search_songs",
      expect.objectContaining({ query: "grace", hymnal: null }),
    )
    expect(useSongStore.getState().query).toBe("grace")
  })

  it("Esc leaves a rename and keeps the dialog open, then closes it", async () => {
    await act(async () =>
      row("My Songs").querySelector<HTMLButtonElement>('[title="Rename"]')!.click(),
    )
    expect(document.activeElement).toBe(row("My Songs").querySelector("input"))

    await esc()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(row("My Songs").querySelector("input")).toBeNull()
    expect(row("My Songs").textContent).toContain("My Songs")
    expect(invoke).not.toHaveBeenCalledWith("rename_hymnal", expect.anything())

    await esc()
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
  })

  describe("a new name for a hymnal", () => {
    const titled = (title: string) =>
      row("My Songs").querySelector<HTMLButtonElement>(`[title="${title}"]`)!
    /** Press a button as a pointer does: focus leaves the field first, unless the button keeps it. */
    const press = async (title: string) => {
      const button = titled(title)
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
      await act(async () => void button.dispatchEvent(down))
      if (!down.defaultPrevented) await act(async () => button.focus())
      if (button.isConnected) await act(async () => button.click())
    }
    const typeName = async (name: string) => {
      await act(async () => titled("Rename").click())
      const field = row("My Songs").querySelector("input")!
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      await act(async () => {
        set.call(field, name)
        field.dispatchEvent(new Event("input", { bubbles: true }))
      })
      return field
    }

    it("is saved by Confirm", async () => {
      await typeName("Youth songs")
      await press("Confirm rename")
      expect(row("My Songs").querySelector("input")).toBeNull()
      expect(invoke.mock.calls.filter(([cmd]) => cmd === "rename_hymnal")).toEqual([
        ["rename_hymnal", { slug: "mine", name: "Youth songs" }],
      ])
    })

    it("is dropped by Cancel", async () => {
      await typeName("Youth songs")
      await press("Cancel")
      expect(row("My Songs").querySelector("input")).toBeNull()
      expect(invoke).not.toHaveBeenCalledWith("rename_hymnal", expect.anything())
    })

    it("shows beside the songs found when every hymnal is searched", async () => {
      useSongStore.setState({ selectedHymnal: null, query: "grace" })
      await typeName("Youth songs")
      invoke.mockClear()
      await press("Confirm rename")
      await settle()
      expect(invoke).toHaveBeenLastCalledWith(
        "search_songs",
        expect.objectContaining({ query: "grace", hymnal: null }),
      )
    })

    it("is saved when the operator clicks somewhere else, as a deck's is", async () => {
      const field = await typeName("Youth songs")
      await act(async () => field.blur())
      expect(row("My Songs").querySelector("input")).toBeNull()
      expect(invoke).toHaveBeenCalledWith("rename_hymnal", { slug: "mine", name: "Youth songs" })
    })
  })

  it("Esc answers no to the question and keeps the dialog open", async () => {
    await act(async () => bin("My Songs").click())
    await esc()
    await settle()
    expect(question()).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalledWith("delete_hymnal", expect.anything())
  })

  it("imports under the name typed on Enter, and waits for a name when there is none", async () => {
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!
    const imports = () => invoke.mock.calls.filter(([cmd]) => cmd === "import_openlyrics")
    await act(async () => button("OpenLyrics").click())
    await settle()
    const field = document.activeElement as HTMLInputElement
    const name = async (value: string) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      await act(async () => {
        set.call(field, value)
        field.dispatchEvent(new Event("input", { bubbles: true }))
      })
      const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      return { enter: () => act(async () => void field.dispatchEvent(enter)) }
    }
    const confirm = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Import",
    )!

    const blank = await name("  ")
    expect(confirm.disabled).toBe(true)
    await blank.enter()
    expect(imports()).toEqual([])

    const typed = await name(" Youth hymns ")
    expect(confirm.disabled).toBe(false)
    await typed.enter()
    await settle()
    expect(imports()).toEqual([
      ["import_openlyrics", expect.objectContaining({ name: "Youth hymns" })],
    ])
    expect(document.body.textContent).not.toContain("Hymnal name")
  })

  it("Esc leaves the name asked for before an import and keeps the dialog open", async () => {
    const zip = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("OpenLyrics"),
    )!
    await act(async () => zip.click())
    await settle()
    expect((document.activeElement as HTMLInputElement).value).toBe("Hymns")

    await esc()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain("Hymnal name")
    expect(invoke.mock.calls.filter(([cmd]) => String(cmd).startsWith("import"))).toEqual([])
  })
})
