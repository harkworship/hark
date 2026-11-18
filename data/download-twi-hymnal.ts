/**
 * Downloads and curates the **Twi SDA Hymnal** (and its Nkekaho supplements)
 * from twisdahymnal.com into projection-ready Hark hymn-source JSON.
 *
 * ── SOURCE ──────────────────────────────────────────────────────────────
 *
 *   https://twisdahymnal.com — a public Next.js site publishing the Twi
 *   translation of the Seventh-day Adventist Hymnal.  Its sitemap
 *   (https://twisdahymnal.com/sitemap-0.xml) lists 770 hymn-detail pages at
 *   `/hymns/<code-slug>/`.  Each page embeds the page data as
 *   `<script id="__NEXT_DATA__" type="application/json">` whose
 *   `props.pageProps.hymn` object carries the lyrics.  We trust ONLY these
 *   fields: `hymn` (the hymn code, e.g. "1" | "613" | "N1" | "NG3"),
 *   `twi_title`, `english_title`, `twi`, `english`.  All other fields
 *   (midi/score_url/video/…) are ignored.
 *
 *   ACCESS BASIS: public website, no authentication; robots.txt permits
 *   crawling.  We fetch politely (concurrency ≤ 4, a short delay between
 *   batches) and cache every page on disk so re-runs are incremental.
 *
 *   LICENSING POSTURE: this is a Twi translation of the copyrighted SDA
 *   Hymnal.  It is bundled here for church/worship use on the same posture
 *   as the bundled English SDA Hymnal source (community typesetting, not sold).
 *   The Nkekaho codes (N/NG) are a Twi-only supplement collection shipped as a
 *   separate bundled hymnal.
 *
 * ── CODE CLASSES ────────────────────────────────────────────────────────
 *
 *   Numeric  1..695  → MAIN hymns  → data/sources/twi-hymnal.json
 *                      number = int(code), title = twi_title
 *   N#  / NG#  (75)  → SUPPLEMENTS → data/sources/nkekaho-hymnal.json
 *                      number = null, title = "<CODE> · <twi_title>"
 *
 * ── PARSING RULES (derived by inspecting real pages) ────────────────────
 *
 *   • Stanzas are separated by a blank line ("\n\n").  A stanza is a single
 *     continuous run of text — the source does NOT encode individual poetic
 *     line breaks inside a stanza.
 *   • Each verse stanza begins with a verse-number prefix `N.` (spacing is
 *     irregular: "1. ", "4.Word", "1.  Word").  We strip it.
 *   • The Twi chorus/refrain marker is the word `Nnyeso:` (trailing colon),
 *     appearing as its own stanza.  Such a stanza becomes a section with
 *     kind="chorus", label="Chorus" (the canonical English label, matching the
 *     repo's other hymnals); the `Nnyeso:` prefix is stripped from the text.
 *     No other markers occur ("Chorus"/"Refrain"/etc. are absent from Twi).
 *   • LINE SPLITTING: because the source gives no in-stanza line breaks, each
 *     stanza is split into projection lines at TERMINAL punctuation only
 *     (`. ! ? ; :` followed by whitespace) — real clause/sentence boundaries
 *     the author encoded, which align with metrical line ends in the parallel
 *     English text.  Commas are NOT split on (ambiguous: "O, me kra…" is
 *     intra-line).  Twi elisions use an apostrophe ("N'", "w'", "'nuonyam"),
 *     never a period, so the period split never fires on them.  Any line still
 *     over the cap is broken as a last resort at a comma/semicolon nearest the
 *     middle, then at a word boundary (mirrors download-popular-hymnal's
 *     breakLong) — taming genuine run-ons without shattering short phrases.
 *   • English lyrics are NOT emitted (the app pairs Twi against the bundled
 *     English SDA Hymnal).  English is read only for a coverage cross-check.
 *
 * ── QUALITY GATE (enforced here; throws on violation) ───────────────────
 *
 *   The build FAILS LOUDLY if any output hymn:
 *     • has no non-empty section, or a section with no lines,
 *     • has a line longer than GATE_MAX_LINE chars (cap chosen from real Twi
 *       data — Twi run-on lines are longer than English; observed corpus max
 *       is reported, the cap sits safely above it),
 *     • has a line that still carries a leaked verse-number prefix ("^\d+\."),
 *     • has a line containing an HTML tag or entity.
 *   The gate also REPORTS (non-fatal): main-hymn coverage gaps within 1..695
 *   (expect ~0), supplement count (≈75; alerts if < 60), and how many main
 *   hymns have non-empty English.
 *
 * Idempotent: if both output JSONs already exist the script exits immediately.
 * Page fetches are cached under data/sources/twi-hymnal-cache/ (one .json per
 * hymn code) so re-runs are incremental/resumable; > 5 % fetch failures abort.
 *
 * Run: bun run download:twi-hymnal
 */

