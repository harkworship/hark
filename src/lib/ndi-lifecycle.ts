import { invoke } from "@tauri-apps/api/core"
import { emit } from "@tauri-apps/api/event"
import {
  firstSeeThroughStart,
  NDI_FEED_OFF,
  useNdiFeeds,
  useNdiStore,
  type NdiFeed,
  type NdiOutputId,
} from "@/stores/ndi-store"
import { notify } from "@/engine/notify"
import { useUiStore } from "@/stores/ui-store"
import { NDI_CONFIG_EVENT, NDI_OUTPUT_IDS, ndiErrorText } from "./ndi-status"

/** Each output's starts and stops run one after another. */
const queues: Partial<Record<NdiOutputId, Promise<void>>> = {}

/** The latest request per output. Only its result reaches `useNdiFeeds`. */
const latest: Partial<Record<NdiOutputId, number>> = {}

/**
 * Whether the backend last confirmed each output on or off, from any request
 * or read. An On that succeeds after a later Off was queued still turned the
 * feed on. Missing means nothing is confirmed: after a reload the feed from
 * before may still run.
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
  useNdiFeeds.setState((s) => ({ [id]: { ...s[id], error: null, failed: undefined, busy: true } }))
  const run = async () => {
    const outputId = NDI_OUTPUT_IDS[id]
    const report = ({ on, unknown, error, failed }: Omit<NdiFeed, "busy">) =>
      useNdiFeeds.setState((s) => ({
        [id]:
          latest[id] === req ? { ...s[id], on, unknown, error, failed } : { ...s[id], on, unknown },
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
        report({ on: true, unknown: false, error: null, failed: undefined })
        if (id === "audience" && cfg.alphaMode !== "noneOpaque" && firstSeeThroughStart()) {
          notify.info("The NDI feed is see-through", {
            id: "ndi-see-through",
            detail:
              "It sends the words over a clear background. For the whole slide with its background, pick Solid under Background in Set up screens.",
            action: { label: "Open Screens", run: () => useUiStore.getState().openScreens("ndi") },
          })
        }
      } else {
        await invoke("stop_ndi", { outputId })
        confirmed[id] = false
        report(NDI_FEED_OFF)
      }
    } catch (e) {
      console.error(`[ndi] apply ${id} failed`, e)
      // Either failure can leave a feed running, so ask the backend. When it
      // cannot say, a failed start keeps the feed off only if it was
      // confirmed off, and a failed stop keeps the last confirmed state.
      // Otherwise whether the feed runs is unknown, not off.
      const on =
        (await running(outputId)) ??
        (cfg.enabled ? (confirmed[id] === false ? false : undefined) : confirmed[id])
      if (on === undefined) delete confirmed[id]
      else confirmed[id] = on
      report({
        on: on ?? false,
        unknown: on === undefined,
        error: String(e),
        failed: cfg.enabled ? "start" : "stop",
      })
      // Only the latest request's failure reaches the operator, once.
      if (cfg.enabled && latest[id] === req) {
        notify.warn(
          id === "stage" ? "Stage NDI feed couldn't start" : "NDI stream couldn't start",
          {
            id: id === "stage" ? "ndi-failed-stage" : "ndi-failed",
            detail: ndiErrorText(String(e)),
            action: {
              label: "Open Screens",
              // The menu has no row for the stage feed, and it would open
              // behind a setup window that is already up, so both go to setup.
              run: () => {
                const ui = useUiStore.getState()
                if (id === "stage" || ui.screens !== null) ui.openScreens("ndi")
                else ui.openScreensMenu()
              },
              focus: ['[data-tour="screens"]'],
            },
          },
        )
      }
      // A start that failed with nothing running leaves the feed off, so the
      // switch goes off too, unless a later request has taken it over.
      if (cfg.enabled && on === false && latest[id] === req) {
        useNdiStore.getState().setOutput(id, { enabled: false })
      }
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
 * Ask the backend whether an output's feed runs. Its settings stay locked
 * until the answer comes. When nothing was asked of the feed yet, one that
 * runs shows as on with its switch on, so turning the switch off stops it,
 * and one the backend cannot answer for shows as unknown. Otherwise a start
 * or stop asked for meanwhile decides.
 */
async function read(id: NdiOutputId): Promise<void> {
  pending[id] = (pending[id] ?? 0) + 1
  useNdiFeeds.setState((s) => ({ [id]: { ...s[id], busy: true } }))
  const asked = latest[id]
  const on = await running(NDI_OUTPUT_IDS[id])
  if (latest[id] === asked) {
    if (on !== null) confirmed[id] = on
    if (on && asked === undefined) useNdiStore.getState().setOutput(id, { enabled: true })
    useNdiFeeds.setState((s) => ({
      [id]:
        on === null
          ? { ...s[id], unknown: confirmed[id] === undefined }
          : { ...s[id], on, unknown: false },
    }))
  } else if (on !== null && confirmed[id] === undefined && latest[id] !== undefined) {
    // A start or stop asked for meanwhile decides. Until one is confirmed,
    // this is the last state seen, which a failed stop falls back to.
    confirmed[id] = on
  }
  settle(id)
}

/**
 * Ask the backend which feeds are running when Hark opens. A webview reload
 * keeps the backend's NDI senders, so a feed can still be on. See `read`.
 */
export function readNdiFeeds(): Promise<void> {
  const ids = Object.keys(NDI_OUTPUT_IDS) as NdiOutputId[]
  const unread = ids.filter((id) => latest[id] === undefined)
  return Promise.all(unread.map((id) => read(id))).then(() => {})
}

/**
 * Ask the backend again whether a feed whose state is unknown runs. It waits
 * for the output's starts and stops, so its answer is not older than theirs.
 */
export function readNdiFeed(id: NdiOutputId): Promise<void> {
  const next = (queues[id] ?? Promise.resolve()).then(() => read(id))
  queues[id] = next
  return next
}
