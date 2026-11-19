// @vitest-environment jsdom
import { Activity, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Book, Translation, Verse } from "@/types"

const john: Book = {
  id: 43,
  translation_id: 1,
  book_number: 43,
  name: "John",
  abbreviation: "Jn",
  testament: "NT",
}

function chapter(n: number, translation = 1): Verse[] {
  return Array.from({ length: 20 }, (_, i) => ({
    id: translation * 10000 + n * 100 + i + 1,
    translation_id: translation,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "Jn",
    chapter: n,
    verse: i + 1,
    text: `verse ${i + 1}`,
  }))
}

const translations: Translation[] = [1, 2].map((id) => ({
  id,
  abbreviation: `T${id}`,
  title: `Translation ${id}`,
  language: "en",
  is_copyrighted: false,
  is_downloaded: true,
}))

// Chapter requests, and a gate that holds them back while a test needs them
// in flight. With `queue` set, each request waits until the test answers it.
const { asked, gate } = vi.hoisted(() => ({
  asked: [] as number[],
  gate: {
    held: null as null | Promise<void>,
    queue: null as null | { name: string; answer: () => void }[],
  },
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args?: { chapter: number; translationId: number }) => {
    if (cmd === "list_books") return [john]
    if (cmd === "get_chapter") {
      asked.push(args!.chapter)
      await gate.held
      const queue = gate.queue
      if (queue) {
        await new Promise<void>((answer) =>
          queue.push({ name: `t${args!.translationId} ${args!.chapter}`, answer }),
        )
      }
      return chapter(args!.chapter, args!.translationId)
    }
    if (cmd === "list_translations") return translations
    return null
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { startBible } from "@/engine/bible"
import { useBibleStore } from "@/stores/bible-store"
import { scheduleActions, useBroadcastStore, useScheduleStore } from "@/stores"
import { SearchPanel } from "./search-panel"

// Let chapter loads finish, then wait out the frame the panel scrolls and
// takes focus in. A frame asked for earlier runs before this one, so the
// wait does not depend on how fast the machine is.
const settle = async () => {
  await act(() => new Promise<void>((r) => setTimeout(r, 0)))
  await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
}

describe("Bible panel navigation", () => {
  let root: Root
  let field: HTMLInputElement
  let stop: () => void

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
      landed: null,
    })
    document.body.innerHTML = ""
    field = document.body.appendChild(document.createElement("input"))
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SearchPanel />))
    stop = startBible()
    await settle()
    field.focus()
  })

  afterEach(() => {
    stop()
    act(() => root.unmount())
  })

  it("leaves focus in the field the operator is typing in when a detection lands", async () => {
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16, cue: false }),
    )
    await settle()

    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(document.activeElement).toBe(field)
  })

  it("keeps focus in the field when the operator's own navigation lands late", async () => {
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 1 }),
    )
    await settle()

    expect(useBibleStore.getState().selectedVerse?.verse).toBe(1)
    expect(document.activeElement).toBe(field)
  })

  // jsdom has no layout, so this checks what lets the row wrap at 1024x600.
  it("lets the tabs and the reference field wrap in a narrow piece rather than clip", () => {
    const book = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Book search",
    )!
    const tabs = book.parentElement!
    const row = tabs.parentElement!
    const fields = tabs.nextElementSibling!
    expect(row.classList).toContain("flex-wrap")
    expect(tabs.classList).toContain("flex-wrap")
    // The field asks for a usable width and goes to its own line when it can
    // not have it. It can still shrink, so it never pushes the picker out.
    expect(fields.querySelector('[role="combobox"]')).not.toBeNull()
    expect(fields.classList).toContain("basis-56")
    expect(fields.classList).toContain("min-w-0")
    expect(fields.classList).not.toContain("min-w-56")
    // In a piece under 16 rem, such as a two-column Search at 1024x600, the
    // picker goes under the field. The row is what the query measures.
    expect(row.classList).toContain("@container")
    expect(fields.classList).toContain("@max-3xs:flex-col")
  })

  it("takes focus when the operator navigates from outside a field", async () => {
    field.blur()
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
    )
    await settle()

    expect(document.activeElement?.getAttribute("data-slot")).toBe("search-panel")
  })
})

