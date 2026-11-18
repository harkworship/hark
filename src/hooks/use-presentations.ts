import { useCallback, useEffect } from "react"
import { invoke, convertFileSrc } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { open } from "@tauri-apps/plugin-dialog"
import { toast } from "sonner"
import { usePresentationStore, defaultMaster } from "@/stores/presentation-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions } from "@/stores/schedule-store"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"
import {
  exportPresentation,
  importHarkpresPaths,
  parseHarkpresBytes,
} from "@/lib/presentation-files"
import type { Presentation, Slide } from "@/types"

/** Shape returned by the Rust `render_pptx` / `rerender_pptx` commands. */
interface RenderedDeck {
  id: string
  sourcePath: string
  slidePaths: string[]
  width: number
  height: number
  slideCount: number
}

const RENDER_NOTE = "Rendered with PowerPoint — exactly as authored. Use Edit in PowerPoint to change it."
const PARSER_NOTE = "PowerPoint not found — imported as an editable approximation."
const HARKPRES_NOTE = "Loaded from a shared .harkpres file."

/** Strip the directory and extension from a path/file name → a deck title. */
function fileStem(name: string): string {
  return name.replace(/.*[\\/]/, "").replace(/\.[^.]+$/, "") || "Presentation"
}

function isUnavailable(err: unknown): boolean {
  return String(err).includes("POWERPOINT_UNAVAILABLE")
}

/** Base64-encode a dropped File's bytes (chunked so large files don't overflow). */
async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ""
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

/**
 * Slides for a rendered deck: each is a full-bleed image of the real slide.
 * Re-rendering overwrites the same PNG paths, so we tag the URL with the render
 * version (`?v=`) to bust the webview's image cache — otherwise a refreshed deck
 * would keep showing the stale cached frame.
 */
