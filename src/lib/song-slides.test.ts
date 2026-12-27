import { describe, expect, it } from "vitest"
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import type { SongSection, SongSummary } from "@/types/song"
import type { SongScheduleItem } from "@/types/schedule"
import { BUILTIN_THEMES } from "./builtin-themes"
import { normalizeTheme } from "./theme-normalize"
import { slidesForItem } from "./schedule-slides"
import { slideDeps, songDesignOf } from "./song-style"
import {
  buildSongSlides,
  chunkLines,
  partLabel,
  PLAIN_RULES,
  slideOfSection,
  slideSettingsLine,
  songSlideRules,
} from "./song-slides"

const SONG: SongSummary = {
  id: 633,
  number: 633,
  title: "When We All Get to Heaven",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
}

const SECTIONS: SongSection[] = [
  {
    position: 1,
    label: "Verse 1",
    kind: "verse",
    text: "Sing the wondrous love of Jesus,\nSing His mercy and His grace;\nIn the mansions bright and blessed\nHe'll prepare for us a place.",
  },
  {
    position: 2,
    label: "Chorus",
    kind: "chorus",
    text: "When we all get to heaven,\nWhat a day of rejoicing that will be!\nWhen we all see Jesus,\nWe'll sing and shout the victory!",
  },
  { position: 3, label: "Verse 2", kind: "verse", text: "While we walk the pilgrim pathway,\n" },
]

const src = { song: SONG, sections: SECTIONS, id: "h" }
const labels = (rules: Parameters<typeof buildSongSlides>[1]) =>
  buildSongSlides(src, rules).map((s) => s.label)

