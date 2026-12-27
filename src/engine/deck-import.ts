/**
 * Bringing decks into the library: `.pptx` and `.harkpres` files, picked or
 * dropped. Every file goes in or fails on its own, so one bad file never costs
 * the operator the others, and one message at the end speaks for all of them.
 */
import { invoke } from "@tauri-apps/api/core"
import { errorText } from "@/lib/error-text"
import { fileBytes, sendFile } from "@/lib/file-bytes"
import { openHarkpres } from "@/lib/presentation-files"
import { defaultMaster, usePresentationStore } from "@/stores/presentation-store"
import type { Presentation } from "@/types"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { afterDeckCleanup } from "./deck-folders"
import { renderedSlides, renderedSource, type RenderedDeck } from "./deck-render"
import { notify } from "./notify"

/** A picked file's path, or a dropped file, which has none. */
type DeckFile = string | File

interface Imported {
  deck: Presentation
  /** How it came in, which is the message's second line when all is well. */
  how: string
  /** What had to stay out. */
  leftOut?: string
}

const RENDERED =
  "Rendered with PowerPoint, exactly as authored. Use Edit in PowerPoint to change it."
const CONVERTED = "Imported as editable slides."
const HARKPRES = "Loaded from a shared .harkpres file."

const nameOf = (file: DeckFile) =>
  typeof file === "string" ? file.replace(/.*[\\/]/, "") : file.name

const titleOf = (file: DeckFile) => nameOf(file).replace(/\.[^.]+$/, "") || "Presentation"

const isKind = (file: DeckFile, kind: "pptx" | "harkpres") =>
  nameOf(file).toLowerCase().endsWith(`.${kind}`)

/** Turn a Rust render result into a library `Presentation` (image-slide deck). */
function deckFromRender(r: RenderedDeck, title: string): Presentation {
  const now = Date.now()
  return {
    id: r.id,
    title,
    size: { w: SLIDE_W, h: SLIDE_H },
    master: defaultMaster(),
    slides: renderedSlides(r.slidePaths, r.id, now),
    source: renderedSource(r, now),
    createdAt: now,
    updatedAt: now,
  }
}

/** Turn the converter's JSON into a library deck, with its note on what it left out. */
function deckFromConverter(json: string, title: string): Imported {
  const { importNote, ...deck } = JSON.parse(json) as Presentation & { importNote?: unknown }
  const now = Date.now()
  return {
    deck: { ...deck, id: crypto.randomUUID(), title, createdAt: now, updatedAt: now },
    how: CONVERTED,
    leftOut: typeof importNote === "string" ? importNote : undefined,
  }
}

/**
 * The most the window takes in of a dropped deck. A picked `.pptx` stops here too
 * (`MAX_COMPRESSED` in `hark-pptx`), but Rust reads a picked `.harkpres` as it goes.
 */
const MAX_DROPPED = 2 * 1024 ** 3

/** Refuse a dropped deck the window has no room for, before any of it is read. */
function checkSize(file: DeckFile) {
  if (typeof file === "string" || file.size <= MAX_DROPPED) return
  throw new Error(
    isKind(file, "pptx")
      ? "This deck is too large to open."
      : "This deck is too large to drop. Use Import to add it.",
  )
}

/** Sends one `.pptx` to a command: its path, or a dropped file's bytes, which are read once. */
type Send = <T>(command: "render_pptx" | "import_pptx") => Promise<T>

async function senderOf(file: DeckFile): Promise<Send> {
  if (typeof file === "string") return (command) => invoke(command, { path: file })
  const bytes = await fileBytes(file)
  return (command) => sendFile(`${command}_bytes` as const, file.name, bytes)
}

/** Draw a `.pptx` with PowerPoint. */
async function render(send: Send, title: string): Promise<Imported> {
  const rendered = await send<RenderedDeck>("render_pptx")
  return { deck: deckFromRender(rendered, title), how: RENDERED }
}

/** Make a `.pptx` into editable slides with Hark's own converter. */
async function convert(send: Send, title: string): Promise<Imported> {
  return deckFromConverter(await send<string>("import_pptx"), title)
}

