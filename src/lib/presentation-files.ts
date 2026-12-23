import { invoke } from "@tauri-apps/api/core"
import { save } from "@tauri-apps/plugin-dialog"
import { notify } from "@/engine/notify"
import type { Presentation } from "@/types"
import { PRESENTATION_VERSION } from "@/types/presentation"
import { fileBytes } from "@/lib/file-base64"
import { moveMedia } from "@/lib/media-move"
import { migratePresentation } from "@/lib/presentation-migrate"
import { isPresentation } from "@/lib/saved-shape"
import { defaultMaster } from "@/stores/presentation-store"

/**
 * `.harkpres` is one deck in one file. The file is a zip that holds the deck
 * and every picture, video and font it uses, so it opens the same on another
 * computer. The Rust side packs and unpacks it (`harkpres_export` and
 * `harkpres_import`). Files from before that were plain JSON with pictures
 * embedded as base64, and they still open. PowerPoint-rendered decks
 * (`deck.source`) point at local render PNGs and don't travel, so callers
 * should refuse to export them.
 */

const HARKPRES_FILTER = { name: "Hark Presentation", extensions: ["harkpres"] }

const NEWER_HARK = "This deck was made with a newer Hark. Update Hark to open it."
const NOT_A_DECK =
  "That file isn't a Hark deck, or it is damaged. Export the deck again from the computer it came from."

/** What the backend says about an export. */
export interface ExportResult {
  fontsPacked: string[]
  fontsLeftOut: { family: string; reason: "licence" | "too big" | "not found" }[]
  /** Files the deck names that are gone, so they are not in the file. */
  missing: number
}

interface Opened {
  deck: string
  fonts: string[]
  newFonts: number
  /** Pictures with more pixels than Hark draws, which stayed out. */
  leftOut: number
}

/** Drop fields that don't travel with a shared file (local render paths). */
function portableDeck(deck: Presentation): Omit<Presentation, "source"> {
  const rest = { ...deck }
  delete rest.source
  return rest
}

/** Adopt a parsed deck as a fresh library item (new id + timestamps). */
function adoptDeck(parsed: Presentation): Presentation {
  const now = Date.now()
  const rest = { ...parsed }
  delete rest.source
  return { ...rest, id: crypto.randomUUID(), createdAt: now, updatedAt: now }
}

/**
 * Turn the deck text from the backend into a library deck: check it is a deck
 * Hark can open, bring it up to date like a deck loaded at start, give it a
 * new id and move any pictures still embedded (an older file) into the store.
 */
async function toLibraryDeck(text: string): Promise<Presentation> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(NOT_A_DECK)
  }
  if (!isPresentation(parsed)) throw new Error(NOT_A_DECK)
  const deck = parsed as Presentation
  if (typeof deck.version === "number" && deck.version > PRESENTATION_VERSION) {
    throw new Error(NEWER_HARK)
  }
  const current = migratePresentation(deck, defaultMaster)
  return (await moveMedia(adoptDeck(current))).value
}

/** What to tell the operator about pictures that were too big, if any were. */
function tooBigNote(pictures: number): string | undefined {
  if (!pictures) return undefined
  const said =
    pictures === 1
      ? "1 picture was too big to show, so it was"
      : `${pictures} pictures were too big to show, so they were`
  return `${said} left out. Check the deck before the service.`
}

/**
 * Open a `.harkpres` file into a fresh library deck, from its path or, for a
 * dropped file, which has none, its bytes. The pictures, videos and fonts in it
 * go where Hark keeps them. `leftOut` says what didn't come in.
 */
export async function openHarkpres(
  file: string | File,
): Promise<{ deck: Presentation; leftOut?: string }> {
  const opened =
    typeof file === "string"
      ? await invoke<Opened>("harkpres_import", { path: file })
      : await invoke<Opened>("harkpres_import_bytes", await fileBytes(file))
  return { deck: await toLibraryDeck(opened.deck), leftOut: tooBigNote(opened.leftOut) }
}

function list(names: string[]): string {
  if (names.length < 2) return names.join("")
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

/** What an export left out, in plain words. Empty when everything went in. */
export function exportNotes(result: ExportResult): string[] {
  const notes: string[] = []
  const left = (reason: ExportResult["fontsLeftOut"][number]["reason"]) =>
    result.fontsLeftOut.filter((f) => f.reason === reason).map((f) => f.family)
  const say = (families: string[], why: string) => {
    if (families.length === 0) return
    const one = families.length === 1
    notes.push(
      `The font${one ? "" : "s"} ${list(families)} ${one ? "stays" : "stay"} on this computer ${why}`,
    )
  }
  say(left("licence"), "because the licence doesn't allow sharing.")
  say(left("too big"), "because the font files are too big to put in the file.")
  // Usually a font a PowerPoint deck names that this computer never had. The
  // deck already shows in another font here, and will on the other computer
  // unless it has the font.
  const notFound = left("not found")
  if (notFound.length > 0) {
    const one = notFound.length === 1
    notes.push(
      `Hark couldn't find the font${one ? "" : "s"} ${list(notFound)} on this computer, so ${one ? "it isn't" : "they aren't"} in the file.`,
    )
  }
  if (result.missing > 0) {
    notes.push(
      result.missing === 1
        ? "1 picture or video was missing and isn't in the file."
        : `${result.missing} pictures or videos were missing and aren't in the file.`,
    )
  }
  return notes
}

/** Tell the operator how an export went. Anything left out makes it a warning. */
export function reportExport(title: string, result: ExportResult) {
  const notes = exportNotes(result)
  if (notes.length === 0) notify.success(`Exported “${title}”`)
  else notify.warn(`Exported “${title}”`, { detail: notes.join(" ") })
}

/** Export a deck to a `.harkpres` file via the native save dialog. Null if the operator cancelled. */
export async function exportPresentation(deck: Presentation): Promise<ExportResult | null> {
  const safeName = deck.title.replace(/[^a-zA-Z0-9-_ ]/g, "").trim() || "presentation"
  const path = await save({
    defaultPath: `${safeName}.harkpres`,
    filters: [HARKPRES_FILTER],
  })
  if (!path) return null
  const busy = notify.busy(`Saving “${deck.title}”…`)
  try {
    return await invoke<ExportResult>("harkpres_export", {
      path,
      deck: JSON.stringify(portableDeck(deck)),
    })
  } finally {
    busy.done()
  }
}
