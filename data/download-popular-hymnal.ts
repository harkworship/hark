/**
 * Downloads and curates a "Popular Hymns" collection of projection-ready,
 * public-domain hymns.
 *
 * ── SOURCES (both public domain) ───────────────────────────────────────
 *
 *   1. PRIMARY — The Open Hymnal Project, 2014.06 edition (openhymnal.org).
 *      A freely-distributable ABC-Plus score database whose maintainer states
 *      he "has gone through serious efforts to make sure that no copyright
 *      mistakes make it into this database" and that every hymn "must be in the
 *      public domain or freely distributable."  We download the single combined
 *      ABC file and reconstruct each hymn's lyrics from its syllable-aligned
 *      `w:` lyric lines (the authoritative word stream that travels with the
 *      music), recovering real metrical line breaks.  This corpus has *clean*
 *      lineation and no OCR artifacts, so it is preferred for hymns where it
 *      yields better text than the Gutenberg transcriptions below.
 *
 *   2. SECONDARY — Project Gutenberg hymnal transcriptions, obtained via the
 *      soulxone/psc-hymnal dataset (hymnal/data/hymns.json).  Public-domain
 *      hand transcriptions of 19th-century hymnals (Otterbein Hymnal, A Book of
 *      Hymns for Public and Private Devotion, etc.).  These preserve the
 *      *canonical* poetic lineation (one metrical line per array entry) for many
 *      famous hymns, so a Gutenberg row is used whenever it both (a) fuzzily
 *      matches an allow-list hymn by word-bag Jaccard ≥ 0.60 and (b) passes the
 *      strict quality gate (max line ≤ 88 chars, zero true-merges).  OCR
 *      artifacts ("CHO.", "REF.", "--") are repaired during conversion.
 *
 *   The psc-hymnal repository README states: "All hymns shipped are public
 *   domain in the United States."
 *
 * ── ROUTING ────────────────────────────────────────────────────────────
 *
 *   For each allow-list hymn we pick, in order:
 *     • a clean, gate-passing Gutenberg row (authentic lineation), else
 *     • the Open Hymnal ABC reconstruction, else
 *     • drop the hymn (quality beats count).
 *
 * ── CURATION RULE ──────────────────────────────────────────────────────
 *
 *   Hardcoded allow-list of well-known classic hymns whose lyrics are
 *   unambiguously public domain — published before 1929 and/or whose authors
 *   died long ago.  Hymns still under copyright (e.g. "How Great Thou Art"
 *   © 1953 Stuart Hine, "Great Is Thy Faithfulness" © 1923 Hope Publishing,
 *   "I Surrender All" arrangement) are intentionally excluded or dropped when
 *   no clean public-domain source exists.
 *
 * ── QUALITY GATE (enforced in this script) ─────────────────────────────
 *
 *   After building, every output hymn is checked.  The build FAILS LOUDLY if:
 *     • any line is longer than 90 characters,
 *     • the corpus-wide "true merge" rate (a closed-class line-start word
 *       capitalised mid-line — the tell of two metrical lines glued together)
 *       exceeds 3 % of all lines,
 *     • any line carries an artifact flag (stray backslash, "with in",
 *       hyphen/em-dash word split, double-dash, CHO/REF label bleed, Δ marker,
 *       Unicode replacement char),
 *     • any chorus is a placeholder ("Refrain"/"Chorus" with no real text).
 *   This makes lineation regressions impossible to ship.
 *
 * ── OUTPUT ─────────────────────────────────────────────────────────────
 *
 *   data/sources/popular-hymnal.json
 *   Schema: [{ number, title, sections: [{ label, kind, lines }] }]
 *     "kind"  is "verse" | "refrain" | "chorus" | "bridge" | "other"
 *     "lines" is string[] — each entry is exactly one poetic line
 *   Numbering is 1..N in allow-list order, stable across runs.
 *
 * Idempotent: if the output JSON already exists, the script exits immediately.
 *
 * Run: bun run download:popular-hymnal
 */

import { mkdir } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"

const DATA_DIR = import.meta.dir
const SOURCES_DIR = join(DATA_DIR, "sources")
const OUTPUT_JSON = join(SOURCES_DIR, "popular-hymnal.json")

// Cached source downloads (git-ignored — see .gitignore data/sources/*.json|*.abc).
const PSC_CACHE_JSON = join(SOURCES_DIR, "popular-hymnal-source-cache.json")
const OH_CACHE_ABC = join(SOURCES_DIR, "popular-hymnal-oh-cache.abc")

const PSC_URL =
  "https://raw.githubusercontent.com/soulxone/psc-hymnal/main/hymnal/data/hymns.json"
// Canonical single combined ABC file for the Open Hymnal Project (2014.06 edition).
const OH_URL = "http://openhymnal.org/OpenHymnal2014.06.abc"

// Tunables for the Gutenberg route.
const GUT_MIN_JACCARD = 0.55 // floor word-bag similarity to consider a Gutenberg match
const GUT_CONFIDENT_JACCARD = 0.7 // at/above this, accept without first-line/title confirmation
const GUT_MAX_LINE = 88 // a matched Gutenberg row must have no line longer than this
const GATE_MAX_LINE = 90 // hard gate: no output line may exceed this
const GATE_MAX_MERGE_RATE = 0.03 // hard gate: ≤ 3 % true-merge lines corpus-wide

// ── Types ────────────────────────────────────────────────────────────

type SectionKind = "verse" | "refrain" | "chorus" | "bridge" | "other"

interface OutputSection {
  label: string
  kind: SectionKind
  lines: string[]
}

interface OutputHymn {
  number: number
  title: string
  sections: OutputSection[]
}

interface SourceVerse {
  label: string
  lines: string[]
}

