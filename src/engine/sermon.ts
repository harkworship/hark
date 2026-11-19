import { invoke } from "@tauri-apps/api/core"
import { save } from "@tauri-apps/plugin-dialog"
import { writeTextFile } from "@tauri-apps/plugin-fs"
import { formatForPath, SUMMARY_FILTERS, summaryFile, summaryFileName } from "@/lib/sermon-export"
import { summaryToPresentation } from "@/lib/summary-presentation"
import { defaultMaster, usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { shouldRefresh, useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import { island } from "./island"
import { notify } from "./notify"
import { transcription } from "./transcription"

interface SummaryResult {
  text: string
  paragraphs: string[]
}

/** How often the rolling loop checks whether a refresh is due. */
const POLL_INTERVAL_MS = 4000

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

let inFlight = false
/** The transcription session the Sermon toggle started, so turning it off stops only that one. */
let owned: number | null = null

async function summarize(force: boolean): Promise<void> {
  if (inFlight) return

  const store = useSermonSummaryStore.getState()
  const transcript = useTranscriptStore
    .getState()
    .segments.map((s) => s.text)
    .join("\n")
  const words = wordCount(transcript)

  if (!force && !shouldRefresh(store, Date.now(), words)) return

  const { openrouterApiKey, summaryModel } = useSettingsStore.getState()
  if (!openrouterApiKey) {
    useUiStore.getState().setKeyPrompt("openrouter")
    return
  }

  inFlight = true
  store.setStatus("updating")
  // A reply that lands after a new transcription began belongs to the old
  // sermon. The reset that began it already set the status back to idle, and
  // inFlight keeps any newer request from starting before this one ends. A
  // stop alone keeps the reply.
  // An edit made while the request was out also wins over its reply. The
  // next pass sends the edited summary as the one to keep.
  const generation = store.generation
  const revision = store.revision
  const current = () => generation === useSermonSummaryStore.getState().generation
  const unedited = () => revision === useSermonSummaryStore.getState().revision
  try {
    const result = await invoke<SummaryResult>("summarize_transcript", {
      transcript,
      priorSummary: store.summaryText || undefined,
      model: summaryModel,
      apiKey: openrouterApiKey,
    })
    if (!current()) return
    if (!unedited()) {
      useSermonSummaryStore.getState().setStatus("idle")
      return
    }
    useSermonSummaryStore.getState().applyResult(result.text, result.paragraphs, words, Date.now())
  } catch (e) {
    if (!current()) return
    useSermonSummaryStore.getState().setError(String(e))
    notify.error("Sermon summary failed", { detail: String(e) })
  } finally {
    inFlight = false
  }
}

export const sermon = {
  refresh: () => summarize(true),

  /** One click listens, transcribes and summarizes. */
  toggle(): void {
    const { enabled, setEnabled } = useSermonSummaryStore.getState()
    const { isTranscribing, connectionStatus } = useTranscriptStore.getState()
    if (!enabled) {
      setEnabled(true)
      // A start already on its way belongs to whoever began it.
      if (!isTranscribing && connectionStatus !== "connecting") {
        void transcription.start()
        owned = transcription.session()
      }
      return
    }
    setEnabled(false)
    // Stop the session Sermon started, even while it is still connecting, or
    // the late start would leave the microphone on with Sermon off. Once that
    // session has ended, any transcription running now was started by hand.
    if (owned !== null && owned === transcription.session()) void transcription.stop()
    owned = null
  },

  /**
   * Put the summary into the schedule as a deck, refreshing it if it is
   * already there, and cue it into Preview.
   */
  present(): void {
    const s = useSermonSummaryStore.getState()
    if (s.paragraphs.length === 0) {
      notify.info("No summary yet")
      return
    }

    const { defaultPresentationThemeId, themes } = usePresentationStore.getState()
    const theme = defaultPresentationThemeId
      ? themes.find((t) => t.id === defaultPresentationThemeId)
      : null
    const master = theme ? structuredClone(theme.master) : defaultMaster()

    const deck = summaryToPresentation(
      s.presentationId,
      s.paragraphs,
      s.ids,
      master,
      Date.now(),
      new Date().toLocaleDateString(),
    )
    usePresentationStore.getState().upsert(deck)

    const schedule = useScheduleStore.getState()
    if (!schedule.updatePresentationItem(deck.id, deck.slides, deck.title)) {
      schedule.addPresentation(deck)
    }

    // Updating the schedule item never re-publishes the program, so re-air the
    // live point when this deck is live and that point is still in it. A
    // dropped live point stays on air until Next, which airs the point after it.
    const after = useScheduleStore.getState()
    if (after.liveItem?.kind === "presentation" && after.liveItem.presentationId === deck.id) {
      const at = deck.slides.findIndex((x) => x.id === after.liveSlideId)
      if (at >= 0) scheduleActions.selectSlide(at)
    }

    // Cue it so the points wait in Preview for the operator to take.
    const item = after.items.find((i) => i.kind === "presentation" && i.presentationId === deck.id)
    if (!item) return
    scheduleActions.selectItem(item.id)
    useScheduleStore.getState().flashItem(item.id)
  },

  exportSummary,
}

/** Final transcript words, the same count the rolling loop uses. */
function wordsHeard(): number {
  return useTranscriptStore.getState().segments.reduce((n, s) => n + wordCount(s.text), 0)
}

/**
 * Save the summary as Markdown or plain text, picked in the save dialog.
 * Returns false when there is nothing to save, the operator cancels, or the
 * write fails. A failure says so in the island.
 */
async function exportSummary(): Promise<boolean> {
  const { paragraphs } = useSermonSummaryStore.getState()
  if (paragraphs.length === 0) {
    notify.info("No summary to save yet")
    return false
  }
  const now = new Date()
  try {
    const path = await save({
      title: "Save sermon summary",
      defaultPath: `${summaryFileName(now)}.md`,
      filters: SUMMARY_FILTERS,
    })
    if (!path) return false
    const text = summaryFile({
      paragraphs,
      dateLabel: now.toLocaleDateString(undefined, { dateStyle: "full" }),
      wordsHeard: wordsHeard(),
      format: formatForPath(path),
    })
    await writeTextFile(path, text)
    notify.success("Summary saved", { detail: path })
    return true
  } catch (e) {
    notify.error("Summary was not saved", { detail: String(e) })
    return false
  }
}

/**
 * Listening stopped with a summary in hand, which is usually the end of the
 * service. The next start clears the summary, so offer to save it now.
 */
function offerSave() {
  // Not gated on the toggle: turning Sermon off is the usual way to end, and
  // it stops listening after the toggle is already off.
  if (useSermonSummaryStore.getState().paragraphs.length === 0) return
  // A problem with the mic or the stop says more than this does.
  if (island.get().notice?.tone === "error") return
  notify.info("Sermon summary is ready", {
    id: "sermon-summary-ready",
    detail: "Listening again starts a new summary. Save this one first to keep it.",
    action: { label: "Save", run: () => void exportSummary() },
    ms: 20_000,
  })
}

/**
 * The rolling summary loop. The timer only exists while the toggle is on and
 * speech is being transcribed for the service. A new transcription clears the
 * old summary. Test mic in Settings is not the service, so it does neither.
 */
export function startSermonLoop(): () => void {
  let timer: ReturnType<typeof setInterval> | undefined

  const sync = () => {
    const want =
      useSermonSummaryStore.getState().enabled &&
      useTranscriptStore.getState().isTranscribing &&
      !transcription.testOnly()
    if (want && !timer) timer = setInterval(() => void summarize(false), POLL_INTERVAL_MS)
    if (!want && timer) {
      clearInterval(timer)
      timer = undefined
    }
  }

  // Whether the session now listening is the service, not Test mic. By the
  // time a stop lands the session count has moved on, so it is noted at the start.
  let service = false
  const offTranscript = useTranscriptStore.subscribe((s, prev) => {
    if (s.isTranscribing === prev.isTranscribing) return
    if (s.isTranscribing) {
      service = !transcription.testOnly()
      // The toggle and the stable deck id survive a reset.
      if (service) useSermonSummaryStore.getState().reset()
    } else if (service) {
      service = false
      offerSave()
    }
    sync()
  })
  const offSermon = useSermonSummaryStore.subscribe((s, prev) => {
    if (s.enabled !== prev.enabled) sync()
  })
  sync()

  return () => {
    offTranscript()
    offSermon()
    if (timer) clearInterval(timer)
  }
}
