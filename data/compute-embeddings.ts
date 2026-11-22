/// <reference types="bun-types" />
/**
 * Exports KJV verses to JSON for embedding. A Rust binary then computes the
 * embeddings with the ONNX model.
 *
 * Usage:
 * 1. bun run download:model         (fetch the ONNX model into models/embedding)
 * 2. bun run export:verses          (this script)
 * 3. bun run precompute:embeddings  (embed every verse into embeddings/verses.bin)
 */

import { Database } from "bun:sqlite"
import { join } from "node:path"
import { mkdir } from "node:fs/promises"

const DATA_DIR = import.meta.dir
const DB_PATH = join(DATA_DIR, "hark.db")
const OUTPUT_PATH = join(DATA_DIR, "verses-for-embedding.json")

async function main() {
  await mkdir(join(DATA_DIR, "..", "embeddings"), { recursive: true })

  console.log("\n📖 Exporting KJV verses for embedding...\n")

  const db = new Database(DB_PATH, { readonly: true })

  // Get all KJV verses (translation_id = 1)
  const verses = db
    .query(
      "SELECT id, book_name, chapter, verse, text FROM verses WHERE translation_id = 1 ORDER BY id",
    )
    .all() as Array<{
    id: number
    book_name: string
    chapter: number
    verse: number
    text: string
  }>

  console.log(`  Found ${verses.length} KJV verses`)

  // Write to JSON for the Rust precompute binary
  const output = verses.map((v) => ({
    id: v.id,
    text: v.text,
    ref: `${v.book_name} ${v.chapter}:${v.verse}`,
  }))

  await Bun.write(OUTPUT_PATH, JSON.stringify(output))
  console.log(`  ✓ Exported to ${OUTPUT_PATH}`)
  console.log(`\n  Next: bun run precompute:embeddings (needs bun run download:model first)\n`)

  db.close()
}

main().catch((err) => {
  console.error("❌ Export failed:", err)
  process.exit(1)
})
