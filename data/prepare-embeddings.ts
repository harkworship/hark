/**
 * Sets up everything Hark needs from scratch.
 *
 *   Phase 1 – Python environment (.venv, for the Bible Gateway download)
 *   Phase 2 – Download Bible data (pre-built zip + cross-refs)
 *   Phase 3 – Build hark.db (SQLite + FTS5)
 *   Phase 4 – Download the ONNX embedding model
 *   Phase 5 – Export KJV verses to JSON
 *   Phase 6 – Pre-compute verse embeddings
 *   Phase 7 – Download Whisper model for local STT
 *
 * Every phase is idempotent: if its output artifacts already exist it is
 * skipped. Pass --force to re-run everything regardless.
 *
 * Run: bun run setup:all
 *      bun run setup:all --force
 */

import { join } from "node:path"
import { existsSync } from "node:fs"
import { ensurePythonEnv, PROJECT_ROOT } from "./lib/python-env"
import { embeddingFiles } from "./download-model"

const DATA_DIR = join(PROJECT_ROOT, "data")

const KJV_SOURCE = join(DATA_DIR, "sources", "KJV.json")
const NIV_SOURCE = join(DATA_DIR, "sources", "NIV.json")
const ESV_SOURCE = join(DATA_DIR, "sources", "ESV.json")
const CROSS_REFS = join(DATA_DIR, "cross-refs", "cross_references.txt")
const HYMNAL_JSON = join(DATA_DIR, "sources", "adventist-hymnal.json")
const POPULAR_HYMNAL_JSON = join(DATA_DIR, "sources", "popular-hymnal.json")
const TWI_HYMNAL_JSON = join(DATA_DIR, "sources", "twi-hymnal.json")
const NKEKAHO_HYMNAL_JSON = join(DATA_DIR, "sources", "nkekaho-hymnal.json")
const DB_PATH = join(DATA_DIR, "hark.db")
const VERSES_JSON = join(DATA_DIR, "verses-for-embedding.json")
const EMB_BIN = join(PROJECT_ROOT, "embeddings", "verses.bin")
const IDS_BIN = join(PROJECT_ROOT, "embeddings", "verses-ids.bin")
const EMB_MANIFEST = `${EMB_BIN}.json`
const WHISPER_MODEL = join(PROJECT_ROOT, "models", "whisper", "ggml-large-v3-turbo-q8_0.bin")

const force = process.argv.includes("--force")

function shouldSkip(label: string, ...artifacts: string[]): boolean {
  if (force) return false
  const allExist = artifacts.every((p) => existsSync(p))
  if (allExist) {
    console.log(`  ⏭ Skip: ${label} (artifacts already exist)`)
  }
  return allExist
}

async function run(cmd: string[], cwd?: string, extraEnv?: Record<string, string>): Promise<void> {
  const proc = Bun.spawn(cmd, {
    stdout: "inherit",
    stderr: "inherit",
    cwd: cwd ?? PROJECT_ROOT,
    env: { ...process.env, ...extraEnv },
  })
  const exitCode = await proc.exited
  if (exitCode !== 0) {
    throw new Error(`Command failed (exit ${exitCode}): ${cmd.join(" ")}`)
  }
}

async function main() {
  console.log("\n╔══════════════════════════════════════════════╗")
  console.log("║   Hark – Full Setup Pipeline                ║")
  console.log("╚══════════════════════════════════════════════╝")
  if (force) console.log("  (--force: re-running all phases)\n")

  // Phase 1: Python environment
  console.log("\n━━━ Phase 1/7: Python environment ━━━")
  await ensurePythonEnv(["meaningless"])

  // Phase 2: Bible source data (pre-built zip + cross-refs)
  console.log("\n━━━ Phase 2/7: Download Bible source data ━━━")
  if (!shouldSkip("Bible source data", KJV_SOURCE, NIV_SOURCE, ESV_SOURCE, CROSS_REFS)) {
    await run(["bun", "run", join(DATA_DIR, "download-sources.ts")])
  }

  // Phase 2b: Adventist Hymnal (parsed into JSON for the DB build)
  console.log("\n━━━ Phase 2b/7: Download Adventist Hymnal ━━━")
  if (!shouldSkip("Adventist Hymnal", HYMNAL_JSON)) {
    await run(["bun", "run", join(DATA_DIR, "download-hymnal.ts")])
  }

  // Phase 2c: Popular Hymns (~200 PD classics for the DB build)
  console.log("\n━━━ Phase 2c/7: Download Popular Hymns ━━━")
  if (!shouldSkip("Popular Hymns", POPULAR_HYMNAL_JSON)) {
    await run(["bun", "run", join(DATA_DIR, "download-popular-hymnal.ts")])
  }

  // Phase 2d: Twi SDA Hymnal + Nkekaho supplements (for the DB build)
  console.log("\n━━━ Phase 2d/7: Download Twi SDA Hymnal ━━━")
  if (!shouldSkip("Twi SDA Hymnal", TWI_HYMNAL_JSON, NKEKAHO_HYMNAL_JSON)) {
    await run(["bun", "run", join(DATA_DIR, "download-twi-hymnal.ts")])
  }

  // Phase 3: Build Bible database
  console.log("\n━━━ Phase 3/7: Build Bible database ━━━")
  if (!shouldSkip("Bible database", DB_PATH)) {
    await run(["bun", "run", join(DATA_DIR, "build-bible-db.ts")])
  }

  // Phase 4: embedding model
  console.log("\n━━━ Phase 4/7: Download embedding model ━━━")
  if (!shouldSkip("embedding model", ...embeddingFiles())) {
    await run(["bun", "run", join(DATA_DIR, "download-model.ts")])
  }

  // Phase 5: Export verses to JSON
  console.log("\n━━━ Phase 5/7: Export verses to JSON ━━━")
  if (!shouldSkip("verses JSON", VERSES_JSON)) {
    if (!existsSync(DB_PATH)) {
      console.error("  ❌ hark.db not found. Run phases 2-3 first (or remove --force skip).")
      process.exit(1)
    }
    await run(["bun", "run", join(DATA_DIR, "compute-embeddings.ts")])
  }

  // Phase 6: Pre-compute embeddings
  console.log("\n━━━ Phase 6/7: Pre-compute verse embeddings ━━━")
  if (!shouldSkip("precomputed embeddings", EMB_BIN, IDS_BIN, EMB_MANIFEST)) {
    await run(["bun", "run", "precompute:embeddings"])
  }

  // Phase 7: Whisper model
  console.log("\n━━━ Phase 7/7: Download Whisper model ━━━")
  if (!shouldSkip("Whisper model", WHISPER_MODEL)) {
    await run(["bun", "run", join(DATA_DIR, "download-whisper-model.ts")])
  }

  // Done
  console.log("\n╔══════════════════════════════════════════════╗")
  console.log("║   ✅ Setup complete!                          ║")
  console.log("╚══════════════════════════════════════════════╝\n")
}

main().catch((err) => {
  console.error("\n❌ Pipeline failed:", err.message ?? err)
  process.exit(1)
})
