import { invoke } from "@tauri-apps/api/core"
import { summaryToPresentation } from "@/lib/summary-presentation"
import { defaultMaster, usePresentationStore } from "@/stores/presentation-store"
import { slidesForItem } from "@/lib/schedule-slides"
import { useBroadcastStore } from "@/stores/broadcast-store"
import {
  holdForBlack,
  previewHasSlide,
  programShows,
  programSourceKey,
  scheduleActions,
  useScheduleStore,
} from "@/stores/schedule-store"
import { shouldRefresh, useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import { serviceRestart } from "./mic"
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
/**
 * The transcription the Sermon toggle started, so turning it off stops only
 * that one, even after a mic change moved it to a new session.
 */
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
    const listening = transcription.listening()
    const restart = serviceRestart()
    if (!enabled) {
      // A failed stop may have left the mic on, so nothing starts until a stop goes through.
      if (transcription.unconfirmed()) {
        transcription.stopFailed()
        return
      }
      setEnabled(true)
      // A start already on its way belongs to whoever began it, and so does
      // the service a mic change is starting again. A mic change restarting
      // Test mic may start nothing, so it does not count.
      if (listening) return
      const started = restart ?? transcription.start()
      if (!restart) owned = transcription.origin()
      // Sermon goes back off rather than stay on with nothing listening, so
      // the next click tries again: when the backend refuses the start, or
      // when a stop still out fails and the start never goes out.
      void started.then((result) => {
        if (result === "sent" || (result === "held" && !transcription.unconfirmed())) return
        owned = null
        useSermonSummaryStore.getState().setEnabled(false)
      })
      return
    }
    setEnabled(false)
    // Stop the session Sermon started, even while it is still connecting or a
    // mic change is starting it again, or the late start would leave the
    // microphone on with Sermon off. A mic change keeps the origin. Once that
    // session has ended, any transcription running now was started by hand.
    const live = listening || restart !== null
    if (live && owned !== null && owned === transcription.origin()) void transcription.stop()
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
    const before = useBroadcastStore.getState()
    const live = schedule.liveItem
    const liveIndex = schedule.liveSlideIndex
    const liveDeck = live?.kind === "presentation" && live.presentationId === deck.id
    // Read both before the update: the source key names the item's content.
    const onAir = liveDeck && programShows(before, live, liveIndex)
    const heldByBlack =
      liveDeck &&
      before.preBlackSource !== null &&
      before.preBlackSource === programSourceKey(live, liveIndex)
    const previewShowsCue =
      cued?.kind === "presentation" &&
      cued.presentationId === deck.id &&
      previewHasSlide(useBroadcastStore.getState(), slidesForItem(cued)[schedule.cuedIndex])
    if (!schedule.updatePresentationItem(deck.id, deck.slides, deck.title)) {
      schedule.addPresentation(deck)
    }
    if (previewShowsCue) scheduleActions.recue()

    // Updating the schedule item never re-publishes the program. Re-air the
    // current slide only when Program shows it. Under Black, refresh the held
    // slide instead, so B brings back the new text and Program stays black.
    const after = useScheduleStore.getState()
    const index = Math.min(liveIndex, deck.slides.length - 1)
    if (onAir) {
      scheduleActions.selectSlide(index)
    } else if (liveDeck && after.liveItem) {
      // A shorter summary can drop the live slide, so clamp the cursor.
      if (index !== liveIndex) after.setLive(after.liveItem, index)
      if (heldByBlack) {
        holdForBlack(after.liveItem, index, index === liveIndex ? before.preBlackBuildStep : 0)
      }
    }

    const item = after.items.find((i) => i.kind === "presentation" && i.presentationId === deck.id)
    if (item) useScheduleStore.getState().flashItem(item.id)
  },
}

/**
 * The rolling summary loop. The timer only exists while the toggle is on and
 * speech is being transcribed for the service. A new transcription clears the
 * old summary, but listening again after a mic change does not. Test mic in
 * Settings is not the service, so it does neither.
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

  const offTranscript = useTranscriptStore.subscribe((s, prev) => {
    // A start the backend turned down before it began, or a stop that
    // failed, leaves nothing listening for the service, for example when a
    // mic change starts it again. Sermon goes back off, as it does when its own start ends that
    // way, so it does not stay pressed and the next click tries again.
    // A provider that ends mid-service is not a refusal: Sermon stays on, as
    // it does after a stop by hand, and carries on when listening starts.
    const refused =
      s.connectionStatus === "error" &&
      prev.connectionStatus === "connecting" &&
      !transcription.testOnly()
    // A failed stop holds Sermon off until a stop goes through.
    const stopFailed = s.stopError !== null
    if ((refused || stopFailed) && !s.isTranscribing && useSermonSummaryStore.getState().enabled) {
      owned = null
      useSermonSummaryStore.getState().setEnabled(false)
    }
    if (s.isTranscribing === prev.isTranscribing) return
    // The toggle and the stable deck id survive a reset. A mic change carries
    // on the same sermon, so it keeps the summary.
    if (s.isTranscribing && !transcription.testOnly() && !transcription.resumed())
      useSermonSummaryStore.getState().reset()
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
