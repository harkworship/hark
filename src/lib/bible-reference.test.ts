import { describe, expect, it } from "vitest"
import type { Book, Verse } from "@/types"
import {
  bookLabel,
  filterBooks,
  gridMove,
  pickerStep,
  pickLabel,
  rangeLabel,
  readReference,
  referenceText,
  typedOn,
  verseTextQuery,
  versesBetween,
} from "./bible-reference"

const book = (book_number: number, name: string, abbreviation: string, chapters: number): Book => ({
  id: book_number,
  translation_id: 1,
  book_number,
  name,
  abbreviation,
  testament: book_number < 40 ? "OT" : "NT",
  chapters,
})

const BOOKS = [
  book(1, "Genesis", "Gen", 50),
  book(9, "I Samuel", "1Sa", 31),
  book(32, "Jonah", "Jon", 4),
  book(43, "John", "Jhn", 21),
  book(46, "I Corinthians", "1Co", 16),
  book(47, "II Corinthians", "2Co", 13),
  book(62, "I John", "1Jn", 5),
]

/** Names and abbreviations as the KJV in Hark's own database spells them. */
const KJV = [
  book(6, "Joshua", "Josh", 24),
  book(32, "Jonah", "Jonah", 4),
  book(40, "Matthew", "Matt", 28),
  book(43, "John", "John", 21),
  book(62, "I John", "1John", 5),
  book(64, "III John", "3John", 1),
  book(65, "Jude", "Jude", 1),
]

const names = (books: Book[]) => books.map((b) => bookLabel(b.name))

describe("bookLabel", () => {
  it("reads roman numerals as digits", () => {
    expect(bookLabel("I Samuel")).toBe("1 Samuel")
    expect(bookLabel("II Corinthians")).toBe("2 Corinthians")
    expect(bookLabel("Isaiah")).toBe("Isaiah")
  })
})

