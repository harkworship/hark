import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { fileToBase64 } from "@/lib/file-base64"
import type { DraftNotes } from "./draft"

export type DropKind = "deck" | "notes" | "other" | "unknown"

const DECK = /\.(?:pptx|harkpres)$/i
// Match NotesFormat in Rust before reading a whole drop into the webview.
// UTF-8 can use four bytes per character plus a three-byte byte order mark.
const TEXT_BYTES = 100_000 * 4 + 3
const NOTE_LIMITS = new Map([
  ["docx", 5 * 1024 * 1024],
  ["pdf", 10 * 1024 * 1024],
  ["txt", TEXT_BYTES],
  ["md", TEXT_BYTES],
  ["markdown", TEXT_BYTES],
])

function noteLimit(name: string) {
  const dot = name.lastIndexOf(".")
  return dot > 0 ? NOTE_LIMITS.get(name.slice(dot + 1).toLowerCase()) : undefined
}

/** What one dropped file is, by its name. */
export function dropKind(name: string): DropKind {
  if (DECK.test(name)) return "deck"
  if (noteLimit(name)) return "notes"
  return "other"
}

export interface Routed {
  decks: File[]
  /** The first notes file. A second one is ignored: a deck is made from one. */
  notes: File | null
  other: File[]
}

export function route(files: File[]): Routed {
  const out: Routed = { decks: [], notes: null, other: [] }
  for (const f of files) {
    const kind = dropKind(f.name)
    if (kind === "deck") out.decks.push(f)
    else if (kind === "notes") out.notes ??= f
    else out.other.push(f)
  }
  return out
}

const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
const NOTE_TYPES = [
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
]

/** Until drop, the webview may give neither a file name nor a specific MIME type. */
export function dragCarries(
  types: readonly string[],
  items?: ArrayLike<{ type: string }>,
): DropKind | null {
  if (!types.includes("Files")) return null
  const mimes = items ? Array.from(items, (i) => i.type) : []
  if (mimes.includes(PPTX)) return "deck"
  if (!mimes.length || mimes.some((m) => !m || m === "application/octet-stream")) return "unknown"
  if (mimes.some((m) => NOTE_TYPES.includes(m))) return "notes"
  return "other"
}

/** Keep a dropped notes file where the Rust side can read it, and say where. */
export async function stashDropped(file: File): Promise<DraftNotes> {
  const limit = noteLimit(file.name)
  if (limit && file.size > limit) {
    return Promise.reject(
      "The file is too big to read. Use a smaller file or paste the notes instead.",
    )
  }
  const path = await invoke<string>("stash_notes", {
    name: file.name,
    data: await fileToBase64(file),
  })
  return { path, name: file.name }
}

/** Ask for one notes file. Null when the picker was closed. */
export async function pickNotes(): Promise<DraftNotes | null> {
  const picked = await open({
    multiple: false,
    filters: [{ name: "Notes", extensions: [...NOTE_LIMITS.keys()] }],
  })
  if (typeof picked !== "string") return null
  return { path: picked, name: picked.replace(/.*[\\/]/, "") }
}
