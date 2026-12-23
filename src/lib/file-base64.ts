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

/** Base64-encode a dropped File's bytes, in chunks so a large file doesn't overflow the call stack. Shared by every drop that sends a file to Rust. */
export async function fileToBase64(file: File): Promise<string> {
  const bytes = await fileBytes(file)
  let binary = ""
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}