describe("buildSongSlides", () => {
  it("keeps one slide per section with no title slide and no limit", () => {
    const slides = buildSongSlides(src, PLAIN_RULES)
    expect(slides.map((s) => s.label)).toEqual(["Verse 1", "Chorus", "Verse 2"])
    expect(slides.map((s) => s.id)).toEqual(["h:0", "h:1", "h:2"])
    expect(slides.map((s) => s.section)).toEqual([0, 1, 2])
    expect(slides[0].render.segments.map((g) => g.text).join("\n")).toContain("He'll prepare")
  })

  it("puts a title slide first, with the number and title", () => {
    const slides = buildSongSlides(src, { titleSlide: true, linesPerSlide: null })
    expect(slides.map((s) => s.label)).toEqual(["Title", "Verse 1", "Chorus", "Verse 2"])
    const title = slides[0]
    expect(title.id).toBe("h:title")
    expect(title.section).toBe(-1)
    expect(title.render.segments).toEqual([])
    expect(title.render.song).toMatchObject({
      kind: "title",
      title: "When We All Get to Heaven",
      number: 633,
    })
  })

  it("splits long sections at line breaks, choruses too", () => {
    const slides = buildSongSlides(src, { titleSlide: false, linesPerSlide: 2 })
    expect(slides.map((s) => s.label)).toEqual([
      "Verse 1a",
      "Verse 1b",
      "Chorus a",
      "Chorus b",
      "Verse 2",
    ])
    const text = (i: number) => slides[i].render.segments.map((g) => g.text).join("\n")
    expect(text(0)).toBe("Sing the wondrous love of Jesus,\nSing His mercy and His grace;")
    expect(text(1)).toBe("In the mansions bright and blessed\nHe'll prepare for us a place.")
    expect(text(3)).toBe("When we all see Jesus,\nWe'll sing and shout the victory!")
    // Split parts keep the chorus kind, so they draw with the chorus style.
    expect(slides[2].render.song?.kind).toBe("chorus")
    expect(slides[3].render.song?.label).toBe("Chorus b")
    expect(slides.map((s) => s.section)).toEqual([0, 0, 1, 1, 2])
    // A trailing blank line makes no extra slide.
    expect(slides).toHaveLength(5)
    expect(text(4).trim()).toBe("While we walk the pilgrim pathway,")
  })

  it("keeps sections whole under a limit they fit, and with no limit", () => {
    expect(labels({ titleSlide: false, linesPerSlide: 4 })).toEqual([
      "Verse 1",
      "Chorus",
      "Verse 2",
    ])
    expect(labels({ titleSlide: true, linesPerSlide: null })).toHaveLength(4)
  })

  it("balances the parts, earlier ones taking the extra line", () => {
    expect(chunkLines(["a", "b", "c", "d", "e"], 3)).toEqual([["a", "b"], ["c", "d"], ["e"]])
    expect(chunkLines(["a", "b", "c", "d", "e", "f"], 2)).toEqual([
      ["a", "b", "c"],
      ["d", "e", "f"],
    ])
    expect(partLabel("Verse 1", 1)).toBe("Verse 1b")
    expect(partLabel("Refrain", 0)).toBe("Refrain a")
  })

  it("balances a split section and puts the credit on every part", () => {
    const seven = ["1", "2", "3", "4", "5", "6", "7"].join("\n")
    const slides = buildSongSlides(
      {
        song: SONG,
        id: "s",
        credit: "Words and music: E. E. Hewitt",
        sections: [{ position: 1, label: "Verse 1", kind: "verse", text: seven }],
      },
      { titleSlide: false, linesPerSlide: 3 },
    )
    expect(slides.map((s) => s.render.segments.map((g) => g.text).join("\n"))).toEqual([
      "1\n2\n3",
      "4\n5",
      "6\n7",
    ])
    expect(slides.map((s) => s.render.song?.credit)).toEqual(
      Array(3).fill("Words and music: E. E. Hewitt"),
    )
  })

  it("splits the paired language into the same number of parts", () => {
    const twi: SongSection[] = SECTIONS.map((s) => ({ ...s, text: s.text.toUpperCase() }))
    const slides = buildSongSlides(
      { ...src, mode: "both", paired: twi },
      { titleSlide: false, linesPerSlide: 2 },
    )
    expect(slides).toHaveLength(5)
    const words = JSON.stringify(slides[1].render)
    expect(words).toContain("IN THE MANSIONS BRIGHT AND BLESSED")
    expect(words).not.toContain("SING HIS MERCY")
  })

  it("lets the longer language set the parts when they are uneven", () => {
    // Two lines in English, five in the other language, two lines a slide.
    const short: SongSection[] = [{ position: 1, label: "Verse 1", kind: "verse", text: "a\nb" }]
    const long: SongSection[] = [{ ...short[0], text: "1\n2\n3\n4\n5" }]
    const both = buildSongSlides(
      { song: SONG, id: "u", sections: short, mode: "both", paired: long },
      { titleSlide: false, linesPerSlide: 2 },
    )
    // Three parts, so the longer side never shows more than two lines.
    expect(both.map((s) => s.label)).toEqual(["Verse 1a", "Verse 1b", "Verse 1c"])
    for (const s of both)
      expect(s.render.secondary!.segments[0].text.split("\n").length).toBeLessThanOrEqual(2)
    const shown = (s: (typeof both)[number]) =>
      [s.render.segments.map((g) => g.text).join("\n"), s.render.secondary?.segments[0].text]
        .filter(Boolean)
        .join("|")
    // The short side runs out first. Its last part shows the long side alone.
    expect(both.map(shown)).toEqual(["a|1\n2", "b|3\n4", "5"])

    // Shown in the other language only, the parts follow that language.
    const theirs = buildSongSlides(
      { song: SONG, id: "u", sections: short, mode: "secondary", paired: long },
      { titleSlide: false, linesPerSlide: 2 },
    )
    expect(theirs.map((s) => s.render.segments.map((g) => g.text).join("\n"))).toEqual([
      "1\n2",
      "3\n4",
      "5",
    ])
  })

  it("splits by the language on show, with no blank slide either way round", () => {
    const rules = { titleSlide: false, linesPerSlide: 2 }
    const words = (s: { render: { segments: { text: string }[] } }) =>
      s.render.segments.map((g) => g.text).join("\n")
    const two: SongSection[] = [{ position: 1, label: "Verse 1", kind: "verse", text: "a\nb" }]
    const five: SongSection[] = [{ ...two[0], text: "1\n2\n3\n4\n5" }]

    // A five-line translation under a two-line primary: three slides, none over two lines.
    const long = buildSongSlides(
      { song: SONG, id: "s", sections: two, mode: "secondary", paired: five },
      rules,
    )
    expect(long.map(words)).toEqual(["1\n2", "3\n4", "5"])

    // Reversed: a two-line translation under a five-line primary is one slide, not a blank one.
    const short = buildSongSlides(
      { song: SONG, id: "s", sections: five, mode: "secondary", paired: two },
      rules,
    )
    expect(short.map(words)).toEqual(["a\nb"])
    expect(short.map((s) => s.label)).toEqual(["Verse 1"])

    // Both languages: the longer column sets the count, and each column keeps to two lines.
    const both = buildSongSlides(
      { song: SONG, id: "s", sections: five, mode: "both", paired: two },
      rules,
    )
    expect(both).toHaveLength(3)
    for (const s of both) {
      expect(words(s).split("\n").length).toBeLessThanOrEqual(2)
      const other = s.render.secondary?.segments[0].text ?? ""
      expect(other.split("\n").length).toBeLessThanOrEqual(2)
      expect(words(s) || other).not.toBe("")
    }
  })

  it("skips parts with nothing to show", () => {
    // Blank lines inside a section, one line a slide.
    const gappy: SongSection[] = [
      { position: 1, label: "Verse 1", kind: "verse", text: "a\n\n \nb" },
    ]
    const slides = buildSongSlides(
      { song: SONG, id: "e", sections: gappy },
      { titleSlide: false, linesPerSlide: 1 },
    )
    expect(slides.map((s) => s.render.segments.map((g) => g.text).join("\n"))).toEqual(["a", "b"])
    expect(slides.map((s) => s.id)).toEqual(["e:0:0", "e:0:3"])
    expect(slides.map((s) => s.label)).toEqual(["Verse 1a", "Verse 1b"])
  })

  it("finds the first slide of a section", () => {
    const slides = buildSongSlides(src, { titleSlide: true, linesPerSlide: 2 })
    expect(slideOfSection(slides, 1)).toBe(3)
    expect(slideOfSection(slides, 9)).toBe(0)
  })
})

