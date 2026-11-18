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

/** Each output's starts and stops run one after another. */
const queues: Partial<Record<NdiOutputId, Promise<void>>> = {}

/** The latest request per output. Only its result reaches `useNdiFeeds`. */
const latest: Partial<Record<NdiOutputId, number>> = {}

/**
 * Start or stop an output's NDI session to match its `enabled` flag, then ping
 * the capturing windows so they (re)bind their capture loop. Requests for one
 * output run in order. What the backend answers goes to `useNdiFeeds` only
 * for the latest request, so a slow failure from an earlier On cannot say the
 * feed is off after a later On started it.
 */
export function applyNdiOutput(id: NdiOutputId): Promise<void> {
  const cfg = useNdiStore.getState()[id]
  const req = (latest[id] ?? 0) + 1
  latest[id] = req
  const run = async () => {
    const outputId = NDI_OUTPUT_IDS[id]
    const report = (feed: NdiFeed) => {
      if (latest[id] === req) useNdiFeeds.setState({ [id]: feed })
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
  const next = (queues[id] ?? Promise.resolve()).then(run)
  queues[id] = next
  return next
}