describe("readReference", () => {
  it("takes either numeral style", () => {
    expect(readReference("1 John 3:16", BOOKS)?.book.name).toBe("I John")
    expect(readReference("I Samuel 3", BOOKS)?.book.name).toBe("I Samuel")
  })

  it("takes a book typed by the start of its name", () => {
    expect(readReference("1 cor 13:4", BOOKS)).toMatchObject({
      book: { book_number: 46 },
      startVerse: 4,
    })
    expect(readReference("joh 3:16", BOOKS)?.book.name).toBe("John")
    expect(readReference("2co 5", BOOKS)?.book.name).toBe("II Corinthians")
    expect(readReference("john3:18-16", BOOKS)).toMatchObject({ startVerse: 16, endVerse: 18 })
    expect(readReference("a 1", BOOKS)).toBeNull()
    expect(readReference("amazing grace 108", BOOKS)).toBeNull()
  })

  it("takes a space or a dot between chapter and verse", () => {
    const john316 = { book: { book_number: 43 }, chapter: 3, startVerse: 16, endVerse: 16 }
    expect(readReference("john 3 16", KJV)).toMatchObject(john316)
    expect(readReference("john 3.16", KJV)).toMatchObject(john316)
    expect(readReference("John 3 16-18", KJV)).toMatchObject({ startVerse: 16, endVerse: 18 })
    expect(readReference("1 john 3 16", KJV)).toMatchObject({ book: { book_number: 62 } })
  })

  it("reads the words people put between the numbers", () => {
    const john316 = { book: { book_number: 43 }, chapter: 3, startVerse: 16, endVerse: 16 }
    for (const typed of [
      "john 3 verse 16",
      "john 3 v 16",
      "john 3v16",
      "John 3 V. 16",
      "john 3 vs16",
      "john chapter 3 verse 16",
      "john ch. 3 v16",
      "john ch3v16",
    ])
      expect(readReference(typed, KJV), typed).toMatchObject(john316)
    expect(readReference("1 cor 13 verses 4-7", BOOKS)).toMatchObject({
      book: { book_number: 46 },
      chapter: 13,
      startVerse: 4,
      endVerse: 7,
    })
    // Still typing.
    for (const typed of [
      "john 3 v",
      "john 3 ver",
      "john 3 verse",
      "john 3 verse ",
      "john chapter 3",
    ])
      expect(readReference(typed, KJV), typed).toMatchObject({ chapter: 3, startVerse: undefined })
    for (const typed of [
      "verse 16",
      "chapter 3",
      "3 verse 16",
      "john 3 vex 16",
      "john verse 16",
      "hymn 100 verse 2",
    ])
      expect(readReference(typed, KJV), typed).toBeNull()
    expect(readReference("revelations 3:20", [book(66, "Revelation", "Rev", 22)])).toMatchObject({
      chapter: 3,
      startVerse: 20,
    })
  })

  it("reads a range said with to, and a verse named with no chapter in a book of one", () => {
    for (const typed of [
      "john 3 verses 16 to 18",
      "john 3:16 to 18",
      "john 3 16 through 18",
      "john 3:16to18",
    ])
      expect(readReference(typed, KJV), typed).toMatchObject({
        chapter: 3,
        startVerse: 16,
        endVerse: 18,
      })
    // Still typing.
    expect(readReference("john 3:16 to", KJV)).toMatchObject({ startVerse: 16, endVerse: 16 })
    for (const typed of ["jude verse 5", "jude v 5", "Jude v. 5"])
      expect(readReference(typed, KJV), typed).toMatchObject({ chapter: 1, startVerse: 5 })
    expect(readReference("jude verses 3 to 5", KJV)).toMatchObject({ startVerse: 3, endVerse: 5 })
    for (const typed of ["john verse 16", "john verses 3 to 5", "john 3 to 5", "to 5"])
      expect(readReference(typed, KJV), typed).toBeNull()
  })

  it("keeps the ch of Chronicles after I, II and III", () => {
    const books = [
      ...KJV,
      book(13, "I Chronicles", "1Chr", 29),
      book(14, "II Chronicles", "2Chr", 36),
    ]
    expect(readReference("II Ch 7:14", books)).toMatchObject({
      book: { book_number: 14 },
      chapter: 7,
      startVerse: 14,
    })
    expect(readReference("i ch 16", books)).toMatchObject({ book: { book_number: 13 } })
    expect(readReference("2 ch 7:14", books)).toMatchObject({ book: { book_number: 14 } })
    expect(readReference("I John ch 4", books)).toMatchObject({ book: { book_number: 62 } })
  })

  it("takes the short forms people type", () => {
    expect(readReference("jn 3:16", KJV)).toMatchObject({ book: { book_number: 43 } })
    expect(readReference("mt 5:3", KJV)).toMatchObject({ book: { book_number: 40 } })
    expect(readReference("3 jn 1:2", KJV)).toMatchObject({
      book: { book_number: 64 },
      chapter: 1,
      startVerse: 2,
    })
    expect(readReference("1jn 4:8", KJV)).toMatchObject({ book: { book_number: 62 } })
    // "jo" is John. Joshua and Jonah still come up by more of their name.
    expect(readReference("jo 3:16", KJV)).toMatchObject({ book: { book_number: 43 } })
    expect(readReference("josh 1:9", KJV)).toMatchObject({ book: { book_number: 6 } })
    expect(readReference("jon 1:17", KJV)).toMatchObject({ book: { book_number: 32 } })
  })

  it("reads one number as a verse in a book of one chapter", () => {
    expect(readReference("jude 5", KJV)).toMatchObject({ chapter: 1, startVerse: 5, endVerse: 5 })
    expect(readReference("jude 3-5", KJV)).toMatchObject({ chapter: 1, startVerse: 3, endVerse: 5 })
    expect(readReference("jude 1", KJV)).toMatchObject({ chapter: 1, startVerse: undefined })
    expect(readReference("jude 1:24", KJV)).toMatchObject({ chapter: 1, startVerse: 24 })
    expect(readReference("john 3-5", KJV)).toBeNull()
  })

  it("reads chapter 0 and verse 0 as no place", () => {
    expect(readReference("john 3:0", BOOKS)).toBeNull()
    expect(readReference("john 0", BOOKS)).toBeNull()
    expect(readReference("john 0:5", BOOKS)).toBeNull()
    expect(readReference("john 3:0-2", BOOKS)).toBeNull()
  })

  it("needs three letters to read the start of a name as a book", () => {
    const books = [
      ...KJV,
      book(22, "Song of Solomon", "Song", 8),
      book(23, "Isaiah", "Isa", 66),
      book(30, "Amos", "Amos", 9),
      book(39, "Malachi", "Mal", 4),
      book(45, "Romans", "Rom", 16),
      book(58, "Hebrews", "Heb", 13),
    ]
    for (const words of ["he 3", "so 2", "is 5", "am 3", "ma 5"]) {
      expect(readReference(words, books)).toBeNull()
    }
    expect(readReference("heb 3", books)?.book.name).toBe("Hebrews")
    // Common two-letter forms are listed, so they still read.
    expect(readReference("ge 1:1", BOOKS)?.book.name).toBe("Genesis")
    expect(readReference("ro 8:28", books)?.book.name).toBe("Romans")
    expect(readReference("mal 3:10", books)?.book.name).toBe("Malachi")
  })

  it("takes an en dash and ignores a trailing colon", () => {
    expect(readReference("John 3:16–18", BOOKS)).toMatchObject({ startVerse: 16, endVerse: 18 })
    expect(readReference("John 3:", BOOKS)).toMatchObject({ chapter: 3, startVerse: undefined })
  })
})