/** Lines a slide shows, in both languages. */
const linesShown = (render: VerseRenderData) =>
  [...render.segments, ...(render.secondary?.segments ?? [])]
    .flatMap((g) => g.text.split("\n"))
    .filter((l) => l.trim()).length

describe("splitting a section too long to read", () => {
  const EIGHT: SongSection[] = [
    { position: 1, label: "Verse 1", kind: "verse", text: "1\n2\n3\n4\n5\n6\n7\n8" },
    { position: 2, label: "Chorus", kind: "chorus", text: "a\nb" },
  ]
  const eight = { song: SONG, sections: EIGHT, id: "e" }

  it("keeps every section whole when its words fit", () => {
    const slides = buildSongSlides(eight, PLAIN_RULES, () => true)
    expect(slides.map((s) => s.id)).toEqual(["e:0", "e:1"])
  })

  it("puts a long section on the fewest even parts that fit", () => {
    // Three lines fit. Two parts of four don't, so it takes three: 3, 3, 2.
    const slides = buildSongSlides(eight, PLAIN_RULES, (r) => linesShown(r) <= 3)
    expect(slides.map((s) => s.label)).toEqual(["Verse 1a", "Verse 1b", "Verse 1c", "Chorus"])
    expect(slides.map((s) => linesShown(s.render))).toEqual([3, 3, 2, 2])
    // The words are all there, in order.
    expect(slides.slice(0, 3).flatMap((s) => s.render.segments.map((g) => g.text))).toEqual([
      "1\n2\n3",
      "4\n5\n6",
      "7\n8",
    ])
  })

  it("stops at one line a slide", () => {
    const slides = buildSongSlides(eight, PLAIN_RULES, () => false)
    expect(slides).toHaveLength(10)
    expect(slides.every((s) => linesShown(s.render) === 1)).toBe(true)
  })

  it("keeps the operator's line limit when the parts fit", () => {
    const rules = { titleSlide: false, linesPerSlide: 4 }
    expect(buildSongSlides(eight, rules, () => true).map((s) => s.label)).toEqual([
      "Verse 1a",
      "Verse 1b",
      "Chorus",
    ])
  })

  it("splits further than the line limit rather than shrink the words", () => {
    // Four lines a slide is the most. Only three fit, so it takes 3, 3, 2.
    const rules = { titleSlide: false, linesPerSlide: 4 }
    const slides = buildSongSlides(eight, rules, (r) => linesShown(r) <= 3)
    expect(slides.map((s) => linesShown(s.render))).toEqual([3, 3, 2, 2])
    expect(slides.slice(0, 3).flatMap((s) => s.render.segments.map((g) => g.text))).toEqual([
      "1\n2\n3",
      "4\n5\n6",
      "7\n8",
    ])
  })

  it("never goes over the line limit while it looks for parts that fit", () => {
    const text = [
      "Holy, holy,",
      "Lord of all,",
      "we lift our song of praise to You",
      "for all the love that You have shown.",
      "Amen.",
    ].join("\n")
    // The two long lines don't fit together. Three lines with one of them do.
    const slides = buildSongSlides(
      { song: SONG, id: "h", sections: [{ position: 1, label: "Verse 1", kind: "verse", text }] },
      { titleSlide: false, linesPerSlide: 2 },
      (r) => r.segments.map((g) => g.text).join("").length <= 60,
    )
    expect(slides.map((s) => linesShown(s.render))).toEqual([2, 1, 2])
  })

  describe("where the slides end", () => {
    const REFRAIN = [
      "Great is Thy faithfulness!",
      "Great is Thy faithfulness!",
      "Morning by morning",
      "new mercies I see.",
      "All I have needed",
      "Thy hand hath provided;",
      "Great is Thy faithfulness,",
      "Lord, unto me!",
    ]
    const section = (lines: string[]): SongSection[] => [
      { position: 1, label: "Refrain", kind: "refrain", text: lines.join("\n") },
    ]
    const shown = (slides: ReturnType<typeof buildSongSlides>) =>
      slides.map((s) => s.render.segments[0].text.split("\n"))
    const upTo = (most: number) => (r: VerseRenderData) => linesShown(r) <= most

    it("ends on a sentence rather than in the middle of one", () => {
      const src = { song: SONG, id: "g", sections: section(REFRAIN) }
      expect(shown(buildSongSlides(src, PLAIN_RULES, upTo(4)))).toEqual([
        REFRAIN.slice(0, 4),
        REFRAIN.slice(4),
      ])
    })

    it("takes one more slide only where the fewest would cut a phrase in two", () => {
      const sizes = (lines: string[]) => {
        const src = { song: SONG, id: "g", sections: section(lines) }
        return shown(buildSongSlides(src, PLAIN_RULES, upTo(3))).map((s) => s.length)
      }
      // Three slides would end on "All I have needed".
      expect(sizes(REFRAIN)).toEqual([2, 2, 2, 2])
      // Two slides end on a comma. Three would end better, for one more press.
      const abide = [
        "Abide with me!",
        "Fast falls the eventide;",
        "The darkness deepens,",
        "Lord, with me abide!",
        "When other helpers fail,",
        "and comforts flee,",
      ]
      expect(sizes(abide)).toEqual([3, 3])
    })

    it("does the same for the other language on its own", () => {
      const src = {
        song: SONG,
        id: "g",
        sections: section(["a", "b"]),
        mode: "secondary" as const,
        paired: section(REFRAIN.slice(1, 7)),
      }
      expect(shown(buildSongSlides(src, PLAIN_RULES, upTo(5)))).toEqual([
        REFRAIN.slice(1, 4),
        REFRAIN.slice(4, 7),
      ])
    })

    it("cuts only the line that runs over and keeps the rest together", () => {
      const long = "When the trumpet of the Lord shall sound, and time shall be no more,"
      const slides = buildSongSlides(
        { song: SONG, id: "g", sections: section([long, "Glory!", "Amen!"]) },
        PLAIN_RULES,
        (r) => r.segments[0].text.length <= 45,
      )
      expect(shown(slides)).toEqual([
        ["When the trumpet of the Lord shall sound,"],
        ["and time shall be no more,"],
        ["Glory!", "Amen!"],
      ])
      expect(new Set(slides.map((s) => s.id)).size).toBe(3)
    })
  })

  it("counts both languages, so neither side runs over", () => {
    const short: SongSection[] = [{ position: 1, label: "Verse 1", kind: "verse", text: "a\nb" }]
    const long: SongSection[] = [{ ...short[0], text: "1\n2\n3\n4\n5\n6" }]
    const slides = buildSongSlides(
      { song: SONG, id: "u", sections: short, mode: "both", paired: long },
      PLAIN_RULES,
      (r) => linesShown(r) <= 3,
    )
    // Two parts would show three lines and a fourth. Three parts show 1+2, 1+2, 2.
    expect(slides.map((s) => linesShown(s.render))).toEqual([3, 3, 2])
    expect(slides.map((s) => s.label)).toEqual(["Verse 1a", "Verse 1b", "Verse 1c"])
  })

  describe("a line too long on its own", () => {
    const one = (text: string) => [{ position: 1, label: "Verse 1", kind: "verse" as const, text }]
    const shortLines = (most: number) => (r: VerseRenderData) =>
      [...r.segments, ...(r.secondary?.segments ?? [])].every((g) => g.text.length <= most)
    const texts = (slides: ReturnType<typeof buildSongSlides>) =>
      slides.map((s) => s.render.segments[0].text)

    it("cuts after a comma, with every word kept in order", () => {
      const line = "When the trumpet of the Lord shall sound, and time shall be no more,"
      const slides = buildSongSlides(
        { song: SONG, id: "r", sections: one(`${line}\nAnd the morning breaks`) },
        PLAIN_RULES,
        shortLines(45),
      )
      expect(texts(slides)).toEqual([
        "When the trumpet of the Lord shall sound,",
        "and time shall be no more,",
        "And the morning breaks",
      ])
      expect(slides.map((s) => s.label)).toEqual(["Verse 1a", "Verse 1b", "Verse 1c"])
      expect(new Set(slides.map((s) => s.id)).size).toBe(3)
      expect(slides.every((s) => s.render.song?.label === s.label)).toBe(true)
    })

    it("cuts evenly when the comma would leave a piece too long", () => {
      const line = "Abide with me, fast falls the eventide and darkness deepens"
      const slides = buildSongSlides(
        { song: SONG, id: "r", sections: one(line) },
        PLAIN_RULES,
        shortLines(40),
      )
      expect(texts(slides)).toEqual([
        "Abide with me, fast falls the",
        "eventide and darkness deepens",
      ])
    })

    it("takes one piece more when the fewest can't be even", () => {
      const line =
        "Whatever my lot, Thou hast taught me to say, it is well, it is well with my soul"
      const slides = buildSongSlides(
        { song: SONG, id: "r", sections: one(line) },
        PLAIN_RULES,
        shortLines(16),
      )
      // Five pieces fit too, but only as "me to say, it is" and "well, it is well".
      expect(texts(slides)).toEqual([
        "Whatever my lot,",
        "Thou hast taught",
        "me to say,",
        "it is well,",
        "it is well",
        "with my soul",
      ])
    })

    it("cuts the language on show", () => {
      const twi = [{ ...one("a")[0], text: "Ɔdɔ a ɛyɛ nwonwa, Yesu dɔ a ɛkɔ akyiri" }]
      const slides = buildSongSlides(
        { song: SONG, id: "r", sections: one("Love"), mode: "secondary", paired: twi },
        PLAIN_RULES,
        shortLines(24),
      )
      expect(texts(slides)).toEqual(["Ɔdɔ a ɛyɛ nwonwa,", "Yesu dɔ a ɛkɔ akyiri"])
      expect(slides.map((s) => s.label)).toEqual(["Verse 1a", "Verse 1b"])
    })

    it("keeps both languages whole, side by side", () => {
      const long = "When the trumpet of the Lord shall sound, and time shall be no more,"
      const slides = buildSongSlides(
        { song: SONG, id: "r", sections: one(long), mode: "both", paired: one(long) },
        PLAIN_RULES,
        shortLines(45),
      )
      expect(texts(slides)).toEqual([long])
    })

    it("keeps the line whole when a word on its own runs over", () => {
      let asked = 0
      const slides = buildSongSlides(
        { song: SONG, id: "r", sections: one("Hallelujah to the Lamb of God") },
        PLAIN_RULES,
        () => (asked++, false),
      )
      expect(texts(slides)).toEqual(["Hallelujah to the Lamb of God"])
      expect(slides[0].label).toBe("Verse 1")
      expect(asked).toBeLessThan(20)
    })

    it("cuts a very long line with a bounded number of measurements", () => {
      // 72 words on one line, as a hymn pasted without line breaks.
      const words = Array.from({ length: 72 }, (_, i) => `word${i}`)
      let asked = 0
      const fits = shortLines(40)
      const slides = buildSongSlides(
        { song: SONG, id: "r", sections: one(words.join(" ")) },
        PLAIN_RULES,
        (r) => (asked++, fits(r)),
      )
      expect(slides.flatMap((s) => texts([s])[0].split(" "))).toEqual(words)
      expect(slides.every((s) => s.render.segments[0].text.length <= 40)).toBe(true)
      // About one measurement a word, plus a few tries at even pieces.
      expect(asked).toBeLessThan(250)
    })

    it("cuts a line of hundreds of short words without stalling", () => {
      // One word a slide fits. Trying every count of pieces took minutes here.
      const words = Array.from({ length: 300 }, () => "la")
      const started = performance.now()
      const slides = buildSongSlides(
        { song: SONG, id: "r", sections: one(words.join(" ")) },
        PLAIN_RULES,
        shortLines(4),
      )
      expect(performance.now() - started).toBeLessThan(1000)
      expect(texts(slides)).toEqual(words)
    })
  })

  it("keeps the title slide whole", () => {
    const seen: string[] = []
    const slides = buildSongSlides(eight, { titleSlide: true, linesPerSlide: null }, (r) => {
      seen.push(r.song?.kind ?? "")
      return true
    })
    expect(slides[0].label).toBe("Title")
    expect(seen).not.toContain("title")
  })
})

