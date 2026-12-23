import { useCallback } from "react"
import { invoke, convertFileSrc } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { notify } from "@/engine/notify"
import { isSummaryDeck } from "@/engine/summary-deck"
import {
  usePresentationStore,
  afterDeckCleanup,
  defaultMaster,
  saveLibraryNow,
  savedSlidePaths,
} from "@/stores/presentation-store"
import { NO_BLACK_SNAPSHOT, useBroadcastStore } from "@/stores/broadcast-store"
import {
  scheduleActions,
  holdForBlack,
  programShows,
  programSourceKey,
  saveScheduleNow,
  useScheduleStore,
  writtenScheduleItems,
} from "@/stores/schedule-store"
import { slidesForItem } from "@/lib/schedule-slides"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"
import {
  exportPresentation,
  importHarkpresFiles,
  importHarkpresPaths,
  reportExport,
} from "@/lib/presentation-files"
import { errorText } from "@/lib/error-text"
import type { Presentation, ScheduleItem, Slide } from "@/types"
import { fileToBase64 } from "@/lib/file-base64"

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
const PARSER_NOTE = "Imported as editable slides."
const HARKPRES_NOTE = "Loaded from a shared .harkpres file."

/** Strip the directory and extension from a path or file name to get a deck title. */
function fileStem(name: string): string {
  return name.replace(/.*[\\/]/, "").replace(/\.[^.]+$/, "") || "Presentation"
}

function isUnavailable(err: unknown): boolean {
  return String(err).includes("POWERPOINT_UNAVAILABLE")
}

/**
 * Slides for a rendered deck. Each is a full-bleed image of the real slide.
 * Decks rendered before render folders existed reuse their PNG paths, so the
 * URL carries the render version (`?v=`) to bust the webview's image cache.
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

function isDeck(item: ScheduleItem | null, deckId: string): boolean {
  return item?.kind === "presentation" && item.presentationId === deckId
}

/** Rendered slide ids are `${deckId}-${index}`, and every copy keeps them. */
function ofDeck(slide: Slide | null, deckId: string): slide is Slide {
  return slide !== null && slide.id.startsWith(`${deckId}-`)
}

/**
 * The new render of a slide that a monitor still shows. The slide's id names
 * its deck and index, so this works with no schedule row behind it. A slide
 * past the new last one moves to the last one. A schedule item's slides carry
 * its master and transition, so take them from the item when it holds this
 * deck.
 */
function refreshedSlide(
  old: Slide | null,
  item: ScheduleItem | null,
  deck: Presentation,
): Slide | null {
  if (!ofDeck(old, deck.id)) return null
  const slides = isDeck(item, deck.id)
    ? slidesForItem(item!).flatMap((s) => (s.slide ? [s.slide] : []))
    : deck.slides
  const index = Number(old.id.slice(deck.id.length + 1))
  return (
    slides.find((s) => s.id === old.id) ??
    (Number.isInteger(index) ? slides[Math.min(index, slides.length - 1)] : undefined) ??
    null
  )
}

/**
 * The render folder of deck `deckId` that a slide path or image URL points
 * into: `r<millis>`, or "" for frames at the top of the deck folder. Null
 * when it is not one of this deck's frames.
 */
function renderFolder(deckId: string, pathOrSrc: string): string | null {
  let text = pathOrSrc
  try {
    text = decodeURIComponent(pathOrSrc)
  } catch {
    // Not URL-encoded. Read it as it is.
  }
  const id = deckId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const frame = new RegExp(`[\\\\/]${id}[\\\\/](?:(r\\d+)[\\\\/])?slide\\d+\\.png`)
  const m = frame.exec(text)
  return m ? (m[1] ?? "") : null
}

/**
 * The slide the live output windows show, as Rust holds it. After the
 * operator window reloads, its Program is empty while the outputs still show
 * this frame.
 */
async function heldSlide(): Promise<Slide | null> {
  const payload = await invoke<{ slide?: Slide | null } | null>("get_live_output")
  return payload?.slide ?? null
}

const srcOf = (slide: Slide | null | undefined) => slide?.background.image?.src ?? ""

/**
 * The render folders deck `id` still uses: the library in memory and on disk,
 * the schedule in memory and on disk, the live and cued items, Program,
 * Preview and the Black snapshot, and the frame the output windows show. A
 * re-render keeps these. Null when a saved file's contents are not known, as
 * after a window reload before a save, so the re-render keeps every folder.
 */
async function foldersInUse(id: string): Promise<string[] | null> {
  const library = savedSlidePaths(id)
  const schedule = writtenScheduleItems()
  if (library === null || schedule === null) return null
  const sources: string[] = [srcOf(await heldSlide()), ...library]
  const deck = usePresentationStore.getState().items.find((p) => p.id === id)
  if (deck?.source?.kind === "pptx") sources.push(...deck.source.slidePaths)
  const sched = useScheduleStore.getState()
  for (const item of [...sched.items, ...schedule, sched.liveItem, sched.cuedItem]) {
    if (isDeck(item, id) && item?.kind === "presentation") sources.push(...item.slides.map(srcOf))
  }
  const b = useBroadcastStore.getState()
  sources.push(srcOf(b.programSlide), srcOf(b.previewSlide), srcOf(b.preBlackSlide))
  const folders = new Set<string>()
  for (const source of sources) {
    const folder = renderFolder(id, source)
    if (folder !== null) folders.add(folder)
  }
  return [...folders]
}

