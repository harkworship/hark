/**
 * Downloads Bible source data: the public domain translations Hark builds
 * hark.db from (the sources-1 release of harkworship/hark-packs), plus the
 * cross-references dataset from openbible.info (CC BY).
 *
 * Run: bun run data/download-sources.ts
 */

import { mkdir, rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"

const DATA_DIR = import.meta.dir
const SOURCES_DIR = join(DATA_DIR, "sources")
const CROSS_REFS_DIR = join(DATA_DIR, "cross-refs")

// Public domain translations only, in scrollmapper JSON. The KJV is the exact
// text the installers ship, so the precomputed verse embeddings line up.
const SOURCES_ZIP_URL =
  "https://github.com/harkworship/hark-packs/releases/download/sources-1/bible-sources-1.zip"

const EXPECTED_TRANSLATIONS = ["KJV.json", "SpaRV.json", "FreJND.json", "PorBLivre.json"]

const CROSS_REFS_URL = "https://a.openbible.info/data/cross-references.zip"

async function downloadFile(url: string, dest: string): Promise<void> {
  console.log(`  Downloading ${url}...`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to download ${url}: ${res.status}`)
  const buffer = await res.arrayBuffer()
  await Bun.write(dest, buffer)
  const sizeMB = (buffer.byteLength / 1024 / 1024).toFixed(1)
  console.log(`  ✓ Saved ${dest} (${sizeMB} MB)`)
}

function isZip(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 && // P
    bytes[1] === 0x4b && // K
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  )
}

async function unzip(zipPath: string, destDir: string): Promise<void> {
  // Windows has no `unzip` binary; use PowerShell's Expand-Archive instead.
  if (process.platform === "win32") {
    const proc = Bun.spawn(
      [
        "powershell",
        "-NoProfile",
        "-Command",
        `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${destDir}' -Force`,
      ],
      { stdout: "inherit", stderr: "inherit" },
    )
    const exitCode = await proc.exited
    if (exitCode !== 0) {
      throw new Error(`Expand-Archive failed (exit ${exitCode}) for ${zipPath}`)
    }
    return
  }

  const proc = Bun.spawn(["unzip", "-o", zipPath, "-d", destDir], {
    stdout: "inherit",
    stderr: "inherit",
  })
  const exitCode = await proc.exited
  if (exitCode !== 0) {
    throw new Error(`unzip failed (exit ${exitCode}) for ${zipPath}`)
  }
}

async function downloadSourcesZip(): Promise<void> {
  const allPresent = EXPECTED_TRANSLATIONS.every((f) => existsSync(join(SOURCES_DIR, f)))
  if (allPresent) {
    console.log("  ⏭ All translations already present, skipping zip download")
    return
  }

  // Stage the zip in DATA_DIR so it extracts as `data/sources/...` (the zip's
  // internal layout has a top-level `sources/` directory).
  const zipDest = join(DATA_DIR, "sources.zip")
  await downloadFile(SOURCES_ZIP_URL, zipDest)

  const head = new Uint8Array(await Bun.file(zipDest).slice(0, 4).arrayBuffer())
  if (!isZip(head)) {
    await rm(zipDest, { force: true })
    throw new Error(`${SOURCES_ZIP_URL} did not return a zip file.`)
  }

  console.log("  📦 Extracting sources.zip...")
  await unzip(zipDest, DATA_DIR)
  await rm(zipDest, { force: true })

  const missing = EXPECTED_TRANSLATIONS.filter((f) => !existsSync(join(SOURCES_DIR, f)))
  if (missing.length > 0) {
    throw new Error(`Zip extracted but missing expected files: ${missing.join(", ")}`)
  }
  console.log(`  ✓ Extracted ${EXPECTED_TRANSLATIONS.length} translations`)
}

async function downloadCrossRefs(): Promise<void> {
  const crossRefFile = join(CROSS_REFS_DIR, "cross_references.txt")
  const existing = Bun.file(crossRefFile)
  if ((await existing.exists()) && existing.size > 1000) {
    console.log("  ⏭ cross_references.txt already exists, skipping")
    return
  }

  const zipDest = join(CROSS_REFS_DIR, "cross-references.zip")
  await downloadFile(CROSS_REFS_URL, zipDest)
  await unzip(zipDest, CROSS_REFS_DIR)
  await rm(zipDest, { force: true })
}

async function main() {
  await mkdir(SOURCES_DIR, { recursive: true })
  await mkdir(CROSS_REFS_DIR, { recursive: true })

  console.log("\n📖 Downloading public domain Bible translations...\n")
  await downloadSourcesZip()

  console.log("\n🔗 Downloading cross-references...\n")
  await downloadCrossRefs()

  console.log("\n✅ All source data downloaded!\n")
}

main().catch((err) => {
  console.error("❌ Download failed:", err)
  process.exit(1)
})
