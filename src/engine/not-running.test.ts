import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { expect, it } from "vitest"
import { NOT_RUNNING } from "./not-running"

const commands = resolve(__dirname, "../../src-tauri/src/commands")

/** The body of a Rust command, from its signature to the closing brace at column 0. */
function body(file: string, signature: string): string {
  const source = readFileSync(resolve(commands, file), "utf8")
  const start = source.indexOf(signature)
  expect(start, `${signature} in ${file}`).toBeGreaterThanOrEqual(0)
  return source.slice(start, source.indexOf("\n}\n", start))
}

it.each([
  ["stt.rs", "pub fn stop_transcription(", NOT_RUNNING.transcription],
  ["remote.rs", "pub async fn stop_http(", NOT_RUNNING.http],
  ["remote.rs", "pub async fn stop_osc(", NOT_RUNNING.osc],
])("matches what %s says from %s when nothing runs", (file, signature, message) => {
  expect(body(file, signature)).toContain(`Err(${JSON.stringify(message)}.into())`)
})
