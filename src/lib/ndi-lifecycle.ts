import { invoke } from "@tauri-apps/api/core"
import { emit } from "@tauri-apps/api/event"
import { useNdiStore, type NdiOutputId } from "@/stores/ndi-store"

/** Stable NDI source ids per surface (the Rust session keys). */
export const NDI_OUTPUT_IDS: Record<NdiOutputId, string> = {
  audience: "hark-audience",
  stage: "hark-stage",
}

/**
 * Fired (cross-window) whenever an NDI session starts/stops, so the capturing
 * windows re-check `get_ndi_status` and start/stop their capture loop. The Rust
 * `NdiRuntime` is the source of truth, so the event carries no payload.
 */
export const NDI_CONFIG_EVENT = "ndi-config-changed"

export interface NdiStatus {
  active: boolean
  width: number
  height: number
  fps: number
}

export async function getNdiStatus(outputId: string): Promise<NdiStatus | null> {
  try {
    return await invoke<NdiStatus | null>("get_ndi_status", { outputId })
  } catch {
    return null
  }
}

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
