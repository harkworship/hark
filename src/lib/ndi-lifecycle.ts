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
 * Whether the backend last confirmed each output on or off, from any request.
 * An On that succeeds after a later Off was queued still turned the feed on.
 */
const confirmed: Partial<Record<NdiOutputId, boolean>> = {}

/** Requests per output that have not finished yet. */
const pending: Partial<Record<NdiOutputId, number>> = {}

/** Whether an output's feed is running, as the backend says. Null if it cannot say. */
async function running(outputId: string): Promise<boolean | null> {
  try {
    return (
      (await invoke<{ active: boolean } | null>("get_ndi_status", { outputId }))?.active ?? false
    )
  } catch {
    return null
  }
}

/**
 * Start or stop an output's NDI session to match its `enabled` flag, then ping
 * the capturing windows so they (re)bind their capture loop. Requests for one
 * output run in order, so each answer says whether the feed runs now, and
 * `useNdiFeeds` takes that from every request. An On that succeeds after a
 * later Off keeps the settings locked until the Off's stop replies, and
 * `busy` keeps them locked while any request is out. The error belongs to the
 * latest request: a new request clears it, and a slow failure from an earlier
 * one says nothing once a later one is on its way.
 */
export function applyNdiOutput(id: NdiOutputId): Promise<void> {
  const cfg = useNdiStore.getState()[id]
  const req = (latest[id] ?? 0) + 1
  latest[id] = req
  pending[id] = (pending[id] ?? 0) + 1
  useNdiFeeds.setState((s) => ({ [id]: { ...s[id], error: null, busy: true } }))
  const run = async () => {
    const outputId = NDI_OUTPUT_IDS[id]
    const report = ({ on, error }: Pick<NdiFeed, "on" | "error">) =>
      useNdiFeeds.setState((s) => ({
        [id]: latest[id] === req ? { ...s[id], on, error } : { ...s[id], on },
      }))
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
        confirmed[id] = true
        report({ on: true, error: null })
      } else {
        await invoke("stop_ndi", { outputId })
        confirmed[id] = false
        report(NDI_FEED_OFF)
      }
    } catch (e) {
      console.error(`[ndi] apply ${id} failed`, e)
      // Either failure can leave a feed running, so ask the backend. When it
      // cannot say, a failed start counts as off, since a start drops the
      // session it replaced, and a failed stop keeps the last confirmed state.
      const on = (await running(outputId)) ?? (!cfg.enabled && (confirmed[id] ?? false))
      confirmed[id] = on
      report({ on, error: String(e) })
    }
    await emit(NDI_CONFIG_EVENT).catch(() => {})
  }
  const next = (queues[id] ?? Promise.resolve()).then(run).finally(() => settle(id))
  queues[id] = next
  return next
}

/** One of an output's requests or reads finished. The last one unlocks it. */
function settle(id: NdiOutputId): void {
  const left = (pending[id] ?? 1) - 1
  pending[id] = left
  if (left === 0) useNdiFeeds.setState((s) => ({ [id]: { ...s[id], busy: false } }))
}

/**
 * Ask the backend which feeds are running when Hark opens. A webview reload
 * keeps the backend's NDI senders, so a feed can still be on. Its settings
 * stay locked until the answer comes, and a feed that runs shows as on with
 * its switch on, so turning the switch off stops it. A start or stop asked
 * for meanwhile decides instead.
 */
export function readNdiFeeds(): Promise<void> {
  const ids = Object.keys(NDI_OUTPUT_IDS) as NdiOutputId[]
  return Promise.all(
    ids.map(async (id) => {
      if (latest[id] !== undefined) return
      pending[id] = (pending[id] ?? 0) + 1
      useNdiFeeds.setState((s) => ({ [id]: { ...s[id], busy: true } }))
      const on = await running(NDI_OUTPUT_IDS[id])
      if (on && latest[id] === undefined) {
        confirmed[id] = true
        useNdiStore.getState().setOutput(id, { enabled: true })
        useNdiFeeds.setState((s) => ({ [id]: { ...s[id], on: true } }))
      }
      settle(id)
    }),
  ).then(() => {})
}
