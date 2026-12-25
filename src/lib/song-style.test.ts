import { describe, expect, it } from "vitest"
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import { BUILTIN_THEMES } from "./builtin-themes"
import { normalizeTheme } from "./theme-normalize"
import { sectionToRenderData } from "./hymn-pairing"
import {
  defaultSongDesign,
  fitChip,
  fitFontSize,
  footerText,
  isChorusKind,
  keepOwnArea,
  layoutFor,
  letterCaseOf,
  ownAreaBox,
  SONG_MIN_PT,
  songBoxes,
  songDesignOf,
  songSlideTheme,
  splitColumns,
  titleCase,
} from "./song-style"

const base = BUILTIN_THEMES[0]

const slide = (kind: string): VerseRenderData => ({
  reference: "x",
  segments: [{ text: "Sing the wondrous love of Jesus" }],
  song: { kind, label: kind === "verse" ? "Verse 1" : "Chorus", title: "Hymn", number: 633 },
})

const chorusStyled: BroadcastTheme = {
  ...base,
  song: {
    ...defaultSongDesign(base),
    chorus: {
      text: { ...base.verseText, color: "#ffd166", textTransform: "uppercase" },
      effect: null,
      darkness: 70,
    },
  },
}

describe("fitFontSize", () => {
  // Words of a given "length" fit when size * length <= 4000.
  const fitsFor = (length: number) => (size: number) => size * length <= 4000

  it("keeps the layout size when the words fit", () => {
    expect(fitFontSize(40, SONG_MIN_PT, fitsFor(50))).toEqual({
      layout: 40,
      size: 40,
      overflow: false,
    })
  })

  it("shrinks to the biggest whole size that fits", () => {
    // 4000 / 110 = 36.4, so 36 fits and 37 does not.
    expect(fitFontSize(40, SONG_MIN_PT, fitsFor(110))).toEqual({
      layout: 40,
      size: 36,
      overflow: false,
    })
  })

  it("never goes below 24 pt, and says when even that runs over", () => {
    const fit = fitFontSize(40, SONG_MIN_PT, fitsFor(400))
    expect(fit).toEqual({ layout: 40, size: 24, overflow: true })
  })

  it("lands on exactly 24 pt when that is the first size that fits", () => {
    // 4000 / 166 = 24.1
    expect(fitFontSize(40, SONG_MIN_PT, fitsFor(166))).toEqual({
      layout: 40,
      size: 24,
      overflow: false,
    })
  })

  it("never grows a layout size that is already under the floor", () => {
    expect(fitFontSize(20, SONG_MIN_PT, () => false)).toEqual({
      layout: 20,
      size: 20,
      overflow: true,
    })
  })

  it("asks only a handful of sizes", () => {
    let asked = 0
    fitFontSize(200, SONG_MIN_PT, (s) => {
      asked++
      return s <= 77
    })
    expect(asked).toBeLessThanOrEqual(10)
  })
})

describe("fitChip", () => {
  it("names both sizes when the words shrank", () => {
    expect(fitChip({ layout: 40, size: 36, overflow: false })).toBe(
      "Layout 40 pt · Fitted to 36 pt",
    )
  })
  it("is empty when nothing shrank", () => {
    expect(fitChip({ layout: 40, size: 40, overflow: false })).toBeNull()
  })
  it("says when the words are still too long at the floor", () => {
    expect(fitChip({ layout: 40, size: 24, overflow: true })).toBe(
      "Layout 40 pt · Too long at 24 pt",
    )
  })
})

describe("chorus style", () => {
  it("counts a refrain as a chorus", () => {
    expect(isChorusKind("refrain")).toBe(true)
    expect(isChorusKind("chorus")).toBe(true)
    expect(isChorusKind("verse")).toBe(false)
    expect(isChorusKind("bridge")).toBe(false)
  })

  it("gives a chorus slide the chorus text, effect and darkness", () => {
    const t = songSlideTheme(chorusStyled, slide("refrain"))
    expect(t.verseText.color).toBe("#ffd166")
    expect(t.verseText.textTransform).toBe("uppercase")
    expect(t.background.adjust?.darken).toBe(70)
  })

  it("leaves verse slides alone", () => {
    expect(songSlideTheme(chorusStyled, slide("verse"))).toBe(chorusStyled)
  })

  it("leaves choruses alone when they are the same as verses", () => {
    const same = { ...base, song: defaultSongDesign(base) }
    expect(songSlideTheme(same, slide("chorus"))).toBe(same)
  })

  it("gives the same theme when run twice", () => {
    const once = songSlideTheme(chorusStyled, slide("chorus"))
    expect(songSlideTheme(once, slide("chorus"))).toEqual(once)
  })

  it("uses the chorus layout only on choruses", () => {
    const d = {
      ...defaultSongDesign(base),
      layout: "centred" as const,
      chorusLayout: "lower-third" as const,
    }
    expect(layoutFor(d, slide("chorus"))).toBe("lower-third")
    expect(layoutFor(d, slide("verse"))).toBe("centred")
    expect(layoutFor({ ...d, chorusLayout: null }, slide("chorus"))).toBe("centred")
  })
})