export function renderedSlides(paths: string[], deckId: string, version: number): Slide[] {
  return paths.map((p, i) => ({
    id: `${deckId}-${i}`,
    background: {
      type: "image",
      color: "#000000",
      gradient: null,
      image: { src: `${convertFileSrc(p)}?v=${version}`, fit: "contain" },
    },
    elements: [],
  }))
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

/** Adopt the approximate-parser JSON into a library deck (fallback path). */
function adoptParsed(json: string, title: string): Presentation {
  const deck = JSON.parse(json) as Presentation
  const now = Date.now()
  return { ...deck, id: crypto.randomUUID(), title, createdAt: now, updatedAt: now }
}

function announce(decks: Presentation[], note: string) {
  if (decks.length === 0) return
  usePresentationStore.getState().addItems(decks)
  toast.success(`Imported ${decks.length} presentation${decks.length > 1 ? "s" : ""}`, {
    description: note,
  })
}

/**
 * Re-render a rendered-PowerPoint deck from its (just-saved) source and swap in
 * the fresh slides. Shared by the manual refresh and the automatic file-watch
 * trigger; quiet on failure (a transient save lock resolves on the next change).
 */
export async function refreshRenderedDeck(id: string): Promise<void> {
  const deck = usePresentationStore.getState().items.find((p) => p.id === id)
  if (!deck || deck.source?.kind !== "pptx") return
  try {
    const r = await invoke<RenderedDeck>("rerender_pptx", { id })
    const now = Date.now()
    const updated: Presentation = {
      ...deck,
      slides: renderedSlides(r.slidePaths, r.id, now),
      source: { kind: "pptx", path: r.sourcePath, slidePaths: r.slidePaths, renderedAt: now },
      updatedAt: now,
    }
    usePresentationStore.getState().upsert(updated)

    // If a slide from this deck is staged or live, re-push the fresh frame so the
    // Preview/Program monitors and the projector update too (not just the library).
    // Slide ids are stable across re-renders, so we match by id.
    const bs = useBroadcastStore.getState()
    const live = bs.programSlide && updated.slides.find((s) => s.id === bs.programSlide!.id)
    if (live) bs.setProgram(bs.program, bs.programMedia, live)
    const staged = bs.previewSlide && updated.slides.find((s) => s.id === bs.previewSlide!.id)
    if (staged) bs.setPreview(bs.preview, bs.previewMedia, staged)

    toast.success("Slides updated from PowerPoint")
  } catch (err) {
    console.error("[pptx] re-render failed", err)
  }
}

/**
 * App-level listener: when PowerPoint saves an edited deck, the backend emits
 * `pptx-changed` and we re-render it automatically (no manual refresh).
 */
export function usePptxAutoRefresh(): void {
  useEffect(() => {
    const unlisten = listen<string>("pptx-changed", (e) => {
      void refreshRenderedDeck(e.payload)
    })
    return () => {
      void unlisten.then((off) => off())
    }
  }, [])
}

export function usePresentations() {
  const items = usePresentationStore((s) => s.items)

  /** Cue a presentation's first slide into Preview (Take to go live). */
  const present = useCallback((presentation: Presentation) => {
    scheduleActions.cuePresentation(presentation, 0)
  }, [])

  const remove = useCallback((id: string) => {
    const deck = usePresentationStore.getState().items.find((p) => p.id === id)
    if (deck?.source?.kind === "pptx") {
      void invoke("delete_pptx", { id }).catch((e) => console.error("[pptx] cleanup failed", e))
    }
    usePresentationStore.getState().removeItem(id)
  }, [])

  /** Create a blank deck and open it in the object editor. */
  const createAndEdit = useCallback(() => {
    usePresentationStore.getState().openNew()
  }, [])

  /** Open a parsed/blank deck in the object editor. */
  const edit = useCallback((id: string) => {
    usePresentationStore.getState().openEditor(id)
  }, [])

  // Approximate-parser fallback (when PowerPoint isn't available).
  const importViaParser = useCallback(async (paths: string[]) => {
    try {
      const jsons = await invoke<string[]>("import_pptx", { paths })
      announce(jsons.map((j, i) => adoptParsed(j, fileStem(paths[i]))), PARSER_NOTE)
    } catch (err) {
      console.error("[pptx] parser import failed", err)
      toast.error("Couldn't import PowerPoint file", { description: String(err) })
    }
  }, [])

  /** Import `.pptx` paths: render with PowerPoint, falling back to the parser. */
  const importPptxPaths = useCallback(
    async (paths: string[]) => {
      const pptx = paths.filter((p) => p.toLowerCase().endsWith(".pptx"))
      if (pptx.length === 0) return
      const tid = toast.loading("Rendering slides with PowerPoint…")
      const decks: Presentation[] = []
      for (const p of pptx) {
        try {
          const r = await invoke<RenderedDeck>("render_pptx", { path: p })
          decks.push(deckFromRender(r, fileStem(p)))
        } catch (err) {
          if (isUnavailable(err)) {
            toast.dismiss(tid)
            await importViaParser(pptx)
            return
          }
          console.error("[pptx] render failed", err)
          toast.error(`Couldn't render ${fileStem(p)}`, { description: String(err) })
        }
      }
      toast.dismiss(tid)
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
      toast.error("Couldn't open presentation file", { description: String(err) })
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
      toast.error("PowerPoint decks can't be shared as .harkpres", {
        description: "Share the original .pptx file instead.",
      })
      return
    }
    void exportPresentation(deck)
      .then((saved) => {
        if (saved) toast.success(`Exported “${deck.title}”`)
      })
      .catch((err) => toast.error("Couldn't export presentation", { description: String(err) }))
  }, [])

  /** Import `.pptx`/`.harkpres` files dropped from the OS (no path → read bytes). */
  const importDroppedPptx = useCallback(async (files: File[]) => {
    const harkpres = files.filter((f) => f.name.toLowerCase().endsWith(".harkpres"))
    if (harkpres.length) {
      try {
        const decks = await Promise.all(
          harkpres.map(async (f) => parseHarkpresBytes(new Uint8Array(await f.arrayBuffer()))),
        )
        announce(decks, HARKPRES_NOTE)
      } catch (err) {
        console.error("[harkpres] drop import failed", err)
        toast.error("Couldn't open presentation file", { description: String(err) })
      }
    }
    const pptx = files.filter((f) => f.name.toLowerCase().endsWith(".pptx"))
    if (pptx.length === 0) return
    const uploads = await Promise.all(
      pptx.map(async (f) => ({ name: f.name, data: await fileToBase64(f) })),
    )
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
          announce(jsons.map((j, i) => adoptParsed(j, fileStem(pptx[i].name))), PARSER_NOTE)
        } catch (e2) {
          console.error("[pptx] parser drop import failed", e2)
          toast.error("Couldn't import PowerPoint file", { description: String(e2) })
        }
        return
      }
      console.error("[pptx] render drop failed", err)
      toast.error("Couldn't import PowerPoint file", { description: String(err) })
    }
  }, [])

  /** Open a rendered deck's source in the real PowerPoint for editing. */
  const editInPowerPoint = useCallback((deck: Presentation) => {
    void invoke("open_in_powerpoint", { id: deck.id })
      .then(() =>
        toast.info("Opening in PowerPoint", {
          description: "When you save and close, click the deck's refresh button to update the slides.",
        }),
      )
      .catch((err) => toast.error("Couldn't open PowerPoint", { description: String(err) }))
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