describe("slide settings", () => {
  it("reads the line under Slide settings", () => {
    expect(slideSettingsLine(true, true, 2)).toBe("Title slide on · Footer on · 2 lines max")
    expect(slideSettingsLine(false, false, null)).toBe(
      "Title slide off · Footer off · Long parts split to fit",
    )
  })

  it("gives a theme saved before the settings today's slide count", () => {
    const old = JSON.parse(JSON.stringify(BUILTIN_THEMES[1])) as BroadcastTheme
    // Saved by the first Song designer: a song look without the slide settings.
    old.song = { ...songDesignOf(old) }
    delete (old.song as Partial<typeof old.song>).titleSlide
    delete (old.song as Partial<typeof old.song>).linesPerSlide
    const loaded = normalizeTheme(old)
    expect(songSlideRules(loaded)).toEqual(PLAIN_RULES)
    const none = JSON.parse(JSON.stringify(BUILTIN_THEMES[1])) as BroadcastTheme
    delete none.song
    expect(songSlideRules(normalizeTheme(none))).toEqual(PLAIN_RULES)
    expect(buildSongSlides(src, songSlideRules(loaded))).toHaveLength(SECTIONS.length)
  })

  it("keeps a line limit within reason when a theme loads", () => {
    const t = JSON.parse(JSON.stringify(BUILTIN_THEMES[1])) as BroadcastTheme
    t.song = { ...songDesignOf(t), titleSlide: true, linesPerSlide: 2 }
    expect(songSlideRules(normalizeTheme(t))).toEqual({ titleSlide: true, linesPerSlide: 2 })
    t.song = { ...songDesignOf(t), linesPerSlide: 900 }
    expect(songSlideRules(normalizeTheme(t)).linesPerSlide).toBe(12)
  })
})

