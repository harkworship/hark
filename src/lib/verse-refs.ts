/**
 * Finds the verse references in what Hark heard, so a caption or transcript
 * line can mark them in Glacier. It reads the way speech comes out of the
 * transcriber: "John 3:16", "Romans 8:28-30", "First Peter 2", "John chapter 3
 * verse 16". A book name alone, with no chapter after it, is not a reference.
 */

const BOOKS = [
  "Genesis",
  "Exodus",
  "Leviticus",
  "Numbers",
  "Deuteronomy",
  "Joshua",
  "Judges",
  "Ruth",
  "Samuel",
  "Kings",
  "Chronicles",
  "Ezra",
  "Nehemiah",
  "Esther",
  "Job",
  "Psalms?",
  "Proverbs",
  "Ecclesiastes",
  "Song of Solomon",
  "Song of Songs",
  "Isaiah",
  "Jeremiah",
  "Lamentations",
  "Ezekiel",
  "Daniel",
  "Hosea",
  "Joel",
  "Amos",
  "Obadiah",
  "Jonah",
  "Micah",
  "Nahum",
  "Habakkuk",
  "Zephaniah",
  "Haggai",
  "Zechariah",
  "Malachi",
  "Matthew",
  "Mark",
  "Luke",
  "John",
  "Acts",
  "Romans",
  "Corinthians",
  "Galatians",
  "Ephesians",
  "Philippians",
  "Colossians",
  "Thessalonians",
  "Timothy",
  "Titus",
  "Philemon",
  "Hebrews",
  "James",
  "Peter",
  "Jude",
  "Revelation",
]

// Book names start with a capital, as the transcriber writes them, so "job 2"
// in the middle of a sentence is not taken for a reference.
const ORDINAL = String.raw`(?:(?:[123]|I{1,3}|First|Second|Third|1st|2nd|3rd)\s+)?`
const BOOK = `(?:${BOOKS.join("|")})`
const RANGE = String.raw`(?:\s*(?:[-–]|to)\s*\d+)?`
const VERSE = String.raw`(?:(?::|\s+verses?\s+)\d+${RANGE})?`
const REF = new RegExp(String.raw`\b${ORDINAL}${BOOK}\s+(?:chapter\s+)?\d+${VERSE}\b`, "g")

export interface TextPart {
  text: string
  /** The words are a verse reference. */
  ref: boolean
}

/** The text cut into plain runs and verse references, in order. */
export function splitVerseRefs(text: string): TextPart[] {
  const parts: TextPart[] = []
  let at = 0
  for (const m of text.matchAll(REF)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index), ref: false })
    parts.push({ text: m[0], ref: true })
    at = m.index + m[0].length
  }
  if (at < text.length) parts.push({ text: text.slice(at), ref: false })
  return parts
}