/**
 * Take a deck whose slide images are gone off every monitor and cursor.
 * Remove its schedule rows, so PageDown steps past them and the saved
 * schedule stops naming the deck. Take it off Program, Preview and the Black
 * snapshot, and clear the live and cued cursors so the strip and Take no
 * longer point at it.
 */
function clearDeckEverywhere(id: string): void {
  const sched = useScheduleStore.getState()
  const b = useBroadcastStore.getState()
  for (const item of sched.items) if (isDeck(item, id)) sched.removeItem(item.id)
  if (isDeck(sched.liveItem, id)) sched.setLive(null, 0)
  if (isDeck(sched.cuedItem, id)) sched.setCued(null, 0)
  // Clearing Program also empties the Black snapshot. When Program shows
  // something else, such as a countdown, only the snapshot goes.
  if (ofDeck(b.programSlide, id)) b.clearProgram()
  else if (ofDeck(b.preBlackSlide, id)) useBroadcastStore.setState(NO_BLACK_SNAPSHOT)
  if (ofDeck(b.previewSlide, id)) b.setPreview(null)
}

/** Re-renders that are running, by deck id. */
const rendering = new Map<string, Promise<void>>()
/** Decks asked to render again while a render was running. */
const renderAgain = new Set<string>()

/**
 * Re-render a PowerPoint deck from its just-saved source and swap in the new
 * slides. Both the manual refresh and the file watcher call this. A call for
 * a deck that is already rendering waits for it, and the deck renders once
 * more after it, since PowerPoint may have saved after that render read the
 * file. Calls that come during one render share the one after it. Each render
 * writes to a new folder and keeps the folders the deck still uses, so a
 * failed render leaves the deck, its schedule copies and every monitor on
 * the last good render.
 */
export function refreshRenderedDeck(id: string): Promise<void> {
  const running = rendering.get(id)
  if (running) {
    renderAgain.add(id)
    return running
  }
  const run = (async () => {
    do {
      renderAgain.delete(id)
      await rerenderDeck(id)
    } while (renderAgain.has(id))
  })().finally(() => rendering.delete(id))
  rendering.set(id, run)
  return run
}

/** The library's PowerPoint deck `id`, as it is now. */
function pptxDeck(id: string): Presentation | null {
  const deck = usePresentationStore.getState().items.find((p) => p.id === id)
  return deck?.source?.kind === "pptx" ? deck : null
}

async function rerenderDeck(id: string): Promise<void> {
  // The boot cleanup removes the renders its list does not name. That list
  // was made before this render, so the render waits for it.
  await afterDeckCleanup()
  if (!pptxDeck(id)) return
  let r: RenderedDeck
  try {
    r = await invoke<RenderedDeck>("rerender_pptx", { id, keep: await foldersInUse(id) })
    if (r.slidePaths.length === 0) throw new Error("PowerPoint exported no slides")
  } catch (err) {
    console.error("[pptx] re-render failed", err)
    const deck = pptxDeck(id)
    // A deck deleted while it rendered needs no warning.
    if (!deck) return
    notify.warn(`Couldn't re-render ${deck.title} from PowerPoint`, {
      detail: `Showing the last good render. Save it again or press its refresh button to try. ${String(err)}`,
    })
    return
  }
  // The deck may have been renamed or deleted while it rendered. A deleted
  // deck stays deleted, so drop the reply.
  const deck = pptxDeck(id)
  if (!deck) return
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
  sched.updatePresentationItem(id, updated.slides, updated.title, true)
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

  // Save the new paths now, so the files on disk name this render at once.
  void saveLibraryNow()
  void saveScheduleNow()
  notify.success("Slides updated from PowerPoint")
}

export function usePresentations() {
  const items = usePresentationStore((s) => s.items)

  /** Cue a presentation's first slide into Preview (Take to go live). */
  const present = useCallback((presentation: Presentation) => {
    scheduleActions.cuePresentation(presentation, 0)
  }, [])

  const remove = useCallback(async (id: string) => {
    const deck = usePresentationStore.getState().items.find((p) => p.id === id)
    // Deleting the deck folder removes its slide images, so nothing may show them.
    if (deck?.source?.kind === "pptx") clearDeckEverywhere(id)
    usePresentationStore.getState().removeItem(id)
    if (deck?.source?.kind !== "pptx") return
    // The saved library and schedule drop the deck before its folder goes, so
    // a restart never brings back a deck without slides. When a save fails
    // the folder stays. The boot cleanup removes it once neither saved file
    // names the deck.
    const saved = await Promise.all([saveLibraryNow(), saveScheduleNow()])
    if (!saved.every(Boolean)) return
    try {
      // After the operator window reloads, the outputs can still show the
      // deck. Push this window's Program over it, and keep the folder if the
      // outputs still show it.
      if (renderFolder(id, srcOf(await heldSlide())) !== null) {
        useBroadcastStore.getState().syncProgramToOutput()
        if (renderFolder(id, srcOf(await heldSlide())) !== null) return
      }
      await invoke("delete_pptx", { id })
    } catch (e) {
      console.error("[pptx] cleanup failed", e)
    }
  }, [])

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