import { mkdir } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"

const DATA_DIR = import.meta.dir
const SOURCES_DIR = join(DATA_DIR, "sources")
const CACHE_DIR = join(SOURCES_DIR, "twi-hymnal-cache")
const MAIN_JSON = join(SOURCES_DIR, "twi-hymnal.json")
const SUPP_JSON = join(SOURCES_DIR, "nkekaho-hymnal.json")

const SITEMAP_URL = "https://twisdahymnal.com/sitemap-0.xml"

// Politeness / robustness tunables.
const CONCURRENCY = 4
const BATCH_DELAY_MS = 200 // tiny pause between batches
const MAX_FAIL_RATE = 0.05 // abort if > 5 % of pages fail to fetch+parse
const FETCH_RETRIES = 3 // per-page retries (with backoff) before counting a failure
const RETRY_BACKOFF_MS = 600 // base backoff between retries

// Line / quality-gate thresholds.
//   Twi lines run longer than English hymn lines: the source gives no in-stanza
//   line breaks, so terminal-punctuation splitting leaves a few faithful run-on
//   lines.  We break over-target run-ons down to LINE_BREAK_TARGET; the gate cap
//   sits a margin above so it still catches genuine anomalies (e.g. an
//   un-splittable mega-token) rather than being tautological.  Observed
//   full-corpus max after breaking: ~159 chars.
const LINE_BREAK_TARGET = 150 // breakLong's target length
const GATE_MAX_LINE = 175 // hard cap; 25-char margin over the break target
const MAIN_MIN = 1
const MAIN_MAX = 695
const SUPP_EXPECTED = 75
const SUPP_ALERT_BELOW = 60

// ── Types ────────────────────────────────────────────────────────────

type SectionKind = "verse" | "refrain" | "chorus" | "bridge" | "other"

interface OutputSection {
  label: string
  kind: SectionKind
  lines: string[]
}

interface OutputHymn {
  number: number | null
  title: string
  sections: OutputSection[]
}

/** The only fields we trust from props.pageProps.hymn. */
interface RawHymn {
  hymn: string // code: "1" | "613" | "N1" | "NG3"
  twi_title?: string
  english_title?: string
  twi?: string
  english?: string
}

// ── Sitemap → hymn URL list ────────────────────────────────────────────

/**
 * Decode the XML entities the sitemap uses inside <loc> text.  Titles with an
 * apostrophe are escaped as `&apos;` (and `&amp;` etc.); the LIVE URL needs the
 * literal character, so the entity-encoded slug 404s if used verbatim.
 */
function decodeXmlEntities(s: string): string {
  return s
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&") // last, so a literal "&amp;amp;" is not over-decoded
}

/** Extract the leading hymn code from a slug ("613-fight…" → "613", "N1-" → "N1"). */
function codeFromSlug(slug: string): string {
  const m = slug.match(/^([A-Za-z]*\d+)/)
  return (m ? m[1] : slug.split("-")[0]).toUpperCase()
}

function isMainCode(code: string): boolean {
  return /^\d+$/.test(code)
}
function isSupplementCode(code: string): boolean {
  return /^N/.test(code) // N# and NG#
}

