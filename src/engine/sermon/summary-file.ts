/** Names a summary's file, writes it and opens it. */
import {
  summaryFileName,
  SUMMARY_FILTERS,
  summaryFile,
  formatForPath,
  baseName,
} from "@/lib/sermon-export"
import { invoke } from "@tauri-apps/api/core"
import { notify } from "../notify"
import { save } from "@tauri-apps/plugin-dialog"
import { writeTextFile } from "@tauri-apps/plugin-fs"
import { sermonState } from "./state"

/**
 * The file name for a sermon's summary. Resuming writes the same file again.
 * A second sermon on a day that already has a file adds its start time.
 */
function nameFor(
  generation: number,
  started: Date,
): { name: string; alt: string; overwrite: boolean } {
  const own = sermonState.files.get(generation)
  if (own) return { name: own, alt: own, overwrite: true }
  const day = `${summaryFileName(started)}.md`
  const timed = `${summaryFileName(started, true)}.md`
  const taken = [...sermonState.files.values()].includes(day)
  return { name: taken ? timed : day, alt: timed, overwrite: false }
}

/** Open a saved summary, and say so if the file is gone. */
export async function openSaved(path: string): Promise<void> {
  try {
    await invoke("summary_open_file", { path })
  } catch (e) {
    notify.warn("Couldn't open the summary", {
      detail:
        typeof e === "string" && e
          ? e
          : "Hark can't find the file now. Look for it in the folder it was saved to.",
    })
  }
}

/**
 * Ask where to save a summary and write it there. Returns the path, or null
 * when the operator cancels. A failed write throws.
 */
export async function writeSummaryFile(o: {
  paragraphs: string[]
  title: string
  now: Date
  started: Date
  generation: number
  words: number
  draft: boolean
}): Promise<string | null> {
  const picked = await save({
    title: "Save sermon summary",
    defaultPath: nameFor(o.generation, o.started).name,
    filters: SUMMARY_FILTERS,
  })
  if (!picked) return null
  // Write to the very path the dialog gave back: the file system only
  // allows that one. A name without .txt is written as Markdown.
  const text = summaryFile({
    paragraphs: o.paragraphs,
    dateLabel: o.now.toLocaleDateString(undefined, { dateStyle: "full" }),
    wordsHeard: o.words,
    title: o.title,
    draft: o.draft,
    format: formatForPath(picked),
  })
  await writeTextFile(picked, text)
  return picked
}

/**
 * Write a summary into the folder Settings holds, with no dialog. The write
 * goes through Rust, so the window needs no file access to the folder.
 * Returns the path it wrote.
 */
export async function writeIntoFolder(o: {
  folder: string
  paragraphs: string[]
  title: string
  now: Date
  started: Date
  generation: number
  words: number
  draft: boolean
}): Promise<string> {
  const { name, alt, overwrite } = nameFor(o.generation, o.started)
  const text = summaryFile({
    paragraphs: o.paragraphs,
    dateLabel: o.now.toLocaleDateString(undefined, { dateStyle: "full" }),
    wordsHeard: o.words,
    title: o.title,
    draft: o.draft,
    format: "markdown",
  })
  const path = await invoke<string>("summary_write_file", {
    folder: o.folder,
    name,
    alt,
    text,
    overwrite,
  })
  sermonState.files.set(o.generation, baseName(path))
  return path
}
