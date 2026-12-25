import { invoke } from "@tauri-apps/api/core"

/**
 * The bytes of a dropped file. It can be gone by the time it is read, on a USB
 * stick that was pulled out, and the browser's own words for that say nothing.
 */
export async function fileBytes(file: File): Promise<Uint8Array> {
  try {
    return new Uint8Array(await file.arrayBuffer())
  } catch (err) {
    console.error(`[files] couldn't read ${file.name}`, err)
    throw new Error("Hark couldn't read this file. Check it's still there and try again.")
  }
}

/**
 * Send a dropped file to the Rust command that takes it (`upload.rs`): the bytes as they
 * are, and the name in a header, which only holds ASCII.
 */
export function sendFile<T>(command: string, name: string, bytes: Uint8Array): Promise<T> {
  return invoke<T>(command, bytes, { headers: { name: encodeURIComponent(name) } })
}