interface HymnTarget {
  code: string
  url: string
}

async function fetchHymnTargets(): Promise<HymnTarget[]> {
  console.log(`  ⬇ Fetching sitemap ${SITEMAP_URL} ...`)
  const res = await fetch(SITEMAP_URL)
  if (!res.ok) throw new Error(`Failed to fetch sitemap: ${res.status}`)
  const xml = await res.text()
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => decodeXmlEntities(m[1]))
  const targets: HymnTarget[] = []
  const seen = new Set<string>()
  for (const url of locs) {
    // hymn-detail page: /hymns/<slug>/ (exclude the bare /hymns/ index)
    const m = url.match(/\/hymns\/([^/]+)\/?$/)
    if (!m) continue
    const slug = m[1]
    const code = codeFromSlug(slug)
    if (!isMainCode(code) && !isSupplementCode(code)) continue
    if (seen.has(code)) continue
    seen.add(code)
    targets.push({ code, url })
  }
  console.log(
    `  ✓ Sitemap: ${locs.length} URLs → ${targets.length} hymn pages ` +
      `(${targets.filter((t) => isMainCode(t.code)).length} main, ` +
      `${targets.filter((t) => isSupplementCode(t.code)).length} supplements)`
  )
  return targets
}

// ── Page fetch + cache ──────────────────────────────────────────────────

/** Pull props.pageProps.hymn out of a hymn detail page's __NEXT_DATA__ blob. */
function extractRawHymn(html: string): RawHymn | null {
  const m = html.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/
  )
  if (!m) return null
  let data: { props?: { pageProps?: { hymn?: Record<string, unknown> } } }
  try {
    data = JSON.parse(m[1])
  } catch {
    return null
  }
  const h = data?.props?.pageProps?.hymn
  if (!h || typeof h.hymn !== "string") return null
  return {
    hymn: h.hymn,
    twi_title: typeof h.twi_title === "string" ? h.twi_title : "",
    english_title: typeof h.english_title === "string" ? h.english_title : "",
    twi: typeof h.twi === "string" ? h.twi : "",
    english: typeof h.english === "string" ? h.english : "",
  }
}

/** Fetch one hymn page, using/writing the on-disk cache. Returns null on failure. */
async function loadRawHymn(target: HymnTarget): Promise<RawHymn | null> {
  const cachePath = join(CACHE_DIR, `${target.code}.json`)
  if (existsSync(cachePath)) {
    try {
      return JSON.parse(await Bun.file(cachePath).text()) as RawHymn
    } catch {
      // fall through to re-fetch on a corrupt cache entry
    }
  }
  for (let attempt = 1; attempt <= FETCH_RETRIES; attempt++) {
    try {
      const res = await fetch(target.url, {
        headers: { "User-Agent": "hark-hymnal-importer/1.0 (church worship app)" },
      })
      if (res.ok) {
        const html = await res.text()
        const raw = extractRawHymn(html)
        if (raw) {
          await Bun.write(cachePath, JSON.stringify(raw))
          return raw
        }
        // Parsed nothing usable — a transient/empty render; allow a retry.
      }
    } catch {
      // network error — retry
    }
    if (attempt < FETCH_RETRIES) await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS * attempt))
  }
  return null
}

/** Fetch all targets with bounded concurrency, polite batch delays, on-disk cache. */
async function fetchAll(targets: HymnTarget[]): Promise<{
  hymns: RawHymn[]
  failures: string[]
}> {
  const hymns: RawHymn[] = []
  const failures: string[] = []
  let done = 0
  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    const batch = targets.slice(i, i + CONCURRENCY)
    const results = await Promise.all(
      batch.map(async (t) => ({ t, raw: await loadRawHymn(t) }))
    )
    for (const { t, raw } of results) {
      if (raw) hymns.push(raw)
      else failures.push(t.code)
    }
    done += batch.length
    if (done % 80 === 0 || done === targets.length) {
      process.stdout.write(`\r  … fetched ${done}/${targets.length} (failures: ${failures.length})`)
    }
    if (i + CONCURRENCY < targets.length && BATCH_DELAY_MS > 0) {
      await new Promise((r) => setTimeout(r, BATCH_DELAY_MS))
    }
  }
  process.stdout.write("\n")
  return { hymns, failures }
}

