/**
 * Downloads the verse-search embedding model into models/embedding.
 *
 * The files come prebuilt and quantized from the onnx-community export on
 * Hugging Face, pinned to one commit, so this needs no Python. It also writes
 * hark-embedding.json, which tells the app how this model prompts and pools.
 *
 * To switch models, change EMBEDDING_MODEL, rerun this script, then rerun
 * `bun run precompute:embeddings`. The app refuses verse vectors built with a
 * different profile.
 *
 * Run: bun run download:model
 */

import { createWriteStream, existsSync } from "node:fs"
import { mkdir, rename, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { PROJECT_ROOT } from "./lib/project-root"

export const EMBEDDING_DIR = join(PROJECT_ROOT, "models", "embedding")

// EmbeddingGemma-300M, 4-bit weights. Measured on an i3-8145U laptop with
// two threads, against the Qwen3-Embedding-0.6B INT8 build Hark used before:
// 57 ms per short query instead of 287 ms, 404 MB of RAM instead of 911 MB,
// and the right verse first for 92% of Hark's sermon test queries and in the
// top five for 98%, with the verse vectors built from this same file. Its
// INT8 build scores 95% first but is five times slower on CPUs without VNNI.
// Licensed under the Gemma Terms of Use.
export const EMBEDDING_MODEL = {
  repo: "onnx-community/embeddinggemma-300m-ONNX",
  revision: "5090578d9565bb06545b4552f76e6bc2c93e4a66",
  files: ["tokenizer.json", "onnx/model_q4.onnx", "onnx/model_q4.onnx_data"],
  profile: {
    model: "embeddinggemma-300m",
    pooling: "model",
    query_prefix: "task: search result | query: ",
    document_prefix: "title: none | text: ",
    max_tokens: 128,
  },
}

/** The files this script puts in models/embedding. */
export function embeddingFiles(): string[] {
  return [
    ...EMBEDDING_MODEL.files.map((f) => join(EMBEDDING_DIR, basename(f))),
    join(EMBEDDING_DIR, "hark-embedding.json"),
  ]
}

async function download(file: string): Promise<void> {
  const dest = join(EMBEDDING_DIR, basename(file))
  if (existsSync(dest)) {
    console.log(`  ⏭ ${basename(file)} already downloaded`)
    return
  }
  const url = `https://huggingface.co/${EMBEDDING_MODEL.repo}/resolve/${EMBEDDING_MODEL.revision}/${file}`
  console.log(`  ⬇ ${basename(file)}`)
  const res = await fetch(url)
  if (!res.ok || !res.body) {
    throw new Error(`${url} returned ${res.status}`)
  }
  // Write to .part first so an interrupted download is not mistaken for a
  // finished one on the next run.
  const part = `${dest}.part`
  // Bun.write(part, res) exits early on the large redirected files, so pipe.
  await pipeline(Readable.fromWeb(res.body), createWriteStream(part))
  await rename(part, dest)
}

async function main() {
  console.log(`\n🧠 Downloading ${EMBEDDING_MODEL.repo} into ${EMBEDDING_DIR}\n`)
  await mkdir(EMBEDDING_DIR, { recursive: true })
  for (const file of EMBEDDING_MODEL.files) {
    await download(file)
  }
  await writeFile(
    join(EMBEDDING_DIR, "hark-embedding.json"),
    `${JSON.stringify(EMBEDDING_MODEL.profile, null, 2)}\n`,
  )
  console.log("\n✅ Embedding model ready. Next: bun run precompute:embeddings\n")
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("❌ Failed:", err)
    process.exit(1)
  })
}
