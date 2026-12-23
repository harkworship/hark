/**
 * Bringing decks into the library: `.pptx` and `.harkpres` files, picked or
 * dropped. Every file goes in or fails on its own, so one bad file never costs
 * the operator the others, and one message at the end speaks for all of them.
 */
import { invoke } from "@tauri-apps/api/core"
import { errorText } from "@/lib/error-text"
import { fileToBase64 } from "@/lib/file-base64"
import { openHarkpres } from "@/lib/presentation-files"
import { defaultMaster, usePresentationStore } from "@/stores/presentation-store"
import type { Presentation } from "@/types"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { afterDeckCleanup } from "./deck-folders"
import { renderedSlides, type RenderedDeck } from "./deck-render"
import { notify } from "./notify"

/** A picked file's path, or a dropped file, which has none. */
type DeckFile = string | File

interface Imported {
  deck: Presentation
  /** How it came in, which is the message's second line when all is well. */
  how: string
  /** What the converter had to leave out. */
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
    source: { kind: "pptx", path: r.sourcePath, slidePaths: r.slidePaths, renderedAt: now },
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

/** Draw a `.pptx` with PowerPoint. Null when this computer has no PowerPoint. */
async function render(command: string, args: object, title: string): Promise<Imported | null> {
  try {
    const rendered = await invoke<RenderedDeck>(command, { ...args })
    return { deck: deckFromRender(rendered, title), how: RENDERED }
  } catch (err) {
    if (String(err).includes("POWERPOINT_UNAVAILABLE")) return null
    throw err
  }
}

/**
 * Opens `.pptx` files one after another: with PowerPoint, or with Hark's own
 * converter once PowerPoint turns out not to be there.
 */
function pptxOpener(): (file: DeckFile) => Promise<Imported> {
  let powerPoint = true
  return async (file) => {
    const title = titleOf(file)
    const picked = typeof file === "string"
    const args = picked
      ? { path: file }
      : { file: { name: file.name, data: await fileToBase64(file) } }
    if (powerPoint) {
      await afterDeckCleanup()
      const drawn = await render(picked ? "render_pptx" : "render_pptx_bytes", args, title)
      if (drawn) return drawn
      powerPoint = false
    }
    const json = await invoke<string>(picked ? "import_pptx" : "import_pptx_bytes", args)
    return deckFromConverter(json, title)
  }
}

/** Import these files into the library and say how it went. Other kinds of file are skipped. */
export async function importDecks(files: DeckFile[]): Promise<void> {
  // Hark's own decks first: PowerPoint can take a while over the others.
  const harkpres = files.filter((f) => isKind(f, "harkpres"))
  const all = [...harkpres, ...files.filter((f) => isKind(f, "pptx"))]
  if (all.length === 0) return
  const openPptx = pptxOpener()
  const imported: Imported[] = []
  const failed: { name: string; why: string }[] = []
  const busy = notify.busy(all.length === 1 ? "Opening the deck…" : `Opening ${all.length} decks…`)
  for (const file of all) {
    try {
      imported.push(
        isKind(file, "pptx")
          ? await openPptx(file)
          : { deck: await openHarkpres(file), how: HARKPRES },
      )
    } catch (err) {
      console.error("[decks] import failed", err)
      failed.push({ name: nameOf(file), why: errorText(err) })
    }
  }
  busy.done()
  if (imported.length > 0) {
    usePresentationStore.getState().addItems(imported.map((i) => i.deck))
  }
  report(imported, failed)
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