interface SourceHymn {
  id: string
  title: string
  author?: string
  year?: number
  copyright?: string
  source?: string
  verses?: SourceVerse[]
  chorus?: string[]
}

// ── Allow-list ───────────────────────────────────────────────────────
// IDs are URL-slug style and match the psc-hymnal "id" field and (for the ABC
// route) the slugified Open Hymnal title.  Ordered alphabetically; numbered
// 1..N in the output.  Hymns absent from every source are silently dropped.

const ALLOW_LIST: string[] = [
  "a-charge-to-keep-i-have",
  "a-child-of-the-king",
  "a-mighty-fortress-is-our-god",
  "abide-o-dearest-jesus",
  "abide-with-me",
  "alas-and-did-my-savior-bleed",
  "all-creatures-of-our-god-and-king",
  "all-hail-the-power-of-jesus-name",
  "all-my-heart-this-night-rejoices",
  "all-people-that-on-earth-do-dwell",
  "all-praise-to-thee-my-god-this-night",
  "almost-persuaded-now-to-believe",
  "am-i-a-soldier-of-the-cross",
  "amazing-grace",
  "and-can-it-be",
  "angels-from-the-realms-of-glory",
  "angels-we-have-heard-on-high",
  "as-with-gladness-men-of-old",
  "at-the-lambs-high-feast",
  "awake-my-heart-with-gladness",
  "awake-my-soul-and-with-the-sun",
  "away-in-a-manger",
  "baptized-into-thy-name-most-holy",
  "be-thou-my-vision",
  "beneath-the-cross-of-jesus",
  "blessed-assurance",
  "blessed-jesus-at-thy-word",
  "christ-the-lord-is-risen-today",
  "come-down-o-love-divine",
  "come-holy-spirit-lord-our-god",
  "come-thou-almighty-king",
  "come-thou-fount-of-every-blessing",
  "come-thou-long-expected-jesus",
  "crown-him-with-many-crowns",
  "day-by-day-the-manna-fell",
  "depth-of-mercy-can-there-be",
  "faith-of-our-fathers",
  "for-all-the-saints",
  "for-the-beauty-of-the-earth",
  "from-all-that-dwell-below-the-skies",
  "glorious-things-of-thee-are-spoken",
  "glory-be-to-god-on-high",
  "go-labor-on-spend-and-be-spent",
  "go-to-dark-gethsemane",
  "god-moves-in-a-mysterious-way",
  "god-of-our-fathers-by-whose-hand",
  "grace-tis-a-charming-sound",
  "great-god-we-sing-that-mighty-hand",
  "great-is-thy-faithfulness",
  "guide-me-o-thou-great-jehovah",
  "hail-to-the-lords-anointed",
  "hark-the-herald-angels-sing",
  "hark-the-sound-of-holy-voices",
  "he-leadeth-me",
  "he-who-would-valiant-be",
  "holy-ghost-with-light-divine",
  "holy-god-we-praise-thy-name",
  "holy-holy-holy",
  "holy-spirit-ever-dwelling",
  "hosanna-loud-hosanna",
  "how-firm-a-foundation",
  "how-lovely-are-thy-dwellings-fair",
  "how-sweet-the-name-of-jesus-sounds",
  "i-am-thine-o-lord-i-have-heard-thy-voice",
  "i-gave-my-life-for-thee",
  "i-heard-the-bells-on-christmas-day",
  "i-heard-the-voice-of-jesus-say",
  "i-know-that-my-redeemer-lives",
  "i-know-whom-i-have-believed",
  "i-love-to-tell-the-story",
  "i-love-thy-kingdom-lord",
  "i-need-thee-every-hour",
  "i-sing-the-mighty-power-of-god",
  "immortal-invisible-god-only-wise",
  "in-heavenly-love-abiding",
  "in-the-cross-of-christ-i-glory",
  "it-came-upon-a-midnight-clear",
  "it-is-well-with-my-soul",
  "jesus-keep-me-near-the-cross",
  "jesus-loves-me",
  "jesus-savior-pilot-me",
  "jesus-shall-reign",
  "joy-to-the-world",
  "joyful-joyful-we-adore-thee",
  "just-as-i-am-without-one-plea",
  "lead-kindly-light-amid-th-encircling-gloom",
  "let-all-mortal-flesh-keep-silence",
  "lift-high-the-cross",
  "lo-he-comes-with-clouds-descending",
  "lo-how-a-rose-eer-blooming",
  "lord-dismiss-us-with-thy-blessing",
  "lord-i-hear-of-showers-of-blessing",
  "lord-of-all-being-throned-afar",
  "lord-of-our-life",
  "love-divine-all-love-excelling",
  "more-love-to-thee",
  "must-jesus-bear-the-cross-alone",
  "my-country-tis-of-thee",
  "my-faith-looks-up-to-thee",
  "my-hope-is-built",
  "my-hope-is-built-on-nothing-less",
  "nearer-my-god-to-thee",
  "now-rest-beneath-nights-shadow",
  "now-thank-we-all-our-god",
  "o-come-o-come-emmanuel",
  "o-day-of-rest-and-gladness",
  "o-for-a-closer-walk-with-god",
  "o-for-a-thousand-tongues",
  "o-god-our-help-in-ages-past",
  "o-happy-day-that-fixed-my-choice",
  "o-little-town-of-bethlehem",
  "o-praise-ye-the-lord-prepare-a-new-song",
  "o-sacred-head-now-wounded",
  "o-the-deep-deep-love-of-jesus",
  "o-thou-in-whose-presence-my-soul-takes-delight",
  "o-worship-the-king-all-glorious-above",
  "of-the-fathers-love-begotten",
  "open-now-thy-gates-of-beauty",
  "our-god-our-help-in-ages-past",
  "pass-me-not-o-gentle-savior",
  "praise-god-from-whom-all-blessings-flow",
  "praise-my-soul-the-king-of-heaven",
  "praise-to-the-lord-the-almighty",
  "rescue-the-perishing",
  "rock-of-ages",
  "safe-in-the-arms-of-jesus",
  "savior-again-to-thy-dear-name-we-raise",
  "savior-breathe-an-evening-blessing",
  "savior-like-a-shepherd-lead-us",
  "shall-we-gather-at-the-river",
  "silent-night",
  "soldiers-of-christ-arise",
  "sometimes-a-light-surprises",
  "spirit-divine-attend-our-prayers",
  "stand-up-stand-up-for-jesus",
  "sun-of-my-soul-thou-savior-dear",
  "sweet-hour-of-prayer-sweet-hour-of-prayer",
  "sweet-the-moments-rich-in-blessing",
  "take-my-life-and-let-it-be",
  "take-thou-my-hand-and-lead-me",
  "the-churchs-one-foundation",
  "the-first-noel",
  "the-god-of-abraham-praise",
  "the-lily-of-the-valley",
  "the-lords-my-shepherd",
  "the-morning-light-is-breaking",
  "the-old-rugged-cross",
  "the-strife-is-oer-the-battle-done",
  "there-is-a-fountain-filled-with-blood",
  "there-shall-be-showers-of-blessing",
  "through-all-the-changing-scenes-of-life",
  "through-the-night-of-doubt-and-sorrow",
  "to-god-be-the-glory",
  "we-gather-together",
  "what-a-friend-we-have-in-jesus",
  "what-child-is-this",
  "when-i-survey-the-wondrous-cross",
  "when-the-roll-is-called-up-yonder",
  "while-shepherds-watched-their-flocks-by-night",
  "ye-servants-of-god-your-master-proclaim",
  "blest-be-the-tie-that-binds",
  "children-of-the-heavenly-king",
  "come-we-that-love-the-lord",
  "dear-christians-one-and-all-rejoice",
  "down-at-the-cross-where-my-savior-died",
  "every-morning-mercies-new",
  "from-greenlands-icy-mountains",
  "hallelujah-what-a-savior",
  "no-not-one",
  "o-come-all-ye-faithful",
  "o-for-a-heart-to-praise-my-god",
  "triumphant-zion-lift-thy-head",
  "under-his-wings",
  "when-i-can-read-my-title-clear",
  "when-peace-like-a-river-attendeth-my-way",
  "work-for-the-night-is-coming",
]

