import { invoke } from "@tauri-apps/api/core"
import { emit } from "@tauri-apps/api/event"
import {
  NDI_FEED_OFF,
  useNdiFeeds,
  useNdiStore,
  type NdiFeed,
  type NdiOutputId,
} from "@/stores/ndi-store"
import { NDI_CONFIG_EVENT, NDI_OUTPUT_IDS } from "./ndi-status"

/**
 * Start or stop an output's NDI session to match its `enabled` flag, then ping
 * the capturing windows so they (re)bind their capture loop. What the backend
 * answers goes to `useNdiFeeds`, unless the switch has moved again since.
 */
export async function applyNdiOutput(id: NdiOutputId): Promise<void> {
  const cfg = useNdiStore.getState()[id]
  const outputId = NDI_OUTPUT_IDS[id]
  const report = (feed: NdiFeed) => {
    if (useNdiStore.getState()[id].enabled === cfg.enabled) useNdiFeeds.setState({ [id]: feed })
  }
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
      report({ on: true, error: null })
    } else {
      await invoke("stop_ndi", { outputId })
      report(NDI_FEED_OFF)
    }
  } catch (e) {
    console.error(`[ndi] apply ${id} failed`, e)
    // A failed start leaves the feed off. A failed stop may leave it on.
    report({ on: !cfg.enabled && useNdiFeeds.getState()[id].on, error: String(e) })
  }
  await emit(NDI_CONFIG_EVENT).catch(() => {})
}