/**
 * Convert a deck PowerPoint is here for but failed on, and say so. When that fails too,
 * PowerPoint's reason is the one to give: it is the program the operator can look in.
 */
async function convertAfter(failure: unknown, send: Send, title: string): Promise<Imported> {
  let deck: Imported
  try {
    deck = await convert(send, title)
  } catch (err) {
    console.error("[decks] the converter couldn't open it either", err)
    throw failure
  }
  const why = errorText(failure)
  // After a stopped export (`cleanup_note` in Rust) PowerPoint may still need closing.
  const what = why.includes("Hark stopped the export")
    ? `${why} The deck came in as editable slides.`
    : "PowerPoint couldn't export this deck, so it came in as editable slides."
  return { ...deck, leftOut: `${what} ${deck.leftOut ?? "Check the deck before the service."}` }
}

/**
 * Opens `.pptx` files one after another: with PowerPoint, or with Hark's own converter for
 * a deck PowerPoint fails on, and for all of them once PowerPoint turns out not to be there.
 */
function pptxOpener(): (file: DeckFile) => Promise<Imported> {
  let powerPoint = true
  return async (file) => {
    const title = titleOf(file)
    const send = await senderOf(file)
    if (!powerPoint) return convert(send, title)
    await afterDeckCleanup()
    try {
      return await render(send, title)
    } catch (err) {
      powerPoint = !String(err).includes("POWERPOINT_UNAVAILABLE")
      if (!powerPoint) return convert(send, title)
      console.error("[decks] PowerPoint couldn't export it", err)
      return convertAfter(err, send, title)
    }
  }
}

/**
 * Import these files into the library and say how it went. Other kinds of file are skipped.
 * Returns the decks that came in.
 */
export async function importDecks(files: DeckFile[]): Promise<Presentation[]> {
  // Hark's own decks first: PowerPoint can take a while over the others.
  const harkpres = files.filter((f) => isKind(f, "harkpres"))
  const all = [...harkpres, ...files.filter((f) => isKind(f, "pptx"))]
  if (all.length === 0) return []
  const openPptx = pptxOpener()
  const imported: Imported[] = []
  const failed: { name: string; why: string }[] = []
  const busy = notify.busy(all.length === 1 ? "Opening the deck…" : `Opening ${all.length} decks…`)
  for (const file of all) {
    try {
      checkSize(file)
      imported.push(
        isKind(file, "pptx")
          ? await openPptx(file)
          : { ...(await openHarkpres(file)), how: HARKPRES },
      )
    } catch (err) {
      console.error("[decks] import failed", err)
      failed.push({ name: nameOf(file), why: errorText(err) })
    }
  }
  busy.done()
  const decks = imported.map((i) => i.deck)
  if (decks.length > 0) usePresentationStore.getState().addItems(decks)
  report(imported, failed)
  return decks
}

const presentations = (n: number) => `${n} presentation${n === 1 ? "" : "s"}`

function report(imported: Imported[], failed: { name: string; why: string }[]) {
  const total = imported.length + failed.length
  if (total === 1 && failed.length === 1) {
    notify.error(`Couldn't import ${failed[0]!.name}`, { detail: failed[0]!.why })
    return
  }
  const leftOut = imported.flatMap(({ deck, leftOut: note }) =>
    note === undefined ? [] : [total > 1 ? `${deck.title}: ${note}` : note],
  )
  if (failed.length > 0) {
    const detail = [...failed.map((f) => `${f.name}: ${f.why}`), ...leftOut].join(" ")
    const title =
      imported.length > 0
        ? `Imported ${imported.length} of ${presentations(total)}`
        : `Couldn't import ${presentations(total)}`
    notify.error(title, { detail })
  } else if (leftOut.length > 0) {
    notify.warn(`Imported ${presentations(total)}`, { detail: leftOut.join(" ") })
  } else {
    // A mix came in more than one way, so no one line is true of all of it.
    const { how } = imported[0]!
    const same = imported.every((i) => i.how === how)
    notify.success(`Imported ${presentations(total)}`, { detail: same ? how : undefined })
  }
}