describe("filterBooks", () => {
  it("matches the start of any word", () => {
    expect(names(filterBooks("cor", BOOKS))).toEqual(["1 Corinthians", "2 Corinthians"])
    expect(names(filterBooks("jo", BOOKS))).toEqual(["Jonah", "John", "1 John"])
  })

  it("matches a short form", () => {
    expect(names(filterBooks("jn", KJV))).toEqual(["John"])
  })

  it("matches a numbered book typed with a digit", () => {
    expect(names(filterBooks("1 j", BOOKS))).toEqual(["1 John"])
    expect(names(filterBooks("1j", BOOKS))).toEqual(["1 John"])
  })
})

describe("pickerStep", () => {
  it("shows every book for an empty field", () => {
    expect(pickerStep("  ", BOOKS)).toEqual({ kind: "books", books: BOOKS })
  })

  it("opens the chapters for a whole book name", () => {
    expect(pickerStep("john ", BOOKS)).toMatchObject({
      kind: "chapters",
      book: { book_number: 43 },
    })
    expect(pickerStep("1 samuel", BOOKS)).toMatchObject({
      kind: "chapters",
      book: { book_number: 9 },
    })
  })

  it("opens the verses once a chapter is typed", () => {
    expect(pickerStep("John 3", BOOKS)).toMatchObject({
      kind: "verses",
      chapter: 3,
      from: undefined,
    })
    expect(pickerStep("John 3:16-18", BOOKS)).toMatchObject({ from: 16, to: 18 })
  })

  it("filters the books while a name is half typed", () => {
    const step = pickerStep("gen", BOOKS)
    expect(step.kind === "books" && names(step.books)).toEqual(["Genesis"])
  })

  it("opens the only match once a space follows the name", () => {
    expect(pickerStep("sam ", BOOKS)).toMatchObject({
      kind: "chapters",
      book: { name: "I Samuel" },
    })
    expect(pickerStep("jo ", BOOKS).kind).toBe("books")
  })
})

describe("accents", () => {
  const ES = [
    book(1, "Génesis", "Gén", 50),
    book(6, "Josué", "Jos", 24),
    book(43, "Juan", "Jn", 21),
  ]

  it("finds a book whose name has accents when it is typed without them", () => {
    expect(readReference("Genesis 1:1", ES)).toMatchObject({ book: { book_number: 1 } })
    expect(readReference("gen 1:1", ES)).toMatchObject({ book: { book_number: 1 } })
    expect(readReference("genes 1", ES)).toMatchObject({ book: { book_number: 1 } })
    expect(readReference("Josue 1:9", ES)).toMatchObject({ book: { book_number: 6 } })
    expect(filterBooks("gene", ES).map((b) => b.book_number)).toEqual([1])
    expect(filterBooks("jos", ES).map((b) => b.book_number)).toEqual([6])
    expect(pickerStep("josue", ES)).toMatchObject({ kind: "chapters", book: { book_number: 6 } })
  })

  it("finds a book typed with an accent its name does not have", () => {
    expect(readReference("Génesis 1:1", BOOKS)).toMatchObject({ book: { book_number: 1 } })
    expect(filterBooks("Gén", BOOKS).map((b) => b.book_number)).toEqual([1])
    expect(filterBooks("I Có", [book(46, "1 Corintios", "1Co", 16)])).toHaveLength(1)
    expect(pickerStep("Génesis", BOOKS)).toMatchObject({
      kind: "chapters",
      book: { book_number: 1 },
    })
  })

  it("reads an accent typed as a separate mark", () => {
    expect(readReference("Josue\u0301 1:9", ES)).toMatchObject({
      book: { book_number: 6 },
      chapter: 1,
      startVerse: 9,
    })
  })
})

