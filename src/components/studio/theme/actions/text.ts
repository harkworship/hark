/** The verse, chorus and reference text of a theme. */
import type { BroadcastTheme, ThemeTextEffect } from "@/types/broadcast"
import { chorusOnShow, themeUi } from "../studio-ui"
import { songDesignOf } from "@/lib/song-style"
import { draft, edit } from "./edit"

// Field helpers

export type TextRole = "verse" | "reference"

/** The verse text and its effect: what the text tools work on. */
export interface Words {
  verseText: BroadcastTheme["verseText"]
  textEffect: ThemeTextEffect | null
}

/**
 * True when the text tools edit the chorus style: the Song designer shows a
 * chorus and choruses are styled apart from verses.
 */
export function editsChorus(t: BroadcastTheme | null = draft()): boolean {
  return chorusOnShow(themeUi.get()) && !!t?.song?.chorus
}

/** The words the text tools see: the chorus style on a chorus styled apart. */
export function wordsOf(t: BroadcastTheme, chorus = editsChorus(t)): Words {
  const c = chorus ? t.song?.chorus : null
  if (c) return { verseText: c.text, textEffect: c.effect }
  return { verseText: t.verseText, textEffect: t.textEffect ?? null }
}

/** Change the words, landing on the chorus style when that is what the tools edit. */
export function editWords(
  recipe: (w: Words, t: BroadcastTheme) => Partial<Words>,
  record = true,
): void {
  const chorus = editsChorus()
  edit((t) => {
    const c = chorus ? t.song?.chorus : null
    if (!c) return { ...t, ...recipe(wordsOf(t, false), t) }
    const w = { verseText: c.text, textEffect: c.effect, ...recipe(wordsOf(t, true), t) }
    return {
      ...t,
      song: { ...songDesignOf(t), chorus: { ...c, text: w.verseText, effect: w.textEffect } },
    }
  }, record)
}

export function setVerse(patch: Partial<BroadcastTheme["verseText"]>, record = true): void {
  editWords((w) => ({ verseText: { ...w.verseText, ...patch } }), record)
}

export function setReference(patch: Partial<BroadcastTheme["reference"]>, record = true): void {
  edit((t) => ({ ...t, reference: { ...t.reference, ...patch } }), record)
}

/** Patch the fields both text roles share. */
export function setRole(
  role: TextRole,
  patch: Partial<BroadcastTheme["verseText"] & BroadcastTheme["reference"]>,
  record = true,
): void {
  if (role === "verse") setVerse(patch, record)
  else setReference(patch, record)
}
