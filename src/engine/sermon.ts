import { invoke } from "@tauri-apps/api/core"
import { summaryToPresentation } from "@/lib/summary-presentation"
import { defaultMaster, usePresentationStore } from "@/stores/presentation-store"
import { slidesForItem } from "@/lib/schedule-slides"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { previewHasSlide, scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { shouldRefresh, useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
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
  const generation = store.generation
  const current = () => generation === useSermonSummaryStore.getState().generation
  try {
    const result = await invoke<SummaryResult>("summarize_transcript", {
      transcript,
      priorSummary: store.summaryText || undefined,
      model: summaryModel,
      apiKey: openrouterApiKey,
    })
    if (!current()) return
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
    const { isTranscribing, isStarting } = useTranscriptStore.getState()
    if (!enabled) {
      setEnabled(true)
      // A start already on its way belongs to whoever began it.
      if (!isTranscribing && !isStarting) {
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

  /** Put the summary into the schedule as a deck, refreshing it if it is already there. */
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
      master,
      Date.now(),
      new Date().toLocaleDateString(),
    )
    usePresentationStore.getState().upsert(deck)

    const schedule = useScheduleStore.getState()
    // The cue gets the new slides below. When Preview shows the cued slide of
    // this deck, cue it again from them too, or Take airs text Preview never
    // showed.
    const cued = schedule.cuedItem
    const previewShowsCue =
      cued?.kind === "presentation" &&
      cued.presentationId === deck.id &&
      previewHasSlide(useBroadcastStore.getState(), slidesForItem(cued)[schedule.cuedIndex])
    if (!schedule.updatePresentationItem(deck.id, deck.slides, deck.title)) {
      schedule.addPresentation(deck)
    }
    if (previewShowsCue) scheduleActions.recue()

    // Updating the schedule item never re-publishes the program, so re-air the
    // current slide when this deck is live.
    const after = useScheduleStore.getState()
    if (after.liveItem?.kind === "presentation" && after.liveItem.presentationId === deck.id) {
      scheduleActions.selectSlide(Math.min(after.liveSlideIndex, deck.slides.length - 1))
    }

    const item = after.items.find((i) => i.kind === "presentation" && i.presentationId === deck.id)
    if (item) useScheduleStore.getState().flashItem(item.id)
  },
}

/**
 * The rolling summary loop. The timer only exists while the toggle is on and
 * speech is being transcribed. A new transcription clears the old summary.
 */
export function startSermonLoop(): () => void {
  let timer: ReturnType<typeof setInterval> | undefined

  const sync = () => {
    const want =
      useSermonSummaryStore.getState().enabled && useTranscriptStore.getState().isTranscribing
    if (want && !timer) timer = setInterval(() => void summarize(false), POLL_INTERVAL_MS)
    if (!want && timer) {
      clearInterval(timer)
      timer = undefined
    }
  }

  const offTranscript = useTranscriptStore.subscribe((s, prev) => {
    if (s.isTranscribing === prev.isTranscribing) return
    // The toggle and the stable deck id survive a reset.
    if (s.isTranscribing) useSermonSummaryStore.getState().reset()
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