describe("labels", () => {
  const john = BOOKS[3]!
  it("writes the field text for each step", () => {
    expect(referenceText(BOOKS[1]!)).toBe("1 Samuel ")
    expect(referenceText(john, 3)).toBe("John 3:")
    expect(referenceText(john, 3, 16)).toBe("John 3:16")
    expect(referenceText(john, 3, 18, 16)).toBe("John 3:16-18")
  })

  it("waits for the letter that tells 1 Timothy from verses 1 to 3", () => {
    const books = [...BOOKS, book(54, "I Timothy", "1Tim", 6)]
    const type = (keys: string) =>
      [...keys].reduce((was, key) => typedOn(was, was + key, books), "John 3:")
    expect(type("1 t")).toBe("John 3:1 t")
    expect(type("1 to 3")).toBe("John 3:1 to 3")
    expect(type("1 through 3")).toBe("John 3:1 through 3")
    expect(type("1 ti")).toBe("1 ti")
    expect(type("1 tim 2:5")).toBe("1 tim 2:5")
    // A half verse is no book.
    expect(type("1b")).toBe("John 3:1b")
  })

  it("names a pick and a range", () => {
    expect(pickLabel(john, 3, 16, 16)).toBe("John 3:16")
    expect(pickLabel(john, 3, 16, 18)).toBe("John 3:16–18")
    expect(rangeLabel(16, 16)).toBe("Verse 16")
    expect(rangeLabel(16, 18)).toBe("Verses 16–18")
  })
})

describe("gridMove", () => {
  // Two sections of 10 and 4 tiles, 7 to a row:
  //   0 1 2 3 4 5 6
  //   7 8 9
  //   10 11 12 13
  const SECTIONS = [10, 4]

  it("runs left and right through the tiles in order", () => {
    expect(gridMove(6, SECTIONS, 7, "ArrowRight")).toBe(7)
    expect(gridMove(0, SECTIONS, 7, "ArrowLeft")).toBe(0)
    expect(gridMove(13, SECTIONS, 7, "ArrowRight")).toBe(13)
  })

  it("keeps the column going up and down, across sections", () => {
    expect(gridMove(2, SECTIONS, 7, "ArrowDown")).toBe(9)
    expect(gridMove(5, SECTIONS, 7, "ArrowDown")).toBe(9)
    expect(gridMove(9, SECTIONS, 7, "ArrowDown")).toBe(12)
    expect(gridMove(12, SECTIONS, 7, "ArrowUp")).toBe(9)
    expect(gridMove(3, SECTIONS, 7, "ArrowUp")).toBe(3)
  })

  it("jumps to the ends and ignores other keys", () => {
    expect(gridMove(5, SECTIONS, 7, "Home")).toBe(0)
    expect(gridMove(5, SECTIONS, 7, "End")).toBe(13)
    expect(gridMove(5, SECTIONS, 7, "a")).toBeNull()
    expect(gridMove(0, [], 7, "ArrowDown")).toBeNull()
  })
})

describe("versesBetween", () => {
  const verses = [1, 2, 3, 4, 5].map((n) => ({ verse: n }) as Verse)
  const nums = (vs: Verse[]) => vs.map((v) => v.verse)

  it("takes the verses from one end to the other, either way round", () => {
    expect(nums(versesBetween(verses, 2, 4))).toEqual([2, 3, 4])
    expect(nums(versesBetween(verses, 4, 2))).toEqual([2, 3, 4])
    expect(nums(versesBetween(verses, 5, 5))).toEqual([5])
  })

  it("takes nothing when an end is not in the chapter", () => {
    expect(versesBetween(verses, 3, 999)).toEqual([])
    expect(versesBetween(verses, 0, 2)).toEqual([])
  })

  it("does not mind a gap inside the range", () => {
    const gappy = verses.filter((v) => v.verse !== 3)
    expect(nums(versesBetween(gappy, 1, 5))).toEqual([1, 2, 4, 5])
  })

  it("takes nothing when an end is a verse the chapter leaves out", () => {
    const gappy = verses.filter((v) => v.verse !== 3)
    expect(versesBetween(gappy, 3, 5)).toEqual([])
    expect(versesBetween(gappy, 1, 3)).toEqual([])
    expect(versesBetween(gappy, 3, 3)).toEqual([])
  })
})

describe("verseTextQuery", () => {
  it("quotes each word and makes the last a prefix", () => {
    expect(verseTextQuery(`God's "love`)).toBe(`"god" "s" "love"*`)
    expect(verseTextQuery("  ")).toBe("")
  })
})
