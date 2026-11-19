import { useCallback } from "react"
import { invoke, convertFileSrc } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { notify } from "@/engine/notify"
import { usePresentationStore, defaultMaster } from "@/stores/presentation-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import {
  scheduleActions,
  holdForBlack,
  programShows,
  programSourceKey,
  useScheduleStore,
} from "@/stores/schedule-store"
import { slidesForItem } from "@/lib/schedule-slides"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"
import {
  exportPresentation,
  importHarkpresPaths,
  parseHarkpresBytes,
} from "@/lib/presentation-files"
import type { Presentation, ScheduleItem, Slide } from "@/types"

/** Shape returned by the Rust `render_pptx` / `rerender_pptx` commands. */
interface RenderedDeck {
  id: string
  sourcePath: string
  slidePaths: string[]
  width: number
  height: number
  slideCount: number
}

const RENDER_NOTE =
  "Rendered with PowerPoint, exactly as authored. Use Edit in PowerPoint to change it."
const PARSER_NOTE = "PowerPoint not found. Imported as an editable approximation."
const HARKPRES_NOTE = "Loaded from a shared .harkpres file."

/** Strip the directory and extension from a path or file name to get a deck title. */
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
 * Slides for a rendered deck. Each is a full-bleed image of the real slide.
 * Re-rendering overwrites the same PNG paths, so we tag the URL with the render
 * version (`?v=`) to bust the webview's image cache. Without it a refreshed
 * deck keeps showing the old cached frame.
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
  notify.success(`Imported ${decks.length} presentation${decks.length > 1 ? "s" : ""}`, {
    detail: note,
  })
}

function isDeck(item: ScheduleItem | null, deckId: string): boolean {
  return item?.kind === "presentation" && item.presentationId === deckId
}

/**
 * The new render of a slide that a monitor still shows. Slide ids survive
 * re-renders, so match by id. A schedule item's slides carry its master and
 * transition, so take them from the item when it holds this deck.
 */
function refreshedSlide(
  old: Slide | null,
  item: ScheduleItem | null,
  deck: Presentation,
): Slide | null {
  if (!old) return null
  const slides = isDeck(item, deck.id)
    ? slidesForItem(item!).flatMap((s) => (s.slide ? [s.slide] : []))
    : deck.slides
  return slides.find((s) => s.id === old.id) ?? null
}

/**
 * Take a deck whose slide images are gone off every monitor and cursor. Empty
 * its copies in the schedule, take it off Program, Preview and the Black
 * snapshot, and clear the live and cued cursors so the strip and Take no
 * longer point at it.
 */
function clearDeckEverywhere(id: string, title: string): void {
  // Rendered slide ids are `${deckId}-${index}`, and every copy keeps them.
  const ofDeck = (slide: Slide | null) => slide !== null && slide.id.startsWith(`${id}-`)
  const sched = useScheduleStore.getState()
  const b = useBroadcastStore.getState()
  sched.updatePresentationItem(id, [], title)
  if (isDeck(sched.liveItem, id)) sched.setLive(null, 0)
  if (isDeck(sched.cuedItem, id)) sched.setCued(null, 0)
  // Clearing Program also empties the Black snapshot.
  if (ofDeck(b.programSlide) || ofDeck(b.preBlackSlide)) b.clearProgram()
  if (ofDeck(b.previewSlide)) b.setPreview(null)
}

/**
 * The re-render failed. PowerPoint exports no slides for an empty deck, and
 * the Rust side deletes the old slide images before it exports, so the old
 * render cannot stay up. Empty the deck in the library and clear it
 * everywhere else. The next save or refresh renders it again.
 */
function dropLostDeck(id: string, title: string, err: unknown): void {
  // The deck may have changed or been removed while PowerPoint ran.
  const deck = usePresentationStore.getState().items.find((p) => p.id === id)
  if (deck?.source?.kind === "pptx") {
    const source = { ...deck.source, slidePaths: [] }
    usePresentationStore.getState().upsert({ ...deck, slides: [], source, updatedAt: Date.now() })
  }
  clearDeckEverywhere(id, title)
  notify.warn(`Couldn't re-render ${title} from PowerPoint`, {
    detail: `Its slides are cleared. Save it in PowerPoint or press its refresh button to try again. ${String(err)}`,
  })
}

/**
 * Re-render a PowerPoint deck from its just-saved source and swap in the new
 * slides. Both the manual refresh and the file watcher call this. A failed
 * render takes the deck off air, because its old slide images are gone.
 */
