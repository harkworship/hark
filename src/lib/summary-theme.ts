import type {
  PresentationTheme,
  SlideElement,
  SlideMaster,
  SummaryRoles,
  TextElement,
} from "@/types"

/** The summary theme a deck falls back to when none is chosen or the chosen one is gone. */
export const SUMMARY_FALLBACK_ID = "builtin-sum-notes"

/** The built-in a new summary theme starts from. */
export const SUMMARY_NEW_FROM = SUMMARY_FALLBACK_ID

export type SummaryRole = "summaryPoint" | "summaryTitle" | "summaryNumber"

/** The share of the font size a digit stands tall. Sizes the big number to a height. */
const DIGIT_HEIGHT = 0.72
/** Opacity of the big number behind the point. */
export const BIG_NUMBER_OPACITY = 0.08

export const isSummaryTheme = (t: Pick<PresentationTheme, "kind"> | null | undefined): boolean =>
  t?.kind === "summary"

/** The text box a role draws in, or null when the master has none. */
export function roleElement(master: SlideMaster, role: SummaryRole): TextElement | null {
  const el = master.elements.find((e) => e.type === "text" && e.role === role)
  return el?.type === "text" ? el : null
}

/** A master whose slides are laid out from role boxes, as opposed to one text box from its defaults. */
export const hasSummaryRoles = (master: SlideMaster): boolean =>
  roleElement(master, "summaryPoint") !== null

/** The title and number choices, with the defaults for a master that has none. */
export function rolesOf(master: SlideMaster): SummaryRoles {
  const s = master.summary
  const title = s?.title === "top" || s?.title === "bottom" ? s.title : "off"
  const number = s?.number === "with-title" || s?.number === "big" ? s.number : "off"
  // With title needs a title to sit in.
  return {
    title,
    number: number === "with-title" && title === "off" ? "off" : number,
    caps: !!s?.caps,
  }
}

/** The master's point text size, the size a point is split for. Falls back to the text default. */
export function pointSizeOf(master: SlideMaster, fallback: number): number {
  return roleElement(master, "summaryPoint")?.fontSize ?? master.textDefaults.fontSize ?? fallback
}

/** Master items that are not summary roles. These stay on the deck's master. */
export const withoutRoles = (master: SlideMaster): SlideMaster => ({
  ...master,
  elements: master.elements.filter((e) => !(e.type === "text" && isRole(e.role))),
})

export const isRole = (role: unknown): role is SummaryRole =>
  role === "summaryPoint" || role === "summaryTitle" || role === "summaryNumber"

export interface SummaryFill {
  /** The point's words, or one part of them. */
  text: string
  /** The size the words were split for. */
  fontSize: number
  /** The point's place in the sermon, from 1. */
  number: number
  /** The sermon's title. Empty when it has none. */
  title: string
}

/** The words of the title line. Never says how many points there are. */
export function titleLine(roles: SummaryRoles, title: string, number: number): string {
  const parts = [title.trim()]
  if (roles.number === "with-title") parts.push(`Point ${number}`)
  const line = parts.filter(Boolean).join(" · ")
  return roles.caps ? line.toUpperCase() : line
}

/** Where the big number sits: as tall as the point box and the title box together. */
export function bigNumberBox(
  master: SlideMaster,
): { y: number; h: number; fontSize: number } | null {
  const point = roleElement(master, "summaryPoint")
  if (!point) return null
  const title = rolesOf(master).title !== "off" ? roleElement(master, "summaryTitle") : null
  const top = Math.min(point.y, title?.y ?? point.y)
  const bottom = Math.max(point.y + point.h, title ? title.y + title.h : 0)
  const tall = bottom - top
  const fontSize = Math.max(12, Math.round(tall / DIGIT_HEIGHT))
  return { y: Math.round(top + tall / 2 - fontSize / 2), h: fontSize, fontSize }
}

/**
 * The text boxes of one summary slide, in the master's 1920 by 1080 space.
 * A role set to Off, or with no box in the master, is left out.
 */