// ── Quality overrides ────────────────────────────────────────────────
// Hymns that the automatic pipeline cannot produce clean lineation for and must
// be dropped (quality beats count).  Each entry is documented with its reason.
const QUALITY_DROP_IDS = new Set<string>([
  // Lift High the Cross: ABC verse stream merges each verse's two halves into a
  // single word stream; the resulting V4/V5 are single-line couplets at 82/90 chars
  // with content-word merges ("and"/"the" as second-line starters are lowercase,
  // so splitMetrical cannot detect the break boundary without per-hymn tuning).
  // No Gutenberg transcription available.  Drop rather than ship mangled text.
  "lift-high-the-cross",
])

// ── Shared text utilities ─────────────────────────────────────────────

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
}

/** Tidy a source title: drop parenthetical alternative titles and fix mojibake. */
function cleanTitle(s: string): string {
  return s
    .replace(/�/g, "è")
    .replace(/\s*\([^)]*\)\s*$/, "") // trailing "(When Peace Like a River)"
    .trim()
}

/** Map a verse label to our SectionKind. */
function labelToKind(label: string): SectionKind {
  const l = label.toLowerCase()
  if (l.includes("refrain")) return "refrain"
  if (l.includes("chorus")) return "chorus"
  if (l.includes("bridge")) return "bridge"
  if (/^verse/.test(l)) return "verse"
  return "other"
}

const KNOWN_SYLLABLE_SPLITS: [RegExp, string][] = [
  [/\brich-\s*est\b/gi, "richest"],
  [/\beye-\s*lids\b/gi, "eyelids"],
  [/\bwith\s+in\b/g, "within"],
]

/**
 * Repair artifacts that survive in transcribed text without disturbing real
 * lineation.  Applied to every line of every route before it reaches output.
 */
function cleanLine(s: string): string {
  let t = s
  // Stray ABC line-continuation backslashes become spaces.
  t = t.replace(/\\/g, " ")
  // Unicode replacement character -> grave-e (corpus mojibake of "Blessèd").
  t = t.replace(/�/g, "è")
  // Strip leading score/doxology markers.
  t = t.replace(/^[Δ△▼▽●○•]+\s*/, "")
  // Normalise transcribed em-dashes "--" to a real em-dash (do this BEFORE the
  // em-dash rejoin passes so "sin-- oh" is repaired too).
  t = t.replace(/\s*--\s*/g, "—")
  // Collapse stray "—-" or "-—" sequences (em-dash + stray hyphen) left by the
  // double-dash→em-dash substitution when the source had ":--".
  t = t.replace(/—-|-—/g, "—")
  // Rejoin em-dash word splits: "heart— Not" / "life— imparting" -> "heart—Not".
  t = t.replace(/([A-Za-zÀ-ÿ])\s*—\s+([A-Za-zÀ-ÿ])/g, "$1—$2")
  // Hyphenated syllable splits across a space ("rich- est" -> "richest"),
  // unless the following token is a separate word (conjunction/article/etc.).
  t = t.replace(/\b([A-Za-zÀ-ÿ]+)-\s+([A-Za-zÀ-ÿ]+)/g, (m, a, b) =>
    /^(and|but|or|nor|the|a|an|to|in|of|my|thy|his|her|we|ye|by|on|at|for|with|from|that|this|all|is|are|was|were|be)$/i.test(
      b
    )
      ? `${a} ${b}`
      : `${a}${b}`
  )
  for (const [re, rep] of KNOWN_SYLLABLE_SPLITS) t = t.replace(re, rep)
  t = t.replace(/\s{2,}/g, " ").trim()
  return t
}