describe("the schedule uses the same slides", () => {
  const item: SongScheduleItem = {
    id: "s1",
    kind: "song",
    source: "manual",
    confidence: 1,
    addedAt: 0,
    songId: SONG.id,
    hymnalSlug: "sda",
    number: SONG.number,
    title: SONG.title,
    sections: SECTIONS,
  }

  it("builds a hymn item's slides from the song theme's rules", () => {
    const theme: BroadcastTheme = {
      ...BUILTIN_THEMES[1],
      song: { ...songDesignOf(BUILTIN_THEMES[1]), titleSlide: true, linesPerSlide: 2 },
    }
    const slides = slidesForItem(item, undefined, theme)
    const built = buildSongSlides(
      { song: SONG, sections: SECTIONS, id: "s1" },
      songSlideRules(theme),
    )
    expect(slides.map((s) => s.id)).toEqual(built.map((s) => s.id))
    expect(slides.map((s) => s.label)).toEqual([
      "Title",
      "Verse 1a",
      "Verse 1b",
      "Chorus a",
      "Chorus b",
      "Verse 2",
    ])
    // With no song theme, today's slides.
    expect(slidesForItem(item).map((s) => s.label)).toEqual(["Verse 1", "Chorus", "Verse 2"])
  })
})

describe("slideDeps", () => {
  const theme: BroadcastTheme = {
    ...BUILTIN_THEMES[1],
    song: {
      ...songDesignOf(BUILTIN_THEMES[1]),
      chorus: { text: { ...BUILTIN_THEMES[1].verseText }, effect: null, darkness: 40 },
    },
  }
  const [verse, chorus] = buildSongSlides(src, PLAIN_RULES).map((s) => s.render)
  const same = (a: unknown[], b: unknown[]) =>
    a.length === b.length && a.every((v, i) => Object.is(v, b[i]))

  it("leaves verse slides alone when only the chorus style changes", () => {
    const next: BroadcastTheme = {
      ...theme,
      song: { ...theme.song!, chorus: { ...theme.song!.chorus!, darkness: 60 } },
    }
    expect(same(slideDeps(theme, verse), slideDeps(next, verse))).toBe(true)
    expect(same(slideDeps(theme, chorus), slideDeps(next, chorus))).toBe(false)
  })

  it("leaves a chorus styled apart alone when the verse text changes", () => {
    const next = { ...theme, verseText: { ...theme.verseText, color: "#ff0000" } }
    expect(same(slideDeps(theme, chorus), slideDeps(next, chorus))).toBe(true)
    expect(same(slideDeps(theme, verse), slideDeps(next, verse))).toBe(false)
  })

  it("ignores the name and the save time", () => {
    const next = { ...theme, name: "Other", updatedAt: theme.updatedAt + 1 }
    expect(same(slideDeps(theme, verse), slideDeps(next, verse))).toBe(true)
  })
})
