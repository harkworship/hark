/** PowerPoint decks shown as pictures: rendering one again after a save, and taking one away. */
import { convertFileSrc, invoke } from "@tauri-apps/api/core"
import { outputSlides } from "@/lib/flatten-slide"
import { hasWordsOver } from "@/lib/slide-frame"
import { isCleared, UNCOVERED, useBroadcastStore } from "@/stores/broadcast-store"
import { saveLibraryNow, savedSlidePaths, usePresentationStore } from "@/stores/presentation-store"
import { saveScheduleNow, useScheduleStore, writtenScheduleItems } from "@/stores/schedule-store"
import type { Presentation, PptxSource, ScheduleItem, Slide } from "@/types"
import { afterDeckCleanup } from "./deck-folders"
import { notify } from "./notify"

/** Shape returned by the Rust `render_pptx` / `rerender_pptx` commands. */
export interface RenderedDeck {
  id: string
  sourcePath: string
  slidePaths: string[]
  /** PowerPoint's own id for each slide, in the same order. Empty when the file didn't tell. */
  slideIds: number[]
  width: number
  height: number
  slideCount: number
}

/**
 * Slides for a rendered deck. Each is a full-bleed image of the real slide.
 * Decks rendered before render folders existed reuse their PNG paths, so the
 * URL carries the render version (`?v=`) to bust the webview's image cache.
 * `names` are the slides' ids in Hark, for a deck that had some before.
 */
export function renderedSlides(
  paths: string[],
  deckId: string,
  version: number,
  names: string[] = [],
): Slide[] {
  return paths.map((p, i) => ({
    id: names[i] ?? `${deckId}-${i}`,
    background: {
      type: "image",
      color: "#000000",
      gradient: null,
      image: { src: `${convertFileSrc(p)}?v=${version}`, fit: "contain" },
    },
    elements: [],
  }))
}

/**
 * What Hark calls each slide of a deck PowerPoint saved again. A slide keeps
 * its name wherever PowerPoint moved it, so the room, Preview and Next stay
 * with that slide. PowerPoint's ids tell which slide is which. Without them,
 * as in a deck imported before Hark kept them, a slide goes by its place.
 */
function namesAfterSave(deck: Presentation, source: PptxSource, r: RenderedDeck): string[] {
  const before = source.slideIds ?? []
  const byId = before.length > 0 && r.slideIds.length > 0
  const keys = byId ? r.slideIds : r.slidePaths.map((_, i) => i)
  const names = new Map(deck.slides.map((s, i) => [byId ? before[i] : i, s.id]))
  return keys.map((key) => {
    const name = names.get(key)
    names.delete(key)
    return name ?? `${deck.id}-${crypto.randomUUID()}`
  })
}

function isDeck(item: ScheduleItem | null, deckId: string): boolean {
  return item?.kind === "presentation" && item.presentationId === deckId
}

/** Rendered slide ids start with the deck's id, and every copy keeps them. */
function ofDeck(slide: Slide | null, deckId: string): slide is Slide {
  return slide !== null && slide.id.startsWith(`${deckId}-`)
}

/**
 * Give the room the new picture of the slide it shows, and Blank the new one of
 * the slide it holds, so lifting it brings that one back. A blank screen stays
 * blank. A slide taken out of the file stays up as it was: the one now in its
 * place is another slide, and nobody showed that one. Returns what to tell the
 * operator about the room, if anything.
 */
function updateRoom(deck: Presentation): string | undefined {
  const b = useBroadcastStore.getState()
  const shown = b.programSlide ?? b.preBlackSlide
  if (!ofDeck(shown, deck.id)) return undefined
  const slide = outputSlides(deck.slides, deck.master, deck.size).find((s) => s.id === shown.id)
  if (!slide)
    return "The slide you had up isn't in the file any more. It stays until the next Show."
  if (b.programSlide === null) {
    useBroadcastStore.setState({ preBlackSlide: slide })
    return undefined
  }
  // Under Clear a new slide that is one picture would put its words back in front of the room.
  if (isCleared(b) && !hasWordsOver(slide))
    return "The words stay cleared. The new version shows at the next Show."
  useBroadcastStore.setState({ programSlide: slide, programRev: b.programRev + 1 })
  void b.syncProgramToOutput()
  return isCleared(b)
    ? "The words stay cleared until you bring them back."
    : "The room sees the new version."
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
  sources.push(...(b.logoUp?.slides ?? []).map(srcOf))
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
  else if (ofDeck(b.preBlackSlide, id)) {
    const { cover, logoUp } = b
    useBroadcastStore.setState({ ...UNCOVERED, ...(logoUp && { cover, logoUp }) })
    // The stage display had what the logo covers.
    if (logoUp) void b.syncProgramToOutput()
  }
  // Blank, not the item under the logo: nobody asked for that one back.
  if (b.logoUp?.id === id) b.toggleBlack()
  if (ofDeck(b.previewSlide, id)) b.setPreview(null)
}

/** Take a deck out of the library, off every monitor and out of the schedule, then delete its slide pictures. */
export async function removeDeck(id: string): Promise<void> {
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
      void useBroadcastStore.getState().syncProgramToOutput()
      if (renderFolder(id, srcOf(await heldSlide())) !== null) return
    }
    await invoke("delete_pptx", { id })
  } catch (e) {
    console.error("[pptx] cleanup failed", e)
  }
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
 * the last good render. A good one reaches the room straight away when the
 * room shows one of its slides: whoever saves the file is mending that slide.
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

/** The library's PowerPoint deck `id` and where it came from, as they are now. */
function pptxDeck(id: string): { deck: Presentation; source: PptxSource } | null {
  const deck = usePresentationStore.getState().items.find((p) => p.id === id)
  return deck?.source?.kind === "pptx" ? { deck, source: deck.source } : null
}

/** Where a deck that was just drawn came from, to save with it. */
export function renderedSource(r: RenderedDeck, now: number): PptxSource {
  const { sourcePath: path, slidePaths, slideIds } = r
  return { kind: "pptx", path, slidePaths, slideIds, renderedAt: now }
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
    const kept = pptxDeck(id)
    // A deck deleted while it rendered needs no warning.
    if (!kept) return
    notify.warn(`Couldn't re-render ${kept.deck.title} from PowerPoint`, {
      detail: `Showing the last good render. Save it again or press its refresh button to try. ${String(err)}`,
    })
    return
  }
  // The deck may have been renamed or deleted while it rendered. A deleted
  // deck stays deleted, so drop the reply.
  const kept = pptxDeck(id)
  if (!kept) return
  const { deck, source } = kept
  const now = Date.now()
  const updated: Presentation = {
    ...deck,
    slides: renderedSlides(r.slidePaths, r.id, now, namesAfterSave(deck, source, r)),
    source: renderedSource(r, now),
    updatedAt: now,
  }
  // `startDeckFollow` moves the schedule, the strip, Preview and the red mark
  // to the new slides. The room goes last, so it keeps that mark.
  usePresentationStore.getState().upsert(updated)
  const detail = updateRoom(updated)

  // Save the new paths now, so the files on disk name this render at once.
  void saveLibraryNow()
  void saveScheduleNow()
  notify.success("Slides updated from PowerPoint", { detail })
}
