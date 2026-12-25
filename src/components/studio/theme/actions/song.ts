/** What only a song theme has: its chorus, title and the hymn on show. */
import type {
  ThemeSongDesign,
  SongLayoutId,
  BroadcastTheme,
  SongChorusStyle,
} from "@/types/broadcast"
import { songDesignOf } from "@/lib/song-style"
import type { SongLetterCase } from "@/lib/song-style"
import { themeUi, previewSize } from "../studio-ui"
import { firstSlide, SAMPLE_HYMN, hymnSlides } from "../hymn"
import type { Song } from "@/types"
import { edit, draft } from "./edit"
import { setReference } from "./text"
import { scheduleMeasure } from "./readability"

let rebuildTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Split the hymn again once edits settle. A bigger size or a smaller box can
 * make a section too long to read on one slide, and measuring every section
 * on each step of a drag would slow it.
 */
export function scheduleRebuild(delay = 120): void {
  if (rebuildTimer) clearTimeout(rebuildTimer)
  rebuildTimer = setTimeout(rebuildHymn, delay)
}

export function cancelRebuild(): void {
  if (rebuildTimer) clearTimeout(rebuildTimer)
  rebuildTimer = null
}

// Songs

/** Change the song look. Themes saved before the Song designer start from the defaults. */
export function setSong(patch: Partial<ThemeSongDesign>, record = true): void {
  edit((t) => ({ ...t, song: { ...songDesignOf(t), ...patch } }), record)
}

/**
 * Place the words with a layout. With choruses kept apart, only verses move.
 * The layout sets where the words sit, so a moved block and a forced
 * alignment go back to the layout's own.
 */
export function setSongLayout(layout: SongLayoutId): void {
  edit((t) => withSongLayout(t, layout))
}

export function withSongLayout(t: BroadcastTheme, layout: SongLayoutId): BroadcastTheme {
  const d = songDesignOf(t)
  const chorus = d.chorus && {
    ...d.chorus,
    text: { ...d.chorus.text, horizontalAlign: undefined },
  }
  return {
    ...t,
    song: { ...d, layout, chorus, ownArea: undefined },
    layout: { ...t.layout, anchor: "center", offsetX: 0, offsetY: 0 },
    verseText: { ...t.verseText, horizontalAlign: undefined },
  }
}

/** On: choruses follow the verse layout. Off: choruses stay on the layout they have now. */
export function setIncludeChoruses(on: boolean): void {
  edit((t) => {
    const d = songDesignOf(t)
    return { ...t, song: { ...d, chorusLayout: on ? null : (d.chorusLayout ?? d.layout) } }
  })
}

/** A chorus style that starts as a copy of the verse style. */
function chorusFrom(t: BroadcastTheme): SongChorusStyle {
  return {
    text: { ...t.verseText },
    effect: t.textEffect ? { ...t.textEffect } : null,
    darkness: null,
  }
}

/** On: choruses look like verses. Off: the chorus gets its own style, starting from the verses. */
export function setSameAsVerses(same: boolean): void {
  edit((t) => ({ ...t, song: { ...songDesignOf(t), chorus: same ? null : chorusFrom(t) } }))
}

/** Put the chorus style back to a copy of the verses, still styled apart. */
export function resetChorus(): void {
  setSameAsVerses(false)
}

export function setChorus(patch: Partial<SongChorusStyle>, record = true): void {
  edit((t) => {
    const d = songDesignOf(t)
    return { ...t, song: { ...d, chorus: { ...(d.chorus ?? chorusFrom(t)), ...patch } } }
  }, record)
}

export type SongPart = "verses" | "chorus" | "title"

/** As written, CAPITALS or Title Case, for the verses, the chorus or the title. */
export function setLetterCase(part: SongPart, letterCase: SongLetterCase): void {
  if (part === "title") {
    setReference({ textTransform: letterCase, uppercase: false })
  } else if (part === "chorus") {
    edit((t) => {
      const d = songDesignOf(t)
      const c = d.chorus ?? chorusFrom(t)
      return {
        ...t,
        song: { ...d, chorus: { ...c, text: { ...c.text, textTransform: letterCase } } },
      }
    })
  } else {
    edit((t) => ({ ...t, verseText: { ...t.verseText, textTransform: letterCase } }))
  }
}

/** Show a slide of the hymn on the stage. */
export function showSlide(index: number): void {
  const { samples } = themeUi.get()
  if (index < 0 || index >= samples.length) return
  themeUi.set({ sample: index })
}

/** Step to the next or previous slide, wrapping round. */
export function stepSlide(dir: 1 | -1): void {
  const { samples, sample } = themeUi.get()
  if (!samples.length) return
  themeUi.set({ sample: (sample + dir + samples.length) % samples.length })
}

/** Show the first verse, or the first chorus. False when the hymn has none. */
export function showPart(chorus: boolean): boolean {
  const i = firstSlide(themeUi.get().samples, chorus)
  if (i < 0) return false
  themeUi.set({ sample: i })
  return true
}

/** Show a hymn's slides on the stage. Without a song, the built-in sample. */
export function showHymn(song: Song | null): void {
  const sample = !song || !song.sections.length
  const s = sample ? SAMPLE_HYMN : song
  const samples = hymnSlides(s, sample, draft(), previewSize())
  themeUi.set({
    samples,
    hymn: { title: s.title, number: s.number, sample, song: s },
    // The first verse, not the title slide: that is what most edits are for.
    sample: Math.max(0, firstSlide(samples, false)),
    readability: samples.map(() => null),
    fit: null,
  })
  scheduleMeasure(0)
}

/**
 * Build the hymn's slides again after the slide settings, the size or the
 * screen changed. The stage stays on the same section, or the title slide
 * when it was on that. Slides that come out the same are kept.
 */
export function rebuildHymn(): void {
  cancelRebuild()
  const { hymn, samples, sample } = themeUi.get()
  if (!hymn) return
  const next = hymnSlides(hymn.song, hymn.sample, draft(), previewSize())
  if (next.length === samples.length && next.every((s, i) => s.id === samples[i]!.id)) return
  const was = samples[sample]
  const same = next.findIndex((s) => s.id === was?.id)
  const section = next.findIndex((s) => s.section === was?.section)
  themeUi.set({
    samples: next,
    sample: Math.max(0, same >= 0 ? same : section),
    readability: next.map(() => null),
  })
}
