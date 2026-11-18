/**
 * Downloads and parses the Seventh-day Adventist Hymnal (public-domain raw text)
 * from github.com/ariseforgod/adventist_hymnal into a single parsed JSON file:
 *
 *   data/sources/adventist-hymnal.json
 *     [{ number, title, sections: [{ label, kind, lines }] }]
 *
 * The repo stores one hymn per file as `raw_text/NNN.txt`:
 *
 *   001 – Praise to the Lord      ← number, " – " separator, title
 *                                 ← blank line(s)
 *   1                             ← bare number = stanza marker
 *   Praise to the Lord, ...       ← stanza body (lines until the next marker)
 *
 *   Refrain                       ← word marker = refrain/chorus
 *   O praise Him! ...
 *
 * Run: bun run data/download-hymnal.ts
 */

import { mkdir, rm, readdir, readFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"

const DATA_DIR = import.meta.dir
const SOURCES_DIR = join(DATA_DIR, "sources")
const OUTPUT_JSON = join(SOURCES_DIR, "adventist-hymnal.json")

// One tarball instead of 694 individual requests (kinder to GitHub, faster).
const TARBALL_URL =
  "https://codeload.github.com/ariseforgod/adventist_hymnal/tar.gz/refs/heads/master"

// ── Types ────────────────────────────────────────────────────────────
export type SectionKind = "verse" | "refrain" | "chorus" | "bridge" | "other"

export interface HymnSection {
  label: string // "Verse 1", "Refrain", "Chorus"
  kind: SectionKind
  lines: string[]
}

export interface Hymn {
  number: number
  title: string
  sections: HymnSection[]
}

// ── Parser ───────────────────────────────────────────────────────────

/** Word markers that introduce a non-stanza section, optionally numbered
 *  ("Refrain", "Chorus 2"). Kept to a known set so a short lyric line like
 *  "Alleluia!" is never mistaken for a section header. */
const WORD_MARKER =
  /^(refrain|chorus|bridge|coda|ending|interlude|vamp|tag|antiphon)(\s+\d+)?:?$/i

/** First line of a file: `001 – Praise to the Lord` (en-dash, em-dash, or hyphen). */
const TITLE_LINE = /^(\d+)\s*[–—-]\s*(.+)$/

function markerKind(word: string): SectionKind {
  const w = word.toLowerCase()
  if (w === "refrain") return "refrain"
  if (w === "chorus") return "chorus"
  if (w === "bridge") return "bridge"
  return "other"
}

/**
 * Parse one raw hymn file. `fallbackNumber` (from the filename) is used only
 * when the title line has no leading number.
 */
export function parseHymn(raw: string, fallbackNumber: number): Hymn {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n")

  // Title: first non-empty line.
  let i = 0
  while (i < lines.length && lines[i].trim() === "") i++
  const titleLine = (lines[i] ?? "").trim()
  i++

  let number = fallbackNumber
  let title = titleLine
  const titleMatch = TITLE_LINE.exec(titleLine)
  if (titleMatch) {
    number = parseInt(titleMatch[1], 10)
    title = titleMatch[2].trim()
  }

  const sections: HymnSection[] = []
  let current: HymnSection | null = null

  for (; i < lines.length; i++) {
    const t = lines[i].trim()
    if (t === "") continue // blanks only separate sections in this format

    if (/^\d+$/.test(t)) {
      // Bare number → stanza marker.
      current = { label: `Verse ${parseInt(t, 10)}`, kind: "verse", lines: [] }
      sections.push(current)
      continue
    }
    const wm = WORD_MARKER.exec(t)
    if (wm) {
      const word = wm[1]
      const label = word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
      current = {
        label: wm[2] ? `${label}${wm[2]}` : label,
        kind: markerKind(word),
        lines: [],
      }
      sections.push(current)
      continue
    }

    // Body line. If a hymn omits a leading "1" marker, open an implicit verse.
    if (!current) {
      current = { label: "Verse 1", kind: "verse", lines: [] }
      sections.push(current)
    }
    current.lines.push(lines[i].trimEnd())
  }

  // Drop any sections that ended up empty (e.g. a trailing marker).
  return { number, title, sections: sections.filter((s) => s.lines.length > 0) }
}

// ── Download + extract ───────────────────────────────────────────────

async function downloadAndExtract(tmpDir: string): Promise<string> {
  const tarPath = join(DATA_DIR, "adventist-hymnal.tar.gz")
  console.log(`  Downloading ${TARBALL_URL}...`)
  const res = await fetch(TARBALL_URL)
  if (!res.ok) throw new Error(`Failed to download tarball: ${res.status}`)
  await Bun.write(tarPath, await res.arrayBuffer())

  await mkdir(tmpDir, { recursive: true })
  // `tar` ships with Windows 10+ (bsdtar), macOS, and Linux.
  const proc = Bun.spawn(["tar", "-xzf", tarPath, "-C", tmpDir], {
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await proc.exited) !== 0) {
    throw new Error(`tar extraction failed for ${tarPath}`)
  }
  await rm(tarPath, { force: true })

  // The tarball extracts to `adventist_hymnal-master/raw_text/`.
  const top = (await readdir(tmpDir)).find((d) =>
    d.startsWith("adventist_hymnal")
  )
  if (!top) throw new Error("Extracted tarball missing expected top-level dir")
  return join(tmpDir, top, "raw_text")
}

// ── Main ─────────────────────────────────────────────────────────────

async function main() {
  await mkdir(SOURCES_DIR, { recursive: true })

  if (existsSync(OUTPUT_JSON)) {
    console.log(`  ⏭ ${OUTPUT_JSON} already exists, skipping`)
    return
  }

  console.log("\n🎵 Downloading Adventist Hymnal...\n")
  const tmpDir = join(DATA_DIR, ".hymnal-tmp")
  let rawTextDir: string
  try {
    rawTextDir = await downloadAndExtract(tmpDir)

    const files = (await readdir(rawTextDir))
      .filter((f) => f.endsWith(".txt"))
      .sort()
    console.log(`  📖 Parsing ${files.length} hymns...`)

    const hymns: Hymn[] = []
    for (const file of files) {
      const fallback = parseInt(file.replace(/\.txt$/, ""), 10) || 0
      const raw = await readFile(join(rawTextDir, file), "utf-8")
      const hymn = parseHymn(raw, fallback)
      if (hymn.title && hymn.sections.length > 0) hymns.push(hymn)
    }

    hymns.sort((a, b) => a.number - b.number)
    await Bun.write(OUTPUT_JSON, JSON.stringify(hymns, null, 2))

    const sectionTotal = hymns.reduce((n, h) => n + h.sections.length, 0)
    console.log(
      `  ✓ Parsed ${hymns.length} hymns, ${sectionTotal} sections → ${OUTPUT_JSON}\n`
    )
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error("❌ Hymnal download failed:", err)
  process.exit(1)
})
