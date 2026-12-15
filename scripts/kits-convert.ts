/**
 * Reads the designer's dump and writes the kit data under src/lib/kits.
 *
 *   node scripts/kits-convert.ts [dump-dir]
 *
 * The dump directory holds <kit>.json and <kit>-kit.json for each kit. It
 * defaults to /tmp/ai-decks-figma/themes/r3/kits/spec. Run prettier on the
 * result, as `npx prettier --write src/lib/kits/*.ts`.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { convertKit, kitSource, samplesSource } from "./kits-convert-lib.ts"
import type { FrameDump, KitDump } from "./kits-convert-lib.ts"

const dir = process.argv[2] ?? "/tmp/ai-decks-figma/themes/r3/kits/spec"
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "lib", "kits")

const samples: Record<string, unknown[]> = {}
for (const id of ["linocut", "collage", "luminist", "engraving"]) {
  const frames = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")) as FrameDump
  const info = JSON.parse(readFileSync(join(dir, `${id}-kit.json`), "utf8")) as KitDump
  const { kit, samples: sample } = convertKit(frames, info)
  samples[id] = sample
  writeFileSync(join(out, `${id}.ts`), kitSource(kit))
  console.log(`${id}: ${kit.frames.length} frames from ${frames.frames.length}`)
}
writeFileSync(join(out, "samples.ts"), samplesSource(samples as never))