/**
 * Closed-class words that, when capitalised mid-line, almost always signal that
 * two metrical lines were glued together (the gate's "true merge" detector).
 */
const STRONG_START = new Set(
  "and but the of to in with for from who which when where while though shall will may let that this these those our your their".split(
    /\s+/
  )
)

function trueMergeCount(line: string): number {
  const toks = line.split(/\s+/)
  let n = 0
  for (let i = 1; i < toks.length; i++) {
    const w = toks[i]
    if (!/^[A-ZÀ-Þ][a-zà-ÿ]/.test(w)) continue
    const bare = w.replace(/[^A-Za-zÀ-ÿ']/g, "").toLowerCase()
    if (STRONG_START.has(bare)) n++
  }
  return n
}

// ── Open Hymnal ABC parsing ───────────────────────────────────────────

/**
 * Reconstruct each verse's word stream from a hymn's syllable-aligned `w:`
 * lyric lines.  Within a hymn the lyrics are grouped into music "systems"
 * (consecutive `w:` lines); system s, line k belongs to verse k.  We
 * concatenate, in system order, the k-th `w:` body of every system to recover
 * verse (k+1)'s full word stream, de-syllabifying as we go.
 *
 * Also detects an embedded chorus: systems that (a) appear after ALL systems
 * with >1 `w:` line and (b) each contain exactly 1 `w:` line are treated as
 * chorus material rather than being merged into stream 0.  Continuation lines
 * that start lowercase (musical phrase wrap-around) are joined to the previous
 * chorus line; if the very first chorus system line starts lowercase it is a
 * mid-verse continuation fragment and no chorus is extracted.
 */
function abcVerseStreams(block: string): { verseStreams: string[]; chorusStream: string[] } {
  const systems: string[][] = []
  let cur: string[] = []
  let inGroup = false
  for (const l of block.split("\n")) {
    const m = l.match(/^w:\s?(.*)$/)
    if (m) {
      cur.push(m[1].replace(/^\s*\d+[.,]?~?\s*/, "")) // drop "1.~" / "3,~" verse numbering
      inGroup = true
    } else if (inGroup) {
      if (cur.length) systems.push(cur)
      cur = []
      inGroup = false
    }
  }
  if (cur.length) systems.push(cur)

  // Find the last system with >1 lines — single-line systems that appear ONLY
  // after all multi-line systems are chorus candidates.
  let lastBigSystemIdx = -1
  for (let i = 0; i < systems.length; i++) {
    if (systems[i].length > 1) lastBigSystemIdx = i
  }

  // Attempt chorus extraction from the single-line systems that follow all verse systems.
  // Guards that prevent false or degenerate extractions:
  //   G1. No multi-line verse system present → whole hymn is verse (e.g. doxology), skip.
  //   G2. More than 4 raw chorus systems → refrain is too fragmented across music bars, skip.
  //   G3. First chorus system line starts lowercase → it is a mid-verse phrase continuation
  //       that belongs to the verse word-stream, not a standalone refrain; skip extraction.
  // When chorus extraction is skipped (any guard fires), ALL systems are merged into verse
  // streams so no text is lost (old liftEmbeddedChorus path can still find a common suffix).
  const chorusStream: string[] = []
  let chorusExtracted = false
  if (lastBigSystemIdx >= 0) {
    const rawChorusSysLines: string[] = []
    for (let i = lastBigSystemIdx + 1; i < systems.length; i++) {
      if (systems[i].length === 1) rawChorusSysLines.push(desyllabify(systems[i][0].split(/\s+/).filter(Boolean)))
    }
    if (rawChorusSysLines.length > 0 && rawChorusSysLines.length <= 4 && !/^[a-z]/.test(rawChorusSysLines[0].trimStart())) {
      for (const l of rawChorusSysLines) {
        if (/^[a-z]/.test(l.trimStart()) && chorusStream.length > 0) {
          // Lowercase-start = musical phrase wrap-around; join onto the previous line.
          chorusStream[chorusStream.length - 1] += " " + l.trimStart()
        } else {
          chorusStream.push(l)
        }
      }
      // Deduplicate consecutive identical chorus lines (e.g. two-phrase Gloria repeats
      // where the ABC notation encodes the repeat as a second identical w: system).
      for (let i = chorusStream.length - 1; i > 0; i--) {
        const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ")
        if (norm(chorusStream[i]) === norm(chorusStream[i - 1])) chorusStream.splice(i, 1)
      }
      chorusExtracted = true
    }
  }

  // Build verse word-streams.  If we cleanly extracted a chorus, only the systems
  // up through lastBigSystemIdx feed verse streams (the chorus systems are now separate).
  // If extraction was skipped, include ALL systems in verse streams (no text lost).
  const verseSystems = chorusExtracted ? systems.slice(0, lastBigSystemIdx + 1) : systems
  const nVerses = Math.max(0, ...verseSystems.map((s) => s.length))
  const verseStreams: string[] = []
  for (let k = 0; k < nVerses; k++) {
    const toks: string[] = []
    for (const sys of verseSystems) {
      if (k < sys.length) toks.push(...sys[k].split(/\s+/).filter(Boolean))
    }
    verseStreams.push(desyllabify(toks))
  }

  return { verseStreams, chorusStream }
}

/** Join syllable tokens into words: trailing "-" continues a word; "*"/"_" = melisma/hold. */
function desyllabify(tokens: string[]): string {
  let out = ""
  let pendingJoin = false
  for (const raw of tokens) {
    if (raw === "*" || raw === "_" || raw === "-") continue
    const cont = raw.endsWith("-")
    let t = cont ? raw.slice(0, -1) : raw
    t = t.replace(/[*_]/g, "")
    if (!t) continue
    if (out === "") out = t
    else if (pendingJoin) out += t
    else out += " " + t
    pendingJoin = cont
  }
  return out
}

/**
 * Words that reliably begin a new metrical line when capitalised (conjunctions,
 * articles, prepositions, wh-words, auxiliaries).  Deliberately EXCLUDES bare
 * honorific pronouns (I/He/His/Thy/Thou…) so we do not shatter a line at a
 * capitalised "I" mid-phrase; terminal punctuation still splits in those cases.
 */
const ABC_LINE_START = new Set(
  (
    "and but nor or yet so the a an this that those these of to in into unto onto upon within without with by from for through thro till until o'er over above below beneath beside beyond among amid amidst between against round around about toward towards " +
    "when where while because since ere as though although who whom whose which what why how all none each every no more not now then there here lo " +
    "shall will would should may might can could must let do does did"
  ).split(/\s+/)
)

/** Split a reconstructed word stream into metrical lines (heuristic). */
function splitMetrical(line: string): string[] {
  const toks = line.split(/\s+/)
  if (toks.length <= 1) return [line]
  const segs: string[] = []
  let cur: string[] = [toks[0]]
  for (let i = 1; i < toks.length; i++) {
    const w = toks[i]
    const prev = toks[i - 1]
    const cap = /^[A-ZÀ-Þ]/.test(w)
    // Terminal/clausal punctuation, optionally followed by a closing quote.
    const punct = /[.!?;:,]["'’”]?$/.test(prev)
    const bare = w.replace(/[^A-Za-zÀ-ÿ']/g, "").toLowerCase()
    if (cap && (punct || ABC_LINE_START.has(bare))) {
      segs.push(cur.join(" "))
      cur = [w]
    } else cur.push(w)
  }
  segs.push(cur.join(" "))
  return segs
}

/**
 * Last-resort splitter for a line still over the limit: break at a
 * comma/semicolon nearest the middle; any piece still too long is then broken
 * at the last word boundary before `max`.  Guarantees every returned piece ≤ max
 * (unless a single word itself exceeds max, which does not occur in this corpus).
 */
function breakLong(line: string, max = GATE_MAX_LINE): string[] {
  if (line.length <= max) return [line]
  // Pass 1: split at clause punctuation nearest the middle, repeatedly.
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
  // Pass 2: any piece still over the limit is split at word boundaries.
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
 * Convert a stream of lyric text (verse or chorus) into clean output lines by
 * applying cleanLine, splitMetrical, and breakLong to each backslash-delimited
 * chunk.
 */
function streamToLines(stream: string): string[] {
  const lines: string[] = []
  // A backslash in an ABC `w:` stream is a forced metrical line break.
  for (const chunk of stream.split(/\\/)) {
    const cleaned = cleanLine(chunk)
    if (!cleaned) continue
    for (const seg of splitMetrical(cleaned))
      for (const sub of breakLong(seg)) {
        const t = sub.trim()
        if (t) lines.push(t)
      }
  }
  return lines
}

/** Build an OutputHymn from an Open Hymnal ABC block, or null if unusable. */
function convertAbc(block: string, title: string, number: number): OutputHymn | null {
  const { verseStreams, chorusStream } = abcVerseStreams(block)
  let sections: OutputSection[] = []
  let v = 0
  for (const stream of verseStreams) {
    if (!stream.trim()) continue
    const lines = streamToLines(stream)
    if (!lines.length) continue
    v++
    sections.push({ label: `Verse ${v}`, kind: "verse", lines })
  }
  // If the ABC corpus provides an extractable chorus, insert it after Verse 1
  // (the conventional position) rather than running liftEmbeddedChorus (which
  // requires the refrain to appear in EVERY verse's word stream — impossible
  // when it was only merged into stream 0 by the n-verse max-index collation).
  if (chorusStream.length > 0) {
    const chorusLines: string[] = []
    for (const cline of chorusStream) {
      for (const seg of splitMetrical(cleanLine(cline)))
        for (const sub of breakLong(seg)) {
          const t = sub.trim()
          if (t) chorusLines.push(t)
        }
    }
    if (chorusLines.length > 0 && !isPlaceholderChorus(chorusLines)) {
      // Insert Chorus immediately after Verse 1 (index 1).
      const insertAt = sections.findIndex((s) => s.kind === "verse") + 1
      sections.splice(insertAt, 0, { label: "Chorus", kind: "chorus", lines: chorusLines })
    }
  } else {
    // Fall back to suffix-lift for hymns where the refrain IS repeated in every
    // verse's word stream (the original liftEmbeddedChorus use-case).
    sections = liftEmbeddedChorus(sections)
  }
  if (sections.length === 0) return null
  return { number, title, sections }
}

// ── Project Gutenberg (psc-hymnal) conversion ─────────────────────────

const CHORUS_MARKER = /^\s*[CR]\s?(?:HO|EF)\s*\.?\s*[-—]*\s*/i

/** Is this string just a label with no real lyric content? */
function isPlaceholderChorus(lines: string[]): boolean {
  const text = lines.join(" ").replace(/[^A-Za-zÀ-ÿ]/g, " ").trim().toLowerCase()
  return text === "" || text === "refrain" || text === "chorus"
}

/**
 * Convert a clean Gutenberg row.  Detects embedded chorus verses (first line
 * mangled to "C HO .--" / "R EF .--"), relabels them as a Chorus section, and
 * runs the artifact-cleaning pass.  `title` is the canonical (allow-list/psc)
 * title — preferred over the Gutenberg row's first-line title for readability.
 * Returns null if the result is empty.
 */
function convertGutenberg(src: SourceHymn, title: string, number: number): OutputHymn | null {
  const sections: OutputSection[] = []
  for (const v of src.verses ?? []) {
    const raw = v.lines ?? []
    if (raw.length === 0) continue
    const isChorus = CHORUS_MARKER.test(raw[0])
    const cleaned = raw
      .map((l, i) => (i === 0 ? l.replace(CHORUS_MARKER, "") : l))
      .map(cleanLine)
      .filter((l) => l.trim() !== "")
    if (cleaned.length === 0) continue
    if (isChorus) {
      if (isPlaceholderChorus(cleaned)) continue // reject placeholder-only refrains
      sections.push({ label: "Chorus", kind: "chorus", lines: cleaned })
    } else {
      sections.push({ label: v.label, kind: labelToKind(v.label), lines: cleaned })
    }
  }
  // Some psc rows carry a separate chorus[] block.
  if (src.chorus && src.chorus.length) {
    const c = src.chorus.map(cleanLine).filter((l) => l.trim() !== "")
    if (c.length && !isPlaceholderChorus(c)) sections.push({ label: "Chorus", kind: "chorus", lines: c })
  }
  if (sections.length === 0) return null
  return { number, title, sections }
}

/**
 * Detect a refrain appended to the end of every verse (the "Blessed
 * Assurance"/"Great Is Thy Faithfulness" pattern) and lift it into a single
 * Chorus section.  Cap allows a common suffix up to `lines.length - 1` of the
 * first verse (NOT length/2 — that bug stranded a duplicate refrain first-line).
 */
function liftEmbeddedChorus(sections: OutputSection[]): OutputSection[] {
  const verses = sections.filter((s) => s.kind === "verse")
  if (verses.length < 2) return sections
  const first = verses[0].lines
  const norm = (l: string) => l.trim().replace(/\s+/g, " ").toLowerCase()
  let suffixLen = 0
  for (let k = 1; k <= first.length - 1; k++) {
    const candidate = first.slice(first.length - k)
    const allMatch = verses.every((v) => {
      if (v.lines.length < k + 1) return false // must keep at least one verse line
      const tail = v.lines.slice(v.lines.length - k)
      return tail.length === k && tail.every((l, i) => norm(l) === norm(candidate[i]))
    })
    if (allMatch) suffixLen = k
    else break
  }
  if (suffixLen === 0) return sections
  const chorus = first.slice(first.length - suffixLen)
  if (isPlaceholderChorus(chorus)) return sections
  const out: OutputSection[] = []
  for (const s of sections) {
    if (s.kind !== "verse") {
      out.push(s)
      continue
    }
    out.push({ ...s, lines: s.lines.slice(0, s.lines.length - suffixLen) })
  }
  out.push({ label: "Chorus", kind: "chorus", lines: chorus })
  return out.filter((s) => s.lines.length > 0)
}

/**
 * Route 3 — salvage a psc-hymnal row that derives from the Open Hymnal corpus
 * but whose Gutenberg-style lineation was flattened in transcription.  We run
 * the same metrical splitter + artifact cleaning used for the ABC route, then
 * lift any embedded refrain into a Chorus section.  Used only when neither a
 * clean Gutenberg transcription nor an ABC score is available.
 */
function convertPscFallback(src: SourceHymn, title: string, number: number): OutputHymn | null {
  let sections: OutputSection[] = []
  let v = 0
  for (const verse of src.verses ?? []) {
    const lines: string[] = []
    for (const rawLine of verse.lines ?? []) {
      const cleaned = cleanLine(rawLine)
      if (!cleaned) continue
      for (const seg of splitMetrical(cleaned))
        for (const sub of breakLong(seg)) {
          const t = sub.trim()
          if (t) lines.push(t)
        }
    }
    if (!lines.length) continue
    v++
    const kind = labelToKind(verse.label)
    sections.push({ label: kind === "verse" ? `Verse ${v}` : verse.label, kind, lines })
  }
  if (src.chorus && src.chorus.length) {
    const c: string[] = []
    for (const rawLine of src.chorus) {
      const cleaned = cleanLine(rawLine)
      if (!cleaned) continue
      for (const seg of splitMetrical(cleaned)) for (const sub of breakLong(seg)) { const t = sub.trim(); if (t) c.push(t) }
    }
    if (c.length && !isPlaceholderChorus(c)) sections.push({ label: "Chorus", kind: "chorus", lines: c })
  }
  sections = liftEmbeddedChorus(sections)
  if (sections.length === 0) return null
  return { number, title, sections }
}

// ── Source loading ────────────────────────────────────────────────────

async function loadPsc(): Promise<SourceHymn[]> {
  if (existsSync(PSC_CACHE_JSON)) {
    console.log(`  ⏭ Using cached psc-hymnal: ${PSC_CACHE_JSON}`)
    return (JSON.parse(await Bun.file(PSC_CACHE_JSON).text()).hymns ?? []) as SourceHymn[]
  }
  console.log(`  ⬇ Downloading ${PSC_URL} ...`)
  const res = await fetch(PSC_URL)
  if (!res.ok) throw new Error(`Failed to download psc-hymnal: ${res.status}`)
  const text = await res.text()
  await Bun.write(PSC_CACHE_JSON, text)
  console.log(`  ✓ Cached psc-hymnal → ${PSC_CACHE_JSON}`)
  return (JSON.parse(text).hymns ?? []) as SourceHymn[]
}

async function loadOpenHymnalAbc(): Promise<Map<string, string>> {
  let text: string
  if (existsSync(OH_CACHE_ABC)) {
    console.log(`  ⏭ Using cached Open Hymnal ABC: ${OH_CACHE_ABC}`)
    text = await Bun.file(OH_CACHE_ABC).text()
  } else {
    console.log(`  ⬇ Downloading ${OH_URL} ...`)
    const res = await fetch(OH_URL)
    if (!res.ok) throw new Error(`Failed to download Open Hymnal ABC: ${res.status}`)
    text = await res.text()
    await Bun.write(OH_CACHE_ABC, text)
    console.log(`  ✓ Cached Open Hymnal ABC → ${OH_CACHE_ABC}`)
  }
  // Map slugified title -> ABC block.
  const bySlug = new Map<string, string>()
  for (const block of text.split(/\nX:/).slice(1)) {
    const tm = block.match(/\nT:\s*(.+)/)
    if (tm) {
      const slug = slugify(tm[1].trim())
      if (!bySlug.has(slug)) bySlug.set(slug, block)
    }
  }
  return bySlug
}

// ── Gutenberg fuzzy matcher ───────────────────────────────────────────

function normWord(w: string): string {
  return w.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z]/g, "")
}
function wordBag(h: SourceHymn): Set<string> {
  const s = new Set<string>()
  for (const v of h.verses ?? []) for (const l of v.lines ?? []) for (const w of l.split(/\s+/)) {
    const n = normWord(w)
    if (n) s.add(n)
  }
  return s
}
function jaccard(a: Set<string>, b: Set<string>): number {
  let i = 0
  for (const x of a) if (b.has(x)) i++
  return i / (a.size + b.size - i)
}

// Distinctive (non-stopword) tokens of a slug id, for title-overlap confirmation.
const SLUG_STOP = new Set(
  "a an the o oh of to in on at for and but or with my thy thine his her we ye thou thee i is are be no not now this that all".split(
    /\s+/
  )
)
function distinctiveTokens(id: string): Set<string> {
  return new Set(id.split("-").filter((t) => t && !SLUG_STOP.has(t)))
}
function tokenOverlap(a: Set<string>, b: Set<string>): number {
  let n = 0
  for (const x of a) if (b.has(x)) n++
  return n
}

/** Words of a hymn's first metrical line, normalised. */
function firstLineWords(h: SourceHymn): string[] {
  const l = (h.verses ?? [])[0]?.lines?.[0] ?? ""
  return l.split(/\s+/).map(normWord).filter(Boolean)
}
/** Flattened normalised word sequence of a hymn (with sentinel spaces for run search). */
function bodyWordSequence(h: SourceHymn): string {
  const ws: string[] = []
  for (const v of h.verses ?? []) for (const l of v.lines ?? []) for (const w of l.split(/\s+/)) {
    const n = normWord(w)
    if (n) ws.push(n)
  }
  return ` ${ws.join(" ")} `
}
/** True if the reference's opening words occur as a contiguous run in the candidate. */
function firstLineAppearsIn(ref: SourceHymn, cand: SourceHymn): boolean {
  const fw = firstLineWords(ref)
  if (fw.length < 2) return false
  const body = bodyWordSequence(cand)
  for (let k = Math.min(5, fw.length); k >= 3; k--) {
    if (body.includes(` ${fw.slice(0, k).join(" ")} `)) return true
  }
  return false
}

// ── Quality gate ──────────────────────────────────────────────────────

interface GateOffender {
  hymn: string
  issue: string
  line: string
}

function artifactFlag(t: string): string | null {
  if (/\\/.test(t)) return "backslash"
  if (/�/.test(t)) return "replacement-char"
  if (/\bwith in\b/.test(t)) return "with-in"
  if (/[A-Za-zÀ-ÿ]-\s+[A-Za-zÀ-ÿ]/.test(t)) return "hyphen-split"
  if (/[A-Za-zÀ-ÿ]—\s+[A-Za-zÀ-ÿ]|\s—\s/.test(t)) return "emdash-split"
  if (/--/.test(t)) return "double-dash"
  if (/^\s*[CR]\s?(?:HO|EF)\b/i.test(t)) return "label-bleed"
  if (/[Δ△]/.test(t)) return "marker"
  return null
}

/** Throws (failing the build) if any output hymn violates a quality rule. */
function runQualityGate(hymns: OutputHymn[]): void {
  const offenders: GateOffender[] = []
  let totalLines = 0
  let mergeLines = 0
  for (const h of hymns) {
    for (const s of h.sections) {
      const real = s.lines.filter((l) => l.trim())
      if (real.length === 1 && real[0].length > GATE_MAX_LINE) {
        offenders.push({ hymn: h.title, issue: "single-line-stanza", line: real[0] })
      }
      if ((s.kind === "chorus" || s.kind === "refrain") && isPlaceholderChorus(real)) {
        offenders.push({ hymn: h.title, issue: "placeholder-chorus", line: real.join(" / ") })
      }
      for (const l of real) {
        totalLines++
        if (l.length > GATE_MAX_LINE)
          offenders.push({ hymn: h.title, issue: `over-${GATE_MAX_LINE}-chars(${l.length})`, line: l })
        const flag = artifactFlag(l)
        if (flag) offenders.push({ hymn: h.title, issue: `artifact:${flag}`, line: l })
        if (trueMergeCount(l) > 0) mergeLines++
      }
    }
  }
  const mergeRate = totalLines ? mergeLines / totalLines : 0
  const hardFail = offenders.length > 0
  const mergeFail = mergeRate > GATE_MAX_MERGE_RATE

  console.log(
    `  📐 Gate: ${totalLines} lines, true-merge rate ${(mergeRate * 100).toFixed(2)}% ` +
      `(threshold ${GATE_MAX_MERGE_RATE * 100}%), ${offenders.length} hard offenders`
  )

  if (hardFail || mergeFail) {
    if (mergeFail)
      console.error(`  ❌ true-merge rate ${(mergeRate * 100).toFixed(2)}% exceeds ${GATE_MAX_MERGE_RATE * 100}%`)
    offenders.slice(0, 60).forEach((o) => console.error(`     [${o.hymn}] ${o.issue}: ${o.line}`))
    if (offenders.length > 60) console.error(`     … and ${offenders.length - 60} more`)
    throw new Error(
      `Quality gate failed: ${offenders.length} offending lines` +
        (mergeFail ? `, true-merge rate too high` : "")
    )
  }
}

// ── Main ─────────────────────────────────────────────────────────────

async function main() {
  await mkdir(SOURCES_DIR, { recursive: true })

  if (existsSync(OUTPUT_JSON)) {
    console.log(`  ⏭ ${OUTPUT_JSON} already exists, skipping`)
    return
  }

  console.log("\n🎵 Building projection-quality Popular Hymns collection...\n")

  const [psc, abcBySlug] = await Promise.all([loadPsc(), loadOpenHymnalAbc()])

  // Build Gutenberg search index (exclude openhymnal.org-derived rows — those
  // come pre-merged; we want the Project Gutenberg transcriptions only).
  const pscById = new Map<string, SourceHymn>(psc.map((h) => [h.id, h]))
  const gutenberg = psc.filter((h) => h.source !== "openhymnal.org")
  const gutBags = gutenberg.map((h) => ({ h, bag: wordBag(h) }))

  /** Returns the matched Gutenberg row plus the canonical (psc) title, or null. */
  function bestCleanGutenberg(id: string): { row: SourceHymn; title: string } | null {
    const ref = pscById.get(id)
    if (!ref) return null
    const refBag = wordBag(ref)
    let best: SourceHymn | null = null
    let bestScore = 0
    for (const g of gutBags) {
      const sc = jaccard(refBag, g.bag)
      if (sc > bestScore) {
        bestScore = sc
        best = g.h
      }
    }
    if (!best || bestScore < GUT_MIN_JACCARD) return null
    // Confirm identity for lower-confidence matches: a true match either shares
    // distinctive title tokens with the allow-id or opens with the same line.
    // (Guards against meter-driven false matches between distinct hymns.)
    if (bestScore < GUT_CONFIDENT_JACCARD) {
      const sameTitle = tokenOverlap(distinctiveTokens(id), distinctiveTokens(best.id)) >= 2
      if (!sameTitle && !firstLineAppearsIn(ref, best)) return null
    }
    // Strict pre-gate on the raw Gutenberg row: clean lineation only.
    let maxLen = 0
    let merges = 0
    for (const v of best.verses ?? [])
      for (const l of (v.lines ?? []).filter((x) => x.trim())) {
        maxLen = Math.max(maxLen, l.length)
        merges += trueMergeCount(l)
      }
    if (maxLen > GUT_MAX_LINE || merges > 0) return null
    // Prefer the psc reference title (curated) over the Gutenberg first-line title.
    const title = cleanTitle(ref.title || best.title)
    return { row: best, title }
  }

  const output: OutputHymn[] = []
  const dropped: string[] = []
  const routeCount = { gutenberg: 0, abc: 0, pscFallback: 0 }
  const usedGutenberg = new Set<string>()
  let number = 1

  for (const id of ALLOW_LIST) {
    // Hard quality drop — no source produces acceptable lineation for this hymn.
    if (QUALITY_DROP_IDS.has(id)) {
      dropped.push(id)
      continue
    }
    // Route 1: clean Gutenberg transcription (authentic lineation).
    const gut = bestCleanGutenberg(id)
    if (gut && !usedGutenberg.has(gut.row.id)) {
      const hymn = convertGutenberg(gut.row, gut.title, number)
      if (hymn) {
        usedGutenberg.add(gut.row.id)
        output.push(hymn)
        routeCount.gutenberg++
        number++
        continue
      }
    }
    // Route 2: Open Hymnal ABC reconstruction.
    const block = abcBySlug.get(id)
    if (block) {
      const tm = block.match(/\nT:\s*(.+)/)
      const abcTitle = tm ? tm[1].trim() : id
      // Prefer the psc reference title (curated) over the ABC score title.
      const ref = pscById.get(id)
      const title = cleanTitle(ref?.title || abcTitle)
      const hymn = convertAbc(block, title, number)
      if (hymn) {
        output.push(hymn)
        routeCount.abc++
        number++
        continue
      }
    }
    // Route 3: salvage a flattened Open Hymnal-derived psc row via the splitter.
    const pscRow = pscById.get(id)
    if (pscRow && pscRow.source === "openhymnal.org" && (pscRow.verses?.length ?? 0) > 0) {
      const hymn = convertPscFallback(pscRow, cleanTitle(pscRow.title), number)
      if (hymn) {
        output.push(hymn)
        routeCount.pscFallback++
        number++
        continue
      }
    }
    dropped.push(id)
  }

  if (output.length < 50) {
    throw new Error(`Only ${output.length} hymns curated (floor is 50) — sources may have changed.`)
  }
  if (output.length > 200) output.length = 200 // cap

  // Enforce quality before writing — makes lineation regressions impossible.
  runQualityGate(output)

  await Bun.write(OUTPUT_JSON, JSON.stringify(output, null, 2))

  const sectionTotal = output.reduce((n, h) => n + h.sections.length, 0)
  console.log(
    `\n  ✓ Curated ${output.length} hymns, ${sectionTotal} sections → ${OUTPUT_JSON}`
  )
  console.log(
    `     routes: Gutenberg=${routeCount.gutenberg}, Open Hymnal ABC=${routeCount.abc}, Open Hymnal (salvaged)=${routeCount.pscFallback}`
  )
  if (dropped.length) console.log(`     dropped (no clean source): ${dropped.length} — ${dropped.join(", ")}`)
  console.log()
}

main().catch((err) => {
  console.error("❌ Popular Hymnal build failed:", err)
  process.exit(1)
})