describe("song slides from the hymnal", () => {
  it("tell the output the section kind, label, title and number", () => {
    const data = sectionToRenderData(
      {
        id: 1,
        number: 633,
        title: "When We All Get to Heaven",
        collection: "SDA",
        hymnalSlug: "sda",
      },
      { position: 2, label: "Refrain", kind: "refrain", text: "When we all get to heaven" },
    )
    expect(data.song).toEqual({
      kind: "refrain",
      label: "Refrain",
      title: "When We All Get to Heaven",
      number: 633,
    })
    expect(footerText(data.song!)).toBe("When We All Get to Heaven · Hymn 633")
  })
})

describe("letter case", () => {
  it("capitalises each word without breaking contractions", () => {
    expect(titleCase("o'er the land of heav'n we sing")).toBe("O'er The Land Of Heav'n We Sing")
  })
  it("keeps line breaks", () => {
    expect(titleCase("sing the wondrous\nlove of jesus")).toBe("Sing The Wondrous\nLove Of Jesus")
  })
  it("names the case a theme sets, and anything else as written", () => {
    expect(letterCaseOf("uppercase")).toBe("uppercase")
    expect(letterCaseOf("capitalize")).toBe("capitalize")
    expect(letterCaseOf("lowercase")).toBe("none")
    expect(letterCaseOf(undefined)).toBe("none")
  })
})

describe("layouts", () => {
  it("split lines into two columns, the odd line on the left", () => {
    expect(splitColumns("a\nb\nc")).toEqual(["a\nb", "c"])
    expect(splitColumns("one line")).toEqual(["one line", ""])
  })

  it("keep the words above the footer and inside the screen edge", () => {
    for (const id of [
      "centred",
      "lower-third",
      "split-title",
      "large-centred",
      "left-aligned",
      "two-columns",
    ] as const) {
      const b = songBoxes(id, 1920, 1080, true)
      expect(b.lyrics.y + b.lyrics.height).toBeLessThanOrEqual(b.footer.y)
      expect(b.lyrics.x).toBeGreaterThanOrEqual(1920 * 0.05)
      expect(b.lyrics.x + b.lyrics.width).toBeLessThanOrEqual(1920 * 0.95 + 0.001)
    }
  })

  it("place the title column only for Split with title", () => {
    expect(songBoxes("split-title", 1920, 1080, true).column).not.toBeNull()
    expect(songBoxes("centred", 1920, 1080, true).column).toBeNull()
    expect(songBoxes("lower-third", 1920, 1080, true).band).not.toBeNull()
    expect(songBoxes("large-centred", 1920, 1080, true).sizeFactor).toBeGreaterThan(1)
  })
})

describe("saved themes", () => {
  it("load song themes saved before the Song designer, with the default song look", () => {
    const old = JSON.parse(JSON.stringify(base)) as BroadcastTheme
    delete old.song
    const t = normalizeTheme(old)
    expect(t.song).toBeUndefined()
    // Choruses start on the verse layout, so Include choruses starts off.
    // No title slide and no line limit keep today's slides.
    expect(songDesignOf(t)).toEqual({
      layout: "centred",
      chorusLayout: "centred",
      autoFit: true,
      footer: true,
      verseTag: false,
      chorusTag: false,
      chorus: null,
      titleSlide: false,
      linesPerSlide: null,
    })
  })

  it("start a bottom theme on the Lower third", () => {
    const low = { ...base, layout: { ...base.layout, anchor: "bottom-center" as const } }
    expect(songDesignOf(low).layout).toBe("lower-third")
  })

  it("fill in a half-written song look and drop what can't draw", () => {
    const raw = {
      ...base,
      song: {
        layout: "spiral",
        chorusLayout: "lower-third",
        footer: false,
        chorus: { text: { color: "#ff0000" }, effect: { kind: "sparkle" }, darkness: 400 },
      },
    } as unknown as BroadcastTheme
    const t = normalizeTheme(raw)
    expect(t.song?.layout).toBe("centred")
    expect(t.song?.chorusLayout).toBe("lower-third")
    expect(t.song?.footer).toBe(false)
    expect(t.song?.autoFit).toBe(true)
    expect(t.song?.chorus?.text.color).toBe("#ff0000")
    expect(t.song?.chorus?.text.fontFamily).toBe(base.verseText.fontFamily)
    expect(t.song?.chorus?.effect).toBeNull()
    expect(t.song?.chorus?.darkness).toBe(100)
  })

  it("keep a theme's own text area through a save and load", () => {
    const old = { ...JSON.parse(JSON.stringify(base)), builtin: false } as BroadcastTheme
    delete old.song
    const kept = keepOwnArea(old)
    expect(kept.song?.ownArea).toBe(true)
    const reloaded = normalizeTheme(JSON.parse(JSON.stringify(kept)) as BroadcastTheme)
    expect(reloaded.song?.ownArea).toBe(true)
  })

  it("place the own text area inside the theme's padding", () => {
    const theme: BroadcastTheme = {
      ...base,
      layout: {
        ...base.layout,
        anchor: "top-left",
        backgroundWidth: 100,
        backgroundHeight: 100,
        textAreaWidth: 50,
        textAreaHeight: 50,
        padding: { top: 40, right: 20, bottom: 30, left: 80 },
      },
    }
    expect(ownAreaBox(theme)).toEqual({ x: 80, y: 40, width: 960 - 100, height: 540 - 70 })
  })

  it("drop a chorus style with no text, so choruses look like verses", () => {
    const raw = { ...base, song: { layout: "centred", chorus: { effect: null } } }
    expect(normalizeTheme(raw as unknown as BroadcastTheme).song?.chorus).toBeNull()
  })
})