export function fillRoles(master: SlideMaster, id: string, fill: SummaryFill): TextElement[] {
  const roles = rolesOf(master)
  const out: TextElement[] = []
  const point = roleElement(master, "summaryPoint")
  if (!point) return out
  const number = roleElement(master, "summaryNumber")
  if (roles.number === "big" && number) {
    const box = bigNumberBox(master)!
    out.push({
      ...number,
      id: `${id}-number`,
      ...box,
      opacity: BIG_NUMBER_OPACITY,
      text: String(fill.number),
      paragraphs: undefined,
      lineHeight: 1,
      locked: false,
    })
  }
  out.push({
    ...point,
    id: `${id}-text`,
    fontSize: fill.fontSize,
    text: fill.text,
    paragraphs: undefined,
    locked: false,
  })
  const title = roleElement(master, "summaryTitle")
  const line = titleLine(roles, fill.title, fill.number)
  if (roles.title !== "off" && title && line) {
    out.push({ ...title, id: `${id}-title`, text: line, paragraphs: undefined, locked: false })
  }
  return out
}

/** Role boxes are drawn by the slide, so the master's own copies leave the deck's master. */
export function deckMaster(master: SlideMaster): SlideMaster {
  return hasSummaryRoles(master) ? withoutRoles(master) : master
}

/** The summary theme to use for an id: that theme when it is a summary theme, else Notes. */
export function resolveSummaryTheme(
  themes: readonly PresentationTheme[],
  id: string | null | undefined,
): PresentationTheme | null {
  const pick = id ? themes.find((t) => t.id === id && isSummaryTheme(t)) : undefined
  return pick ?? themes.find((t) => t.id === SUMMARY_FALLBACK_ID) ?? null
}

/** A deck's look: its own pick when that theme is still there, else the Settings pick, else Notes. */
export function pickSummaryTheme(
  themes: readonly PresentationTheme[],
  own: string | null | undefined,
  settingsId: string | null | undefined,
): PresentationTheme | null {
  const mine = own ? themes.find((t) => t.id === own && isSummaryTheme(t)) : undefined
  return mine ?? resolveSummaryTheme(themes, settingsId)
}

/** The id `resolveSummaryTheme` lands on, or null when not even Notes is there. */
export const resolvedSummaryId = (
  themes: readonly PresentationTheme[],
  id: string | null | undefined,
): string | null => resolveSummaryTheme(themes, id)?.id ?? null

/** Move the title above or below the point box, or turn it off. The number follows its own rule. */
export function withTitleMode(master: SlideMaster, to: SummaryRoles["title"]): SlideMaster {
  const roles = rolesOf(master)
  const point = roleElement(master, "summaryPoint")
  const title = roleElement(master, "summaryTitle")
  let elements = master.elements
  if (to !== "off" && point && title) {
    const gap = 24
    const y = to === "top" ? point.y - title.h - gap : point.y + point.h + gap
    elements = elements.map((e) => (e.id === title.id ? { ...e, y: Math.max(0, y) } : e))
  }
  const number = to === "off" && roles.number === "with-title" ? "off" : roles.number
  return { ...master, elements, summary: { ...roles, title: to, number } }
}

export function withNumberMode(master: SlideMaster, to: SummaryRoles["number"]): SlideMaster {
  const roles = rolesOf(master)
  // With title needs the title on. The control is greyed out, this keeps a stray call honest.
  const number = to === "with-title" && roles.title === "off" ? "off" : to
  return { ...master, summary: { ...roles, number } }
}

/** "Notes copy", then "Notes copy 2" and so on, so names stay apart. */
export function copyThemeName(name: string, themes: readonly { name: string }[]): string {
  const taken = new Set(themes.map((t) => t.name))
  for (let n = 1; ; n++) {
    const next = n === 1 ? `${name} copy` : `${name} copy ${n}`
    if (!taken.has(next)) return next
  }
}

/** The themes a deck can use, without the summary ones. A theme saved with no kind is one of these. */
export const presentationThemes = (themes: readonly PresentationTheme[]): PresentationTheme[] =>
  themes.filter((t) => !t.kind || t.kind === "presentation")

/** The themes a sermon summary can use. */
export const summaryThemes = (themes: readonly PresentationTheme[]): PresentationTheme[] =>
  themes.filter(isSummaryTheme)

/** The master's elements as the Studio shows them: each role filled with a sample, Off roles hidden. */
export function sampleElements(master: SlideMaster, fill: SummaryFill): SlideElement[] {
  const filled = new Map(fillRoles(master, "s", fill).map((e) => [e.role, e]))
  return master.elements.map((el) => {
    if (!isRole(el.role)) return el
    const f = filled.get(el.role)
    if (!f || el.type !== "text") return { ...el, hidden: true }
    if (el.role === "summaryNumber") return { ...f, id: el.id, locked: true }
    return { ...el, text: f.text, fontSize: f.fontSize, paragraphs: undefined }
  })
}
