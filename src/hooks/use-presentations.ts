import { useCallback } from "react"
import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { afterDeckCleanup } from "@/engine/deck-folders"
import {
  refreshRenderedDeck,
  removeDeck,
  renderedSlides,
  type RenderedDeck,
} from "@/engine/deck-render"
import { notify } from "@/engine/notify"
import { isSummaryDeck } from "@/engine/summary-deck"
import { usePresentationStore, defaultMaster } from "@/stores/presentation-store"
import { scheduleActions } from "@/stores/schedule-store"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"
import {
  exportPresentation,
  importHarkpresFiles,
  importHarkpresPaths,
  reportExport,
} from "@/lib/presentation-files"
import { errorText } from "@/lib/error-text"
import type { Presentation } from "@/types"
import { fileToBase64 } from "@/lib/file-base64"

const RENDER_NOTE =
  "Rendered with PowerPoint, exactly as authored. Use Edit in PowerPoint to change it."
const PARSER_NOTE = "Imported as editable slides."
const HARKPRES_NOTE = "Loaded from a shared .harkpres file."

/** Strip the directory and extension from a path or file name to get a deck title. */
function fileStem(name: string): string {
  return name.replace(/.*[\\/]/, "").replace(/\.[^.]+$/, "") || "Presentation"
}

function isUnavailable(err: unknown): boolean {
  return String(err).includes("POWERPOINT_UNAVAILABLE")
}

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

/**
 * Adopt the approximate-parser JSON into a library deck (fallback path), with
 * the converter's note on anything it left out.
 */
function adoptParsed(json: string, title: string): { deck: Presentation; note: string | null } {
  const { importNote, ...deck } = JSON.parse(json) as Presentation & { importNote?: unknown }
  const now = Date.now()
  return {
    deck: { ...deck, id: crypto.randomUUID(), title, createdAt: now, updatedAt: now },
    note: typeof importNote === "string" ? importNote : null,
  }
}

/** Add parsed decks, warning when the converter had to leave something out. */
function announceParsed(jsons: string[], titles: string[]) {
  const adopted = jsons.map((j, i) => adoptParsed(j, titles[i]))
  const notes = adopted.flatMap(({ deck, note }) =>
    note === null ? [] : [adopted.length > 1 ? `${deck.title}: ${note}` : note],
  )
  const decks = adopted.map((a) => a.deck)
  if (notes.length === 0 || decks.length === 0) {
    announce(decks, PARSER_NOTE)
    return
  }
  usePresentationStore.getState().addItems(decks)
  notify.warn(`Imported ${decks.length} presentation${decks.length > 1 ? "s" : ""}`, {
    detail: notes.join(" "),
  })
}

function announce(decks: Presentation[], note: string) {
  if (decks.length === 0) return
  usePresentationStore.getState().addItems(decks)
  notify.success(`Imported ${decks.length} presentation${decks.length > 1 ? "s" : ""}`, {
    detail: note,
  })
}

