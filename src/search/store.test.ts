// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, fuzzy } = vi.hoisted(() => ({ invoke: vi.fn(), fuzzy: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@/lib/context-search", () => ({ searchContextWithFuse: fuzzy }))

import { answer, BOOKS, GRACE_HIT, verse } from "./fixtures"
import { pickerStep } from "@/lib/bible-reference"
import { answerKey } from "./rows"
import { MEANING_FLOOR, search, TYPE_MS } from "./store"

const asked = (cmd: string) => invoke.mock.calls.filter(([c]) => c === cmd)

/** Everything a late answer sets off has run once this resolves. */
const landed = () => new Promise<void>((r) => setTimeout(r, 0))

beforeEach(() => {
  search.reset()
  invoke.mockReset()
  invoke.mockImplementation(answer)
  fuzzy.mockReset()
  fuzzy.mockResolvedValue([])
})

afterEach(() => vi.useRealTimers())

describe("search store", () => {
  it("looks up hymns and verse words together", async () => {
    search.openFinder({ query: "amazing love" })
    await vi.waitFor(() => expect(search.get().loading).toBe(false))
    expect(asked("find_songs")[0]![1]).toMatchObject({ query: "amazing love", limit: 5 })
    expect(asked("search_verses")[0]![1]).toMatchObject({ query: '"amazing" "love"*' })
    expect(search.get().songs).toEqual([GRACE_HIT])
  })

  it("does not look up verse words for a reference", async () => {
    search.openFinder({ query: "John 3:16" })
    await vi.waitFor(() => expect(search.get().loading).toBe(false))
    expect(asked("search_verses")).toHaveLength(0)
  })

  it("looks for verse words from the third letter, so joy finds verses", async () => {
    const joy = verse(43, 3, 16)
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) =>
      cmd === "search_verses" ? [joy] : answer(cmd, args),
    )
    search.openFinder({ query: "jo" })
    await search.settle()
    expect(asked("search_verses")).toHaveLength(0)
    expect(asked("find_songs")).toHaveLength(1)

    search.setQuery("joy")
    await search.settle()
    expect(search.get().verses).toEqual([joy])
  })

  it("looks only for songs in Songs, and only for verses in the Bible", async () => {
    search.openFinder({ scope: "songs", query: "god so love" })
    await search.settle()
    expect(asked("search_verses")).toHaveLength(0)
    expect(asked("semantic_search")).toHaveLength(0)

    invoke.mockClear()
    search.openFinder({ scope: "bible", query: "god so love" })
    await search.settle()
    expect(asked("search_verses")).toHaveLength(1)
    expect(asked("find_songs")).toHaveLength(0)
  })

  it("looks by meaning from five letters, and only in the Bible scope", async () => {
    for (const [scope, query] of [
      ["bible", "hope"],
      ["all", "mercy"],
    ] as const) {
      search.openFinder({ scope, query })
      await search.settle()
      expect(asked("search_verses")).not.toHaveLength(0)
      expect(asked("semantic_search")).toHaveLength(0)
    }
    search.openFinder({ scope: "bible", query: "mercy" })
    await search.settle()
    expect(asked("semantic_search")).toHaveLength(1)
  })

  it("waits for typing to pause before asking", () => {
    vi.useFakeTimers()
    search.openFinder()
    invoke.mockClear()
    search.setQuery("a")
    search.setQuery("am")
    search.setQuery("ama")
    expect(invoke).not.toHaveBeenCalled()
    vi.advanceTimersByTime(TYPE_MS)
    expect(asked("find_songs")).toHaveLength(1)
    expect(asked("find_songs")[0]![1]).toMatchObject({ query: "ama" })
  })

  it("drops an older answer that lands after a newer one", async () => {
    let slow!: (v: unknown) => void
    invoke.mockImplementationOnce(() => new Promise((r) => (slow = r)))
    search.openFinder({ scope: "songs", query: "zzz" })
    search.openFinder({ scope: "songs", query: "amazing" })
    await vi.waitFor(() => expect(search.get().songs).toEqual([GRACE_HIT]))
    slow([])
    await landed()
    expect(search.get().songs).toEqual([GRACE_HIT])
  })

  it("drops an answer for the old text once the text changes", async () => {
    let slow!: (v: unknown) => void
    invoke.mockImplementationOnce(() => new Promise((r) => (slow = r)))
    search.openFinder({ scope: "songs", query: "amazing" })
    search.setQuery("235")
    expect(search.get().loading).toBe(true)
    slow([GRACE_HIT])
    await landed()
    expect(search.get().songs).toEqual([])
    expect(search.get().loading).toBe(true)
  })

  it.each(["words", "meaning", "likeness"])(
    "drops verses found by %s that land after a newer search has answered",
    async (by) => {
      let land = () => {}
      const late = new Promise<void>((r) => (land = r))
      const hit = { ...verse(43, 3, 17), verse_ref: "", verse_text: "late", similarity: 0.9 }
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
        if (cmd === "search_verses" && by === "words") return late.then(() => [verse(43, 3, 17)])
        if (cmd === "semantic_search" && by === "meaning")
          return late.then(() => ({ hits: [hit], words_failed: false }))
        return answer(cmd, args)
      })
      fuzzy.mockImplementation(() => late.then(() => [hit]))
      search.openFinder({ scope: "bible", query: "lord is my shepard" })
      await landed()
      search.openFinder({ scope: "songs", query: "amazing" })
      await search.settle()
      land()
      await landed()
      expect(search.get()).toMatchObject({ songs: [GRACE_HIT], verses: [], loading: false })
    },
  )

  it("settles at once on the answer for the text in the field", async () => {
    search.openFinder({ scope: "songs", query: "zzz" })
    await search.settle()
    search.setQuery("amazing")
    expect(search.get().loading).toBe(true)
    await search.settle()
    expect(search.get()).toMatchObject({
      loading: false,
      songs: [GRACE_HIT],
      answered: answerKey("songs", "amazing", 1),
    })
  })

  it("tries the fuzzy match only when words and meaning find nothing", async () => {
    search.openFinder({ scope: "bible", query: "god so love" })
    await search.settle()
    expect(search.get().verses).toHaveLength(1)
    expect(fuzzy).not.toHaveBeenCalled()
    fuzzy.mockResolvedValue([
      { ...verse(1, 1, 1), verse_ref: "", verse_text: "shepherd", similarity: 0.6 },
    ])
    search.setQuery("lord is my shepard")
    await search.settle()
    expect(fuzzy).toHaveBeenCalledWith("lord is my shepard", 1, 15)
    expect(search.get().verses.map((v) => v.text)).toEqual(["shepherd"])
  })

  it("adds verses found by meaning after the word hits in the Bible scope", async () => {
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
      cmd === "semantic_search"
        ? {
            hits: [
              { ...verse(43, 3, 16), verse_ref: "", verse_text: "dup", similarity: 1 },
              { ...verse(43, 3, 17), verse_ref: "", verse_text: "meaning", similarity: 0.9 },
            ],
            words_failed: false,
          }
        : answer(cmd, args),
    )
    search.openFinder({ scope: "bible", query: "god so love" })
    await vi.waitFor(() => expect(search.get().loading).toBe(false))
    expect(search.get().verses.map((v) => v.verse)).toEqual([16, 17])
    expect(search.get().verses[1]!.text).toBe("meaning")
  })

  it("flags a failed word search even when meaning hits came back", async () => {
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
      cmd === "semantic_search"
        ? {
            hits: [{ ...verse(43, 3, 17), verse_ref: "", verse_text: "close", similarity: 0.8 }],
            words_failed: true,
          }
        : answer(cmd, args),
    )
    search.openFinder({ scope: "bible", query: "lord is my shepard" })
    await search.settle()
    expect(search.get().verses.map((v) => v.text)).toEqual(["close"])
    expect(search.get().failed).toBe(true)
  })

  it("trusts meaning hits above the floor and skips the fuzzy match", async () => {
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
      cmd === "semantic_search"
        ? {
            hits: [{ ...verse(43, 3, 17), verse_ref: "", verse_text: "close", similarity: 0.8 }],
            words_failed: false,
          }
        : answer(cmd, args),
    )
    search.openFinder({ scope: "bible", query: "lord is my shepard" })
    await search.settle()
    expect(fuzzy).not.toHaveBeenCalled()
    expect(search.get().verses.map((v) => v.text)).toEqual(["close"])
  })

  it("runs the fuzzy match when meaning hits are weak, and puts its hits first", async () => {
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
      cmd === "semantic_search"
        ? {
            hits: [
              { ...verse(1, 1, 2), verse_ref: "", verse_text: "weak", similarity: MEANING_FLOOR },
            ],
            words_failed: false,
          }
        : answer(cmd, args),
    )
    fuzzy.mockResolvedValue([
      { ...verse(1, 1, 1), verse_ref: "", verse_text: "shepherd", similarity: 0.6 },
    ])
    search.openFinder({ scope: "bible", query: "lord is my shepard" })
    await search.settle()
    expect(fuzzy).toHaveBeenCalledWith("lord is my shepard", 1, 15)
    expect(search.get().verses.map((v) => v.text)).toEqual(["shepherd", "weak"])
  })

  it("shows the weak meaning hits while the fuzzy match runs", async () => {
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
      cmd === "semantic_search"
        ? {
            hits: [{ ...verse(1, 1, 2), verse_ref: "", verse_text: "weak", similarity: 0.6 }],
            words_failed: false,
          }
        : answer(cmd, args),
    )
    let release!: () => void
    fuzzy.mockImplementation(
      () =>
        new Promise((r) => {
          release = () => r([{ ...verse(1, 1, 1), verse_ref: "", verse_text: "shepherd" }])
        }),
    )
    search.openFinder({ scope: "bible", query: "lord is my shepard" })
    await vi.waitFor(() => expect(fuzzy).toHaveBeenCalled())
    expect(search.get().verses.map((v) => v.text)).toEqual(["weak"])
    expect(search.get().loading).toBe(true)
    release()
    await search.settle()
    expect(search.get().verses.map((v) => v.text)).toEqual(["shepherd", "weak"])
    expect(search.get().loading).toBe(false)
  })

  it("drops actions on their way and asks again when the Bible changes", async () => {
    const { useBibleStore } = await import("@/stores/bible-store")
    const was = useBibleStore.getState().activeTranslationId
    try {
      search.openFinder({ scope: "bible", query: "god so love" })
      await search.settle()
      const live = search.begin()
      useBibleStore.setState({ activeTranslationId: 9 })
      expect(live()).toBe(false)
      await search.settle()
      expect(asked("search_verses").at(-1)![1]).toMatchObject({ translationId: 9 })
      expect(search.get().answered).toBe(answerKey("bible", "god so love", 9))
      // Once search closes, a switch no longer touches it.
      search.close()
      const after = search.begin()
      useBibleStore.setState({ activeTranslationId: was })
      expect(after()).toBe(true)
    } finally {
      useBibleStore.setState({ activeTranslationId: was })
    }
  })

  it("opens the picker where the last verse was picked", async () => {
    const { useBibleStore } = await import("@/stores/bible-store")
    useBibleStore.setState({ selectedVerse: verse(9, 17, 45) })
    search.openPicker()
    await vi.waitFor(() =>
      expect(search.get()).toMatchObject({ open: "picker", reference: "1 Samuel 17:45" }),
    )
  })

  it("opens the picker at the last verse in the names of the Bible now in use", async () => {
    const { useBibleStore } = await import("@/stores/bible-store")
    const was = useBibleStore.getState().activeTranslationId
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
      cmd === "list_books" && args.translationId === 7
        ? [{ ...BOOKS[3]!, translation_id: 7, name: "Juan", abbreviation: "Jn" }]
        : answer(cmd, args),
    )
    // The verse was picked in the KJV, then the operator moved to translation 7.
    useBibleStore.setState({ selectedVerse: verse(43, 3, 16), activeTranslationId: 7 })
    try {
      search.openPicker()
      await vi.waitFor(() =>
        expect(search.get()).toMatchObject({ open: "picker", reference: "Juan 3:16" }),
      )
    } finally {
      useBibleStore.setState({ activeTranslationId: was })
    }
  })

  it("asks for meaning hits in the Bible now in use", async () => {
    const { useBibleStore } = await import("@/stores/bible-store")
    const was = useBibleStore.getState().activeTranslationId
    useBibleStore.setState({ activeTranslationId: 7 })
    try {
      search.openFinder({ scope: "bible", query: "god so love" })
      await search.settle()
      expect(asked("semantic_search")[0]![1]).toMatchObject({ translationId: 7 })
    } finally {
      useBibleStore.setState({ activeTranslationId: was })
    }
  })

  it("lets a picker closed during its rename leave a later action alone", async () => {
    const { useBibleStore } = await import("@/stores/bible-store")
    const was = useBibleStore.getState().activeTranslationId
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "list_books" && args.translationId === 23) {
        await gate
        return BOOKS.map((b) => ({
          ...b,
          translation_id: 23,
          name: b.name === "John" ? "Juan" : b.name,
        }))
      }
      return answer(cmd, args)
    })
    try {
      search.openPicker("John 3:16")
      // A spoken "read in RVR" switches the Bible, then Esc closes the picker.
      useBibleStore.setState({ activeTranslationId: 23 })
      search.close()
      search.openFinder({ query: "Juan 3:16" })
      const live = search.begin()
      release()
      await new Promise((r) => setTimeout(r, 0))
      expect(live()).toBe(true)
      expect(search.get().reference).toBe("John 3:16")
    } finally {
      search.close()
      useBibleStore.setState({ activeTranslationId: was })
    }
  })

  it("waits for the newest rename when a second switch lands while the first loads", async () => {
    const { useBibleStore } = await import("@/stores/bible-store")
    const was = useBibleStore.getState().activeTranslationId
    const gates = new Map<number, () => void>()
    const names = new Map([
      [24, "Juan"],
      [25, "Jean"],
    ])
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      const id = args.translationId as number
      if (cmd === "list_books" && names.has(id)) {
        await new Promise<void>((r) => gates.set(id, r))
        return BOOKS.map((b) => ({
          ...b,
          translation_id: id,
          name: b.name === "John" ? names.get(id)! : b.name,
        }))
      }
      return answer(cmd, args)
    })
    try {
      search.openPicker("John 3:16")
      useBibleStore.setState({ activeTranslationId: 24 })
      let seen: string | undefined
      const named = search.named().then(() => (seen = search.get().reference))
      // A second "read in" lands before the first Bible's names arrive.
      useBibleStore.setState({ activeTranslationId: 25 })
      await vi.waitFor(() => expect(gates.size).toBe(2))
      gates.get(24)!()
      await new Promise((r) => setTimeout(r, 0))
      expect(seen).toBeUndefined()
      gates.get(25)!()
      await named
      expect(seen).toBe("Jean 3:16")
    } finally {
      search.close()
      useBibleStore.setState({ activeTranslationId: was })
    }
  })

  it("still opens the picker when the Bible changes while its books load", async () => {
    const { useBibleStore } = await import("@/stores/bible-store")
    const was = useBibleStore.getState().activeTranslationId
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "list_books" && args.translationId === 21) await gate
      if (cmd === "list_books" && args.translationId === 22)
        return BOOKS.map((b) => ({
          ...b,
          translation_id: 22,
          name: b.name === "John" ? "Juan" : b.name,
        }))
      return answer(cmd, args)
    })
    useBibleStore.setState({ selectedVerse: verse(43, 3, 16), activeTranslationId: 21 })
    try {
      search.openPicker()
      useBibleStore.setState({ activeTranslationId: 22 })
      release()
      await vi.waitFor(() =>
        expect(search.get()).toMatchObject({ open: "picker", reference: "Juan 3:16" }),
      )
    } finally {
      search.close()
      useBibleStore.setState({ activeTranslationId: was })
    }
  })
  describe("a Bible switch mid-reference", () => {
    const TYPED = ["John 3:", "John 3 ", "John 3:16-", "John 1:2-"]

    /** Switch to translation `id`, whose books `name` John, and return the field once renamed. */
    async function switched(typed: string, id: number, name: string) {
      const { useBibleStore } = await import("@/stores/bible-store")
      const was = useBibleStore.getState().activeTranslationId
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
        cmd === "list_books" && args.translationId === id
          ? BOOKS.map((b) => ({
              ...b,
              translation_id: id,
              name: b.book_number === 43 ? name : b.name,
            }))
          : answer(cmd, args),
      )
      try {
        search.openPicker(typed)
        useBibleStore.setState({ activeTranslationId: id })
        await search.named()
        return search.get().reference
      } finally {
        search.close()
        useBibleStore.setState({ activeTranslationId: was })
      }
    }

    it("leaves the field as typed when the book keeps its name", async () => {
      for (const [i, typed] of TYPED.entries()) {
        expect(await switched(typed, 33 + i, "John")).toBe(typed)
      }
    })

    it("swaps only the book name when the book is renamed", async () => {
      for (const [i, typed] of TYPED.entries()) {
        expect(await switched(typed, 37 + i, "Juan")).toBe(typed.replace("John", "Juan"))
      }
    })

    it("writes the name out when only the old Bible knew the short name typed", async () => {
      const { useBibleStore } = await import("@/stores/bible-store")
      const was = useBibleStore.getState().activeTranslationId
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
        cmd === "list_books" && (args.translationId === 42 || args.translationId === 43)
          ? BOOKS.map((b) => ({
              ...b,
              translation_id: args.translationId as number,
              abbreviation:
                b.book_number === 43 && args.translationId === 42 ? "Yhn" : b.abbreviation,
            }))
          : answer(cmd, args),
      )
      useBibleStore.setState({ activeTranslationId: 42 })
      try {
        search.openPicker("Yhn 3:16-")
        useBibleStore.setState({ activeTranslationId: 43 })
        await search.named()
        expect(search.get().reference).toBe("John 3:16-")
      } finally {
        search.close()
        useBibleStore.setState({ activeTranslationId: was })
      }
    })

    it("keeps a short name as typed when the book keeps its name", async () => {
      expect(await switched("john 3:16-", 45, "John")).toBe("john 3:16-")
    })

    it("puts a space between a renamed book and a chapter typed against it", async () => {
      expect(await switched("John3:", 46, "Juan")).toBe("Juan 3:")
    })

    it("writes the name out when the short name typed means another book in the new Bible", async () => {
      const { useBibleStore } = await import("@/stores/bible-store")
      const was = useBibleStore.getState().activeTranslationId
      // "Xy" is John in the old Bible and Genesis in the new one.
      const short = (id: unknown, n: number) =>
        (id === 47 && n === 43) || (id === 48 && n === 1) ? "Xy" : undefined
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
        cmd === "list_books" && (args.translationId === 47 || args.translationId === 48)
          ? BOOKS.map((b) => ({
              ...b,
              translation_id: args.translationId as number,
              abbreviation: short(args.translationId, b.book_number) ?? b.abbreviation,
            }))
          : answer(cmd, args),
      )
      useBibleStore.setState({ activeTranslationId: 47 })
      try {
        search.openPicker("Xy 3:16-")
        expect(
          pickerStep(
            "Xy 3:16-",
            BOOKS.map((b) => (b.book_number === 43 ? { ...b, abbreviation: "Xy" } : b)),
          ),
        ).toMatchObject({ book: { book_number: 43 } })
        useBibleStore.setState({ activeTranslationId: 48 })
        await search.named()
        expect(search.get().reference).toBe("John 3:16-")
      } finally {
        search.close()
        useBibleStore.setState({ activeTranslationId: was })
      }
    })

    it("swaps the whole old name when it ends in a combining mark", async () => {
      const { useBibleStore } = await import("@/stores/bible-store")
      const was = useBibleStore.getState().activeTranslationId
      // A decomposed "Josué" and a Devanagari name both end in a mark, not a letter.
      const old: Record<number, string> = { 51: "Josue\u0301", 52: "यूहन्ना" }
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
        cmd === "list_books" && [51, 52, 53].includes(args.translationId as number)
          ? BOOKS.map((b) => ({
              ...b,
              translation_id: args.translationId as number,
              name: (b.book_number === 43 && old[args.translationId as number]) || b.name,
            }))
          : answer(cmd, args),
      )
      const got: string[] = []
      try {
        for (const id of [51, 52]) {
          useBibleStore.setState({ activeTranslationId: id })
          search.openPicker(`${old[id]} 3:16`)
          useBibleStore.setState({ activeTranslationId: 53 })
          await search.named()
          got.push(search.get().reference)
          search.close()
        }
        expect(got).toEqual(["John 3:16", "John 3:16"])
      } finally {
        search.close()
        useBibleStore.setState({ activeTranslationId: was })
      }
    })

    it("takes a dot typed after a short name with the name", async () => {
      const { useBibleStore } = await import("@/stores/bible-store")
      const was = useBibleStore.getState().activeTranslationId
      const names: Record<number, string> = { 1: "Génesis", 43: "Juan", 46: "1 Corintios" }
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
        cmd === "list_books" && args.translationId === 55
          ? BOOKS.map((b) => ({ ...b, translation_id: 55, name: names[b.book_number] ?? b.name }))
          : answer(cmd, args),
      )
      const cases: [string, string][] = [
        ["Gen. 3:16", "Génesis 3:16"],
        ["Gen.3:16", "Génesis 3:16"],
        ["Gen.. 3:16", "Génesis 3:16"],
        ["Gen 3:16", "Génesis 3:16"],
        ["1Cor. 13:4", "1 Corintios 13:4"],
        ["1 Cor 13:4-", "1 Corintios 13:4-"],
        ["jn3:16", "Juan 3:16"],
        ["John 3:16–18", "Juan 3:16–18"],
        ["John. 3", "Juan 3"],
        ["Gen ", "Génesis "],
        ["jn. ", "Juan "],
      ]
      const got: string[] = []
      try {
        for (const [typed] of cases) {
          useBibleStore.setState({ activeTranslationId: 54 })
          search.openPicker(typed)
          useBibleStore.setState({ activeTranslationId: 55 })
          await search.named()
          got.push(search.get().reference)
          search.close()
        }
        expect(got).toEqual(cases.map(([, want]) => want))
      } finally {
        search.close()
        useBibleStore.setState({ activeTranslationId: was })
      }
    })

    it("keeps a range open so the next digit ends it, not the verse", async () => {
      const typed = (await switched("John 1:2-", 41, "John")) + "5"
      expect(pickerStep(typed, BOOKS)).toMatchObject({ chapter: 1, from: 2, to: 5 })
    })
  })
})
