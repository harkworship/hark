/** What the finder calls its rows, and what its send button says about one. */
import { bookLabel } from "@/lib/bible-reference"
import type { Row } from "@/search/rows"
import type { SongHit, Verse } from "@/types"

export function songMeta(hit: SongHit, inSchedule: boolean): string {
  return [
    hit.number != null && `No. ${hit.number}`,
    hit.collection,
    hit.verses > 0 && `${hit.verses} ${hit.verses === 1 ? "verse" : "verses"}`,
    inSchedule && "In schedule",
  ]
    .filter(Boolean)
    .join(" · ")
}

export function verseTitle(v: Verse): string {
  return `${bookLabel(v.book_name)} ${v.chapter}:${v.verse}`
}

/** What Enter does to the row, said on the send button. */
export function sendLabel(row: Row | undefined): string {
  switch (row?.kind) {
    case "song":
      return "Send song to Preview"
    case "verse":
      return `Send ${verseTitle(row.verse)} to Preview`
    case "reference":
      return row.ref.startVerse == null ? `Open ${row.label}` : `Send ${row.label} to Preview`
    case "media":
      return `Send ${row.item.kind} to Preview`
    case "deck":
      return "Send slides to Preview"
    case "picker":
      return "Open the Bible"
    default:
      return "Send to Preview"
  }
}