// ── Text cleaning & parsing ─────────────────────────────────────────────

/**
 * Repair mis-encoded Akan letters the source emits.  Some ~21 hymns (mostly the
 * Nkekaho supplements) carry the Akan open vowels typeset with look-alike
 * characters from other scripts instead of the proper Latin Extended ones:
 *   • Greek ε (U+03B5)  → ɛ Latin small open e   (U+025B)
 *   • Hebrew כ (U+05DB) → ɔ Latin small open o   (U+0254)
 * and a stray box-drawing glyph ╏ (U+254F) that leaks in as visual noise is
 * dropped.  Applied to every lyric/title string before any other cleaning, so
 * downstream length/marker logic sees the canonical Akan orthography.
 */
function normalizeAkan(s: string): string {
  return (s ?? "")
    .replace(/ε/g, "ɛ") // Greek ε → ɛ
    .replace(/כ/g, "ɔ") // Hebrew כ → ɔ
    .replace(/╏/g, "") // box-drawing ╏ → strip
}

/** Tidy a title: normalize Akan letters; collapse whitespace; strip stray surrounding quotes. */
function cleanTitle(s: string): string {
  return normalizeAkan(s ?? "")
    .replace(/\s+/g, " ")
    .replace(/^["'\s]+|["'\s]+$/g, "")
    .trim()
}

/**
 * Normalise the rare stray HTML the source occasionally embeds in lyric text.
 * Across the whole corpus only two tags occur, and they need different handling:
 *   • `<br>` / `<br/>` / `<br />`  → a soft break: replace with a SPACE.  (In the
 *     wild it joins a chorus marker to its first word — "Nnyeso<br />Aw'radè"
 *     must stay one token so the marker is still detected.)
 *   • any block tag (`</h2>`, `</p>`, `</div>`, `<h2>`, …) → a STANZA break
 *     ("\n\n").  (It appears glued between a verse end and the next "Nnyeso:"
 *     chorus where a blank line belongs — "dwoo.</h2>Nnyeso:".)
 * Any other tag is stripped (replaced with a space).  There are no HTML entities
 * in the Twi text (verified), but we decode defensively all the same.
 */
function stripHtml(text: string): string {
  let t = normalizeAkan(text) // repair mis-encoded Akan letters before any other cleaning
  t = t.replace(/<br\s*\/?>/gi, " ") // <br> family → soft break
  t = t.replace(/<\/?(?:h[1-6]|p|div|section|article|ul|ol|li)\b[^>]*>/gi, "\n\n") // block tags → stanza break
  t = t.replace(/<[^>]+>/g, " ") // any remaining inline tag → space
  t = decodeXmlEntities(t)
  return t
}

/** Strip a leading verse-number prefix ("4.", "1.  ") from a stanza. */
function stripVerseNumber(stanza: string): string {
  return stanza.replace(/^\s*\d+\s*\.\s*/, "")
}

const NNYESO_RE = /^\s*nnyeso\s*:?\s*/i

/** True if a stanza is a chorus/refrain stanza (Twi marker "Nnyeso:"). */
function isChorusStanza(stanza: string): boolean {
  return NNYESO_RE.test(stanza)
}

/**
 * Last-resort splitter for a line over the cap: break at the comma/semicolon
 * nearest the middle, repeatedly; any piece still too long is broken at the last
 * word boundary before `max`.  Mirrors download-popular-hymnal.ts's breakLong.
 */
function breakLong(line: string, max = LINE_BREAK_TARGET): string[] {
  if (line.length <= max) return [line]
  const stage: string[] = []
  let rest = line
  while (rest.length > max) {
    const stops: number[] = []
    for (let i = 0; i < rest.length; i++) if (rest[i] === "," || rest[i] === ";") stops.push(i)
    if (!stops.length) break
    const mid = rest.length / 2
    let cut = stops[0]
    for (const s of stops) if (Math.abs(s - mid) < Math.abs(cut - mid)) cut = s
    stage.push(rest.slice(0, cut + 1).trim())
    rest = rest.slice(cut + 1).trim()
  }
  stage.push(rest)
  const out: string[] = []
  for (let piece of stage) {
    while (piece.length > max) {
      const cut = piece.lastIndexOf(" ", max)
      if (cut <= 0) break // pathological single long token
      out.push(piece.slice(0, cut).trim())
      piece = piece.slice(cut + 1).trim()
    }
    if (piece) out.push(piece)
  }
  return out.filter(Boolean)
}

/**
 * Split a stanza body (verse-number / Nnyeso prefix already removed) into
 * projection lines at terminal punctuation, then apply breakLong to any line
 * still over the cap.
 */
function stanzaToLines(body: string): string[] {
  const normalized = body.replace(/\s+/g, " ").trim()
  if (!normalized) return []
  const lines: string[] = []
  for (const seg of normalized.split(/(?<=[.!?;:])\s+/)) {
    const s = seg.trim()
    if (!s) continue
    for (const sub of breakLong(s)) {
      const t = sub.trim()
      if (t) lines.push(t)
    }
  }
  return lines
}

/** Parse a raw hymn's TWI text into output sections. */
function parseSections(twi: string): OutputSection[] {
  const stanzas = stripHtml(twi ?? "")
    .split(/\n[ \t]*\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  const sections: OutputSection[] = []
  let verseNo = 0
  let chorusNo = 0
  for (const stanza of stanzas) {
    if (isChorusStanza(stanza)) {
      const body = stanza.replace(NNYESO_RE, "")
      const lines = stanzaToLines(body)
      if (!lines.length) continue
      chorusNo++
      sections.push({
        label: chorusNo === 1 ? "Chorus" : `Chorus ${chorusNo}`,
        kind: "chorus",
        lines,
      })
    } else {
      const body = stripVerseNumber(stanza)
      const lines = stanzaToLines(body)
      if (!lines.length) continue
      verseNo++
      sections.push({ label: `Verse ${verseNo}`, kind: "verse", lines })
    }
  }
  return sections
}

/** Build an OutputHymn from a raw page, or null if it has no usable sections. */
function buildHymn(raw: RawHymn): OutputHymn | null {
  const code = raw.hymn.trim().toUpperCase()
  const twiTitle = cleanTitle(raw.twi_title ?? "")
  const sections = parseSections(raw.twi ?? "")
  if (sections.length === 0) return null
  if (isMainCode(code)) {
    return { number: parseInt(code, 10), title: twiTitle || `Hymn ${code}`, sections }
  }
  // Supplement: number = null, title = "<CODE> · <twi_title>".
  const title = twiTitle ? `${code} · ${twiTitle}` : code
  return { number: null, title, sections }
}

// ── Quality gate ──────────────────────────────────────────────────────

interface GateOffender {
  hymn: string
  issue: string
  line: string
}

const HTML_TAG_RE = /<[^>]+>/
const HTML_ENTITY_RE = /&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);/
const LEAKED_VERSE_NUM_RE = /^\s*\d+\./
// Look-alike characters from foreign scripts that signal source mis-encoding of
// Akan letters: Greek (U+0370–03FF), Hebrew (U+0590–05FF), box-drawing
// (U+2500–257F).  normalizeAkan() should leave zero of these; any survivor is
// reported (non-fatally) so future source drift into a new bad glyph is visible.
const SUSPICIOUS_SCRIPT_RE = /[Ͱ-Ͽ֐-׿─-╿]/gu

/**
 * Throws (failing the build) if any hymn violates a hard rule. Reports max line
 * length and a NON-FATAL warn list of any remaining suspicious-script
 * characters (mis-encoding canaries). Returns the max line length and the count
 * of suspicious characters still present after normalization (expected 0).
 */
function runQualityGate(label: string, hymns: OutputHymn[]): { maxLine: number; suspicious: number } {
  const offenders: GateOffender[] = []
  // Tally of leftover suspicious chars: "U+XXXX 'c'" → occurrence count.
  const suspiciousChars = new Map<string, number>()
  const suspiciousSamples: string[] = []
  let maxLine = 0
  for (const h of hymns) {
    const tag = h.number != null ? `#${h.number}` : h.title
    if (h.sections.length === 0) offenders.push({ hymn: tag, issue: "no-sections", line: "" })
    for (const s of h.sections) {
      const real = s.lines.filter((l) => l.trim())
      if (real.length === 0) offenders.push({ hymn: tag, issue: "empty-section", line: s.label })
      for (const l of real) {
        maxLine = Math.max(maxLine, l.length)
        if (l.length > GATE_MAX_LINE)
          offenders.push({ hymn: tag, issue: `over-${GATE_MAX_LINE}-chars(${l.length})`, line: l })
        if (LEAKED_VERSE_NUM_RE.test(l))
          offenders.push({ hymn: tag, issue: "leaked-verse-number", line: l })
        if (HTML_TAG_RE.test(l)) offenders.push({ hymn: tag, issue: "html-tag", line: l })
        if (HTML_ENTITY_RE.test(l)) offenders.push({ hymn: tag, issue: "html-entity", line: l })
        const found = l.match(SUSPICIOUS_SCRIPT_RE)
        if (found) {
          for (const ch of found) {
            const key = `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")} ${JSON.stringify(ch)}`
            suspiciousChars.set(key, (suspiciousChars.get(key) ?? 0) + 1)
          }
          if (suspiciousSamples.length < 10) suspiciousSamples.push(`[${tag}] ${l}`)
        }
      }
    }
  }
  const suspicious = [...suspiciousChars.values()].reduce((a, b) => a + b, 0)
  console.log(
    `  📐 Gate [${label}]: ${hymns.length} hymns, max line ${maxLine} chars ` +
      `(cap ${GATE_MAX_LINE}), ${offenders.length} hard offenders, ` +
      `${suspicious} suspicious-script chars`
  )
  // NON-FATAL: surface any look-alike characters that survived normalization.
  if (suspicious > 0) {
    const summary = [...suspiciousChars.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k}×${n}`)
      .join(", ")
    console.warn(`     ⚠️  [${label}] suspicious-script chars remain (mis-encoding canary): ${summary}`)
    suspiciousSamples.forEach((s) => console.warn(`        ${s}`))
  }
  if (offenders.length > 0) {
    offenders.slice(0, 60).forEach((o) => console.error(`     [${o.hymn}] ${o.issue}: ${o.line}`))
    if (offenders.length > 60) console.error(`     … and ${offenders.length - 60} more`)
    throw new Error(`Quality gate [${label}] failed: ${offenders.length} offending lines`)
  }
  return { maxLine, suspicious }
}

// ── Main ─────────────────────────────────────────────────────────────

async function main() {
  await mkdir(CACHE_DIR, { recursive: true })

  if (existsSync(MAIN_JSON) && existsSync(SUPP_JSON)) {
    console.log(`  ⏭ ${MAIN_JSON} and ${SUPP_JSON} already exist, skipping`)
    return
  }

  console.log("\n🎵 Building the Twi SDA Hymnal (+ Nkekaho supplements)...\n")

  const targets = await fetchHymnTargets()
  if (targets.length < 700) {
    throw new Error(`Sitemap yielded only ${targets.length} hymn pages (expected ~770) — source may have changed.`)
  }

  console.log(`  ⬇ Fetching ${targets.length} hymn pages (concurrency ${CONCURRENCY}, cache ${CACHE_DIR}) ...`)
  const { hymns: raws, failures } = await fetchAll(targets)

  const failRate = failures.length / targets.length
  console.log(`  ✓ Fetched ${raws.length}/${targets.length} pages (${failures.length} failures, ${(failRate * 100).toFixed(1)}%)`)
  if (failRate > MAX_FAIL_RATE) {
    console.error(`  ❌ Failed codes: ${failures.join(", ")}`)
    throw new Error(
      `Fetch failure rate ${(failRate * 100).toFixed(1)}% exceeds ${MAX_FAIL_RATE * 100}% — aborting (${failures.length} failures).`
    )
  }
  if (failures.length) console.log(`     (failed codes, under threshold: ${failures.join(", ")})`)

  // Build & split into main vs supplement collections.
  const main: OutputHymn[] = []
  const supp: OutputHymn[] = []
  const dropped: string[] = []
  let mainWithEnglish = 0

  for (const raw of raws) {
    const code = raw.hymn.trim().toUpperCase()
    const hymn = buildHymn(raw)
    if (!hymn) {
      dropped.push(code)
      continue
    }
    if (isMainCode(code)) {
      main.push(hymn)
      if ((raw.english ?? "").trim().length > 0) mainWithEnglish++
    } else {
      supp.push(hymn)
    }
  }

  main.sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
  supp.sort((a, b) => a.title.localeCompare(b.title, "en"))

  // ── Coverage cross-check (informational) ──────────────────────────────
  const haveMain = new Set(main.map((h) => h.number))
  const gaps: number[] = []
  for (let n = MAIN_MIN; n <= MAIN_MAX; n++) if (!haveMain.has(n)) gaps.push(n)

  // ── Quality gate (throws on violation) ────────────────────────────────
  const { maxLine: mainMax, suspicious: mainSus } = runQualityGate("main", main)
  const { maxLine: suppMax, suspicious: suppSus } = runQualityGate("supplements", supp)

  // ── Write outputs ─────────────────────────────────────────────────────
  await Bun.write(MAIN_JSON, JSON.stringify(main, null, 2))
  await Bun.write(SUPP_JSON, JSON.stringify(supp, null, 2))

  // ── Report ─────────────────────────────────────────────────────────────
  const mainSections = main.reduce((n, h) => n + h.sections.length, 0)
  const suppSections = supp.reduce((n, h) => n + h.sections.length, 0)
  console.log(`\n  ✓ Main hymns:   ${main.length} (${mainSections} sections) → ${MAIN_JSON}`)
  console.log(`  ✓ Supplements:  ${supp.length} (${suppSections} sections) → ${SUPP_JSON}`)
  console.log(`     max line length: main ${mainMax}, supplements ${suppMax} (cap ${GATE_MAX_LINE})`)
  console.log(`     suspicious-script chars after normalization: ${mainSus + suppSus} (main ${mainSus}, supplements ${suppSus}; expected 0)`)
  console.log(`     main coverage in ${MAIN_MIN}..${MAIN_MAX}: ${main.length} present, ${gaps.length} gaps` +
    (gaps.length ? ` → ${gaps.join(", ")}` : ""))
  console.log(`     main hymns with non-empty English (info only): ${mainWithEnglish}/${main.length}`)
  if (supp.length < SUPP_ALERT_BELOW)
    console.warn(`     ⚠️  supplement count ${supp.length} is below expected ~${SUPP_EXPECTED} (alert threshold ${SUPP_ALERT_BELOW})`)
  else
    console.log(`     supplement count ${supp.length} (expected ~${SUPP_EXPECTED})`)
  if (dropped.length) console.log(`     dropped (no usable Twi text): ${dropped.length} — ${dropped.join(", ")}`)

  // Sample stanza of hymn 1 (≤ 6 lines) for eyeballing.
  const h1 = main.find((h) => h.number === 1)
  if (h1) {
    console.log(`\n  Sample — Twi hymn #1 "${h1.title}", ${h1.sections[0].label}:`)
    h1.sections[0].lines.slice(0, 6).forEach((l) => console.log(`     | ${l}`))
  }
  console.log()
}

main().catch((err) => {
  console.error("\n❌ Twi Hymnal build failed:", err)
  process.exit(1)
})