export async function refreshRenderedDeck(id: string): Promise<void> {
  const deck = usePresentationStore.getState().items.find((p) => p.id === id)
  if (!deck || deck.source?.kind !== "pptx") return
  let r: RenderedDeck
  try {
    r = await invoke<RenderedDeck>("rerender_pptx", { id })
    if (r.slidePaths.length === 0) throw new Error("PowerPoint exported no slides")
  } catch (err) {
    console.error("[pptx] re-render failed", err)
    dropLostDeck(id, deck.title, err)
    return
  }
  const now = Date.now()
  const updated: Presentation = {
    ...deck,
    slides: renderedSlides(r.slidePaths, r.id, now),
    source: { kind: "pptx", path: r.sourcePath, slidePaths: r.slidePaths, renderedAt: now },
    updatedAt: now,
  }
  usePresentationStore.getState().upsert(updated)

  // The live and cued items hold their own copy of the deck's slides. Swap
  // the new ones in, then re-air the live slide from that copy, so the strip,
  // Program and the next advance all use the new render.
  const sched = useScheduleStore.getState()
  const before = useBroadcastStore.getState()
  const onAir =
    isDeck(sched.liveItem, id) && programShows(before, sched.liveItem, sched.liveSlideIndex)
  sched.updatePresentationItem(id, updated.slides, updated.title)
  const { liveItem, cuedItem } = useScheduleStore.getState()
  if (onAir) {
    scheduleActions.selectSlide(Math.min(sched.liveSlideIndex, updated.slides.length - 1))
  } else {
    const live = refreshedSlide(before.programSlide, liveItem, updated)
    if (live) {
      before.setProgram(
        before.program,
        before.programMedia,
        live,
        before.programKind,
        before.programSource,
      )
    }
  }
  // A shorter deck can drop the cued or live slide. Clamp both cursors to
  // the last slide so Take and the strip still point at a real slide.
  const last = updated.slides.length - 1
  const slideAt = (item: ScheduleItem, index: number) => slidesForItem(item)[index]

  // Black holds the live slide by a key that names the item's content, so
  // re-hold it from the refreshed item.
  const heldLive =
    isDeck(sched.liveItem, id) &&
    before.preBlackSource !== null &&
    before.preBlackSource === programSourceKey(sched.liveItem!, sched.liveSlideIndex)
  if (isDeck(liveItem, id) && sched.liveSlideIndex > last) {
    useScheduleStore.getState().setLive(liveItem, last)
  }
  if (heldLive) {
    const index = Math.min(sched.liveSlideIndex, last)
    holdForBlack(liveItem!, index, index === sched.liveSlideIndex ? before.preBlackBuildStep : 0)
  } else {
    const blacked = refreshedSlide(before.preBlackSlide, liveItem, updated)
    if (blacked) useBroadcastStore.setState({ preBlackSlide: blacked })
  }

  // Preview shows the cued slide. Re-cue it from the new render, clamped.
  const cuedShown =
    isDeck(sched.cuedItem, id) &&
    before.previewSlide !== null &&
    before.previewSlide.id === slideAt(sched.cuedItem!, sched.cuedIndex)?.slide?.id
  if (isDeck(cuedItem, id)) {
    const index = Math.min(sched.cuedIndex, last)
    if (index !== sched.cuedIndex) useScheduleStore.getState().setCued(cuedItem, index)
    if (cuedShown) {
      const cued = slideAt(cuedItem!, index)
      before.setPreview(cued.render, cued.media ?? null, cued.slide ?? null, before.previewKind)
    }
  } else {
    const staged = refreshedSlide(before.previewSlide, cuedItem, updated)
    if (staged) before.setPreview(before.preview, before.previewMedia, staged, before.previewKind)
  }

  notify.success("Slides updated from PowerPoint")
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
      // Deleting the deck folder removes its slide images, so nothing may show them.
      clearDeckEverywhere(id, deck.title)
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
      announce(
        jsons.map((j, i) => adoptParsed(j, fileStem(paths[i]))),
        PARSER_NOTE,
      )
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
      const decks: Presentation[] = []
      for (const p of pptx) {
        try {
          const r = await invoke<RenderedDeck>("render_pptx", { path: p })
          decks.push(deckFromRender(r, fileStem(p)))
        } catch (err) {
          if (isUnavailable(err)) {
            busy.done()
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
      notify.error("Couldn't open presentation file", { detail: String(err) })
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
      .then((saved) => {
        if (saved) notify.success(`Exported “${deck.title}”`)
      })
      .catch((err) => notify.error("Couldn't export presentation", { detail: String(err) }))
  }, [])

  /** Import `.pptx` and `.harkpres` files dropped from the OS. They have no path, so read the bytes. */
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
        notify.error("Couldn't open presentation file", { detail: String(err) })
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
          announce(
            jsons.map((j, i) => adoptParsed(j, fileStem(pptx[i].name))),
            PARSER_NOTE,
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
