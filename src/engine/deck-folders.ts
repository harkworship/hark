/** The folders of rendered PowerPoint decks, and clearing out the ones nothing uses. */
import { invoke } from "@tauri-apps/api/core"
import type { Presentation, Slide, ScheduleItem } from "@/types"
import { scheduleFileRead } from "@/stores/schedule-store"
import { libraryOnDisk, libraryReadFromDisk } from "@/stores/presentation-store"

/** The boot cleanup of deck folders, once startup has called it. */
let deckCleanup: Promise<void> = Promise.resolve()

/**
 * Resolves once the boot cleanup of deck folders has finished. An import
 * waits for it before it renders, so the cleanup never sees a new deck's
 * folder that its keep list could not name.
 */
export function afterDeckCleanup(): Promise<void> {
  return deckCleanup
}

/**
 * Remove the folders of PowerPoint decks that neither saved file uses.
 * Startup calls this at every boot, with the saved schedule, or with null
 * when the library or the schedule did not load. A schedule row shows frames
 * from its deck's folder, so the folder stays while a saved row names the
 * deck, even after the library dropped it. Rust removes folders only at the
 * first boot of the process. A reloaded window reads the store plugin's copy
 * in memory, which can differ from the file after a failed save. A boot that
 * cannot tell which folders are unused passes null and still counts as that
 * first boot. Rust says whether this was the first boot. If it was, this
 * window read both files from disk, so a re-render knows what they name.
 */
export function cleanupRenderedDecks(schedule: readonly ScheduleItem[] | null): Promise<void> {
  deckCleanup = removeUnusedDecks(schedule)
  return deckCleanup
}

async function removeUnusedDecks(schedule: readonly ScheduleItem[] | null): Promise<void> {
  let keepIds: string[] | null = null
  let keepRenders: Record<string, string[]> | null = null
  const saved = libraryOnDisk()
  if (schedule && saved.items && saved.allLoaded) {
    const keep = new Set(saved.items.filter((p) => p.source?.kind === "pptx").map((p) => p.id))
    for (const item of schedule) if (item.kind === "presentation") keep.add(item.presentationId)
    try {
      // After the operator window reloads, the outputs can still show a frame
      // from a deck that was removed while it was live. Keep that folder.
      const live = await invoke<{ slide?: Slide | null } | null>("get_live_output")
      const liveSrc = live?.slide?.background.image?.src ?? ""
      const held = deckFrame(liveSrc)
      if (held) keep.add(held.id)
      keepIds = [...keep]
      // Read again, since a save may have landed during the wait.
      const now = libraryOnDisk().items ?? saved.items
      keepRenders = rendersNamed([liveSrc, ...savedSources(now, schedule)])
    } catch {
      // Without the outputs' frame, no folder is known to be unused.
    }
  }
  try {
    if ((await invoke<boolean>("cleanup_pptx", { keepIds, keepRenders })) === true) {
      libraryReadFromDisk()
      scheduleFileRead()
    }
  } catch {
    // Folders that stay are removed at a later boot.
  }
}

/** Every slide path and image URL the saved library and schedule hold. */
function savedSources(
  library: readonly Presentation[],
  schedule: readonly ScheduleItem[],
): string[] {
  const out: string[] = []
  for (const deck of library) {
    if (deck.source?.kind !== "pptx") continue
    out.push(...deck.source.slidePaths)
    for (const s of deck.slides) out.push(s.background.image?.src ?? "")
  }
  for (const item of schedule) {
    if (item.kind !== "presentation") continue
    for (const s of item.slides) out.push(s.background.image?.src ?? "")
  }
  return out
}

/**
 * The render folders each deck's frames in `sources` point into, by deck id,
 * with "" for frames at the top of the deck folder. Rust removes the other
 * renders of these decks at the first boot.
 */
function rendersNamed(sources: readonly string[]): Record<string, string[]> {
  const named = new Map<string, Set<string>>()
  for (const src of sources) {
    const frame = deckFrame(src)
    if (!frame) continue
    const folders = named.get(frame.id) ?? new Set<string>()
    folders.add(frame.folder)
    named.set(frame.id, folders)
  }
  return Object.fromEntries([...named].map(([id, folders]) => [id, [...folders]]))
}

/**
 * The deck and render folder a slide path or image URL points into. The
 * folder is `r<millis>`, or "" for frames at the top of the deck folder.
 */
function deckFrame(src: string): { id: string; folder: string } | null {
  let text = src
  try {
    text = decodeURIComponent(src)
  } catch {
    // Not URL-encoded. Read it as it is.
  }
  const m = /[\\/]pptx[\\/]([^\\/]+)[\\/](?:(r\d+)[\\/])?slide\d+\.png/.exec(text)
  return m ? { id: m[1]!, folder: m[2] ?? "" } : null
}
