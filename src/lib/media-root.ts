import { invoke } from "@tauri-apps/api/core"
import { setMediaRoot } from "@/lib/media-ref"

/** Tell the media helpers where `deck-media/` lives. A failure leaves refs unresolved but never blocks the window. */
export async function initMediaRoot(): Promise<void> {
  try {
    setMediaRoot(await invoke<string>("media_root"))
  } catch (e) {
    console.error("[startup] media folder lookup failed", e)
  }
}