export function usePresentations() {
  const items = usePresentationStore((s) => s.items)

  /** Cue a presentation's first slide into Preview (Take to go live). */
  const present = useCallback((presentation: Presentation) => {
    scheduleActions.cuePresentation(presentation, 0)
  }, [])

  const remove = useCallback((id: string) => removeDeck(id), [])

  /** Create a blank deck and open it in the object editor. */
  const createAndEdit = useCallback(() => {
    usePresentationStore.getState().openNew()
  }, [])

  /** Open a parsed/blank deck in the object editor. */
  const edit = useCallback((id: string) => {
    // Each rewrite redraws today's summary deck, so edits made in the Studio would be lost.
    if (isSummaryDeck(id)) {
      notify.info("The summary changes with each rewrite", {
        detail:
          "Edit its points in the Sermon summary piece. Change its look from Theme in that piece's menu.",
      })
      return
    }
    usePresentationStore.getState().openEditor(id)
  }, [])

  // Approximate-parser fallback (when PowerPoint isn't available).
  const importViaParser = useCallback(async (paths: string[]) => {
    try {
      const jsons = await invoke<string[]>("import_pptx", { paths })
      announceParsed(jsons, paths.map(fileStem))
    } catch (err) {
      console.error("[pptx] parser import failed", err)
      notify.error("Couldn't import PowerPoint file", { detail: String(err) })
    }
  }, [])

  /** Import `.pptx` paths: render with PowerPoint, falling back to the parser. */
  const importPptxPaths = useCallback(
    async (paths: string[]) => {
      const pptx = paths.filter((p) => p.toLowerCase().endsWith(".pptx"))
      if (pptx.length === 0) return
      const busy = notify.busy("Rendering slides with PowerPoint…")
      await afterDeckCleanup()
      const decks: Presentation[] = []
      for (const p of pptx) {
        try {
          const r = await invoke<RenderedDeck>("render_pptx", { path: p })
          decks.push(deckFromRender(r, fileStem(p)))
        } catch (err) {
          if (isUnavailable(err)) {
            busy.done()
            // The parser imports every file again, so the decks PowerPoint
            // already rendered in this batch would never reach the library.
            // Their folders go now rather than waiting for a later boot.
            await Promise.all(
              decks.map((d) =>
                invoke("delete_pptx", { id: d.id }).catch((e: unknown) =>
                  console.error("[pptx] cleanup failed", e),
                ),
              ),
            )
            await importViaParser(pptx)
            return
          }
          console.error("[pptx] render failed", err)
          notify.error(`Couldn't render ${fileStem(p)}`, { detail: String(err) })
        }
      }
      busy.done()
      announce(decks, RENDER_NOTE)
    },
    [importViaParser],
  )

  /** Read `.harkpres` paths into the library. */
  const importHarkpresPathsToLibrary = useCallback(async (paths: string[]) => {
    try {
      announce(await importHarkpresPaths(paths), HARKPRES_NOTE)
    } catch (err) {
      console.error("[harkpres] import failed", err)
      notify.error("Couldn't open the deck", { detail: errorText(err) })
    }
  }, [])

  /** Open a picker for `.pptx` and `.harkpres` files and import by extension. */
  const importPptx = useCallback(async () => {
    const selected = await open({
      multiple: true,
      filters: [
        { name: "Presentations", extensions: ["pptx", "harkpres"] },
        { name: "PowerPoint", extensions: ["pptx"] },
        { name: "Hark Presentation", extensions: ["harkpres"] },
      ],
    })
    if (!selected) return
    const paths = Array.isArray(selected) ? selected : [selected]
    const harkpres = paths.filter((p) => p.toLowerCase().endsWith(".harkpres"))
    const pptx = paths.filter((p) => p.toLowerCase().endsWith(".pptx"))
    if (harkpres.length) await importHarkpresPathsToLibrary(harkpres)
    if (pptx.length) await importPptxPaths(pptx)
  }, [importPptxPaths, importHarkpresPathsToLibrary])

  /** Export an authored deck to a `.harkpres` file (PowerPoint decks aren't portable). */
  const exportDeck = useCallback((deck: Presentation) => {
    if (deck.source?.kind === "pptx") {
      notify.error("PowerPoint decks can't be shared as .harkpres", {
        detail: "Share the original .pptx file instead.",
      })
      return
    }
    void exportPresentation(deck)
      .then((result) => {
        if (result) reportExport(deck.title, result)
      })
      .catch((err) => notify.error("Couldn't export the deck", { detail: errorText(err) }))
  }, [])

  /** Import `.pptx` and `.harkpres` files dropped from the OS. They have no path, so read the bytes. */
  const importDroppedPptx = useCallback(async (files: File[]) => {
    const harkpres = files.filter((f) => f.name.toLowerCase().endsWith(".harkpres"))
    if (harkpres.length) {
      try {
        announce(await importHarkpresFiles(harkpres), HARKPRES_NOTE)
      } catch (err) {
        console.error("[harkpres] drop import failed", err)
        notify.error("Couldn't open the deck", { detail: errorText(err) })
      }
    }
    const pptx = files.filter((f) => f.name.toLowerCase().endsWith(".pptx"))
    if (pptx.length === 0) return
    const uploads = await Promise.all(
      pptx.map(async (f) => ({ name: f.name, data: await fileToBase64(f) })),
    )
    await afterDeckCleanup()
    try {
      const rendered = await invoke<RenderedDeck[]>("render_pptx_bytes", { files: uploads })
      announce(
        rendered.map((r, i) => deckFromRender(r, fileStem(pptx[i].name))),
        RENDER_NOTE,
      )
    } catch (err) {
      if (isUnavailable(err)) {
        try {
          const jsons = await invoke<string[]>("import_pptx_bytes", { files: uploads })
          announceParsed(
            jsons,
            pptx.map((f) => fileStem(f.name)),
          )
        } catch (e2) {
          console.error("[pptx] parser drop import failed", e2)
          notify.error("Couldn't import PowerPoint file", { detail: String(e2) })
        }
        return
      }
      console.error("[pptx] render drop failed", err)
      notify.error("Couldn't import PowerPoint file", { detail: String(err) })
    }
  }, [])

  /** Open a rendered deck's source in the real PowerPoint for editing. */
  const editInPowerPoint = useCallback((deck: Presentation) => {
    void invoke("open_in_powerpoint", { id: deck.id })
      .then(() =>
        notify.info("Opening in PowerPoint", {
          detail: "When you save and close, click the deck's refresh button to update the slides.",
        }),
      )
      .catch((err) => notify.error("Couldn't open PowerPoint", { detail: String(err) }))
  }, [])

  /** Manually re-render a deck (the file-watch auto-refresh uses the same path). */
  const rerender = useCallback((deck: Presentation) => refreshRenderedDeck(deck.id), [])

  return {
    items,
    present,
    remove,
    createAndEdit,
    edit,
    importPptx,
    importDroppedPptx,
    editInPowerPoint,
    rerender,
    exportDeck,
  }
}
