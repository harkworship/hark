// Check the actual installer database and the matching vector index before packaging.
import { Database } from "bun:sqlite"
import { strict as assert } from "node:assert"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const file = process.argv[2] ?? join(root, "data/hark-starter.db")
const db = new Database(file, { readonly: true })
const rows = (sql: string) => db.query(sql).values()
assert.deepEqual(rows("PRAGMA quick_check"), [["ok"]])
assert.deepEqual(rows("PRAGMA foreign_key_check"), [])
assert.deepEqual(rows("SELECT abbreviation FROM translations"), [["KJV"]])
assert.deepEqual(rows("SELECT slug FROM hymnals ORDER BY slug"), [["popular"], ["sda"]])
assert.deepEqual(rows("SELECT hymnal_slug, COUNT(*) FROM songs GROUP BY hymnal_slug ORDER BY 1"), [
  ["popular", 173],
  ["sda", 694],
])
assert.deepEqual(rows("SELECT rowid FROM songs_fts EXCEPT SELECT id FROM songs"), [])
assert.deepEqual(rows("SELECT id FROM songs EXCEPT SELECT rowid FROM songs_fts"), [])
assert.deepEqual(rows("SELECT id FROM songs EXCEPT SELECT song_id FROM song_sections"), [])
assert.ok(rows("SELECT 1 FROM songs_fts WHERE songs_fts MATCH 'grace' LIMIT 1").length)
assert.ok(rows("SELECT 1 FROM cross_references LIMIT 1").length)
const verses = rows("SELECT id FROM verses ORDER BY id")
db.close()
assert.equal(verses.length, 31102)

const vectors = join(root, "embeddings/verses.bin")
const manifest = JSON.parse(readFileSync(vectors + ".json", "utf8"))
const model = JSON.parse(readFileSync(join(root, "models/embedding/hark-embedding.json"), "utf8"))
for (const key of ["model", "pooling", "document_prefix", "dimensions"]) {
  assert.equal(manifest.profile[key] ?? null, model[key] ?? null, "Model mismatch in " + key)
}
assert.equal(manifest.count, verses.length)
const { dimension, format = "f32" } = manifest
assert.ok(Number.isSafeInteger(dimension) && dimension > 0)
assert.ok(format === "f32" || format === "i8")
assert.equal(
  statSync(vectors).size,
  verses.length * (format === "i8" ? dimension + 4 : dimension * 4),
)
const ids = readFileSync(join(root, "embeddings/verses-ids.bin"))
assert.equal(ids.length, verses.length * 8)
for (const [i, [id]] of verses.entries()) {
  assert.equal(Number(ids.readBigInt64LE(i * 8)), id, "Wrong verse ID at vector " + i)
}
console.log("Verified KJV, both hymnals and", verses.length, format, "verse vectors")
