import { invoke } from "@tauri-apps/api/core"
import { emit } from "@tauri-apps/api/event"
import { useNdiStore, type NdiOutputId } from "@/stores/ndi-store"
import { NDI_CONFIG_EVENT, NDI_OUTPUT_IDS } from "./ndi-status"

/**
 * Start or stop an output's NDI session to match its `enabled` flag, then ping
 * the capturing windows so they (re)bind their capture loop.
 */
export async function applyNdiOutput(id: NdiOutputId): Promise<void> {
  const cfg = useNdiStore.getState()[id]
  const outputId = NDI_OUTPUT_IDS[id]
  try {
    if (cfg.enabled) {
      await invoke("start_ndi", {
        outputId,
        request: {
          sourceName: cfg.sourceName,
          resolution: cfg.resolution,
          frameRate: cfg.frameRate,
          alphaMode: cfg.alphaMode,
        },
      })
    } else {
      await invoke("stop_ndi", { outputId })
    }
  } catch (e) {
    console.error(`[ndi] apply ${id} failed`, e)
  }
  await emit(NDI_CONFIG_EVENT).catch(() => {})
}