describe("a translation that loads while Search is off the desk", () => {
  let root: Root
  let stop: () => void
  const show = (on: boolean) =>
    act(() =>
      root.render(
        <Activity mode={on ? "visible" : "hidden"}>
          <SearchPanel />
        </Activity>,
      ),
    )
  const cuedReference = () => {
    const cued = useScheduleStore.getState().cuedItem
    return cued?.kind === "scripture"
      ? `${cued.reference} t${cued.verses[0]!.translation_id}`
      : null
  }

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
      landed: null,
    })
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
    useBroadcastStore.setState({ preview: null })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await show(true)
    stop = startBible()
    await settle()
    // The operator picks John 3:16, which cues it.
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
    )
    await settle()
    expect(cuedReference()).toBe("John 3:16 t1")
  })

  afterEach(() => {
    stop()
    act(() => root.unmount())
  })

  it("leaves a newer Preview cue alone when Search comes back", async () => {
    await show(false)
    act(() => scheduleActions.cueVerse(chapter(4)[0]!, "John 4:1"))
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    await show(true)
    await settle()

    expect(cuedReference()).toBe("John 4:1 t1")
    // The selection still follows the new translation.
    expect(useBibleStore.getState().selectedVerse?.id).toBe(20316)
  })

  it("cues the new wording when Preview still holds the verse", async () => {
    await show(false)
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    await show(true)
    await settle()

    expect(cuedReference()).toBe("John 3:16 t2")
    // The translation picker coming back does not reset the translation.
    expect(useBibleStore.getState().activeTranslationId).toBe(2)
  })
})

describe("a translation picked while a turned chapter loads", () => {
  let root: Root
  let stop: () => void

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
      landed: null,
    })
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SearchPanel />))
    stop = startBible()
    await settle()
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 1, verse: 1, cue: false }),
    )
    await settle()
  })

  afterEach(() => {
    // Answer anything a failed test left waiting, so it can not hold up the next.
    for (const q of gate.queue ?? []) q.answer()
    gate.queue = null
    stop()
    act(() => root.unmount())
  })

  const heading = () => document.querySelector("h3")!.textContent
  const shownChapter = () => {
    const head = useBibleStore.getState().currentChapter[0]!
    return `t${head.translation_id} ${head.chapter}`
  }

  async function turnThenTranslate() {
    const queue: { name: string; answer: () => void }[] = []
    gate.queue = queue
    const next = document.querySelector("h3")!.nextElementSibling!.querySelectorAll("button")[1]!
    act(() => next.click())
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    return queue
  }

  it("loads the turned chapter in the new translation when the replies come in order", async () => {
    expect(shownChapter()).toBe("t1 1")
    const queue = await turnThenTranslate()
    expect(queue.map((q) => q.name)).toEqual(["t1 2", "t2 2"])
    for (const q of queue) q.answer()
    await settle()

    expect(heading()).toBe("John 2")
    expect(shownChapter()).toBe("t2 2")
  })

  it("loads the turned chapter in the new translation when the replies come reversed", async () => {
    const queue = await turnThenTranslate()
    for (const q of [...queue].reverse()) {
      q.answer()
      await settle()
    }

    expect(heading()).toBe("John 2")
    expect(shownChapter()).toBe("t2 2")
  })
})

describe("a hand turn while a navigation to the same chapter loads", () => {
  let root: Root
  let stop: () => void

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
      landed: null,
    })
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SearchPanel />))
    stop = startBible()
    await settle()
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 1, verse: 1, cue: false }),
    )
    await settle()
  })

  afterEach(() => {
    for (const q of gate.queue ?? []) q.answer()
    gate.queue = null
    stop()
    act(() => root.unmount())
  })

  it("does not cue the navigation's verse once the operator turned to its chapter", async () => {
    const queue: { name: string; answer: () => void }[] = []
    gate.queue = queue
    // A detection asks for John 2:16. While it loads, the operator turns
    // from John 1 to John 2 by hand.
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 2, verse: 16 }),
    )
    const next = document.querySelector("h3")!.nextElementSibling!.querySelectorAll("button")[1]!
    act(() => next.click())
    await settle()
    // Both share the one request.
    expect(queue.map((q) => q.name)).toEqual(["t1 2"])
    queue[0]!.answer()
    await settle()

    expect(document.querySelector("h3")!.textContent).toBe("John 2")
    expect(useScheduleStore.getState().cuedItem).toBeNull()
    expect(useBibleStore.getState().selectedVerse?.verse).not.toBe(16)
    expect(useBibleStore.getState().pendingNavigation).toBeNull()
  })
})

describe("the quick box's chapter list", () => {
  let root: Root
  let stop: () => void
  const show = (on: boolean) =>
    act(() =>
      root.render(
        <Activity mode={on ? "visible" : "hidden"}>
          <SearchPanel />
        </Activity>,
      ),
    )

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
      landed: null,
    })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await show(true)
    stop = startBible()
    await settle()
  })

  afterEach(() => {
    gate.held = null
    stop()
    act(() => root.unmount())
  })

  it("asks for a chapter once when Search is hidden and back while it loads", async () => {
    let release = () => {}
    gate.held = new Promise<void>((r) => (release = r))
    asked.length = 0
    const box = document.querySelector<HTMLInputElement>('input[placeholder^="Type:"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        box,
        "John 5:",
      )
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await settle()
    expect(asked).toEqual([5])

    await show(false)
    await show(true)
    await settle()
    release()
    await settle()

    expect(asked).toEqual([5])
    expect(document.body.textContent).toContain("verse 20")
  })
})
