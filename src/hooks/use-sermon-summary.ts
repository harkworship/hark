import { useCallback, useEffect, useMemo, useRef } from "react"
import { invoke } from "@tauri-apps/api/core"
import { toast } from "sonner"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import {
  useSermonSummaryStore,
  shouldRefresh,
} from "@/stores/sermon-summary-store"
import { usePresentationStore, defaultMaster } from "@/stores/presentation-store"
import { useScheduleStore, scheduleActions } from "@/stores/schedule-store"
import { summaryToPresentation } from "@/lib/summary-presentation"

/** Result of the `summarize_transcript` Tauri command. */
interface SummaryResult {
  text: string
  paragraphs: string[]
}

/** How often the rolling loop checks whether a refresh is due (ms). */
const POLL_INTERVAL_MS = 4000

interface UseSermonSummaryOptions {
  /**
   * Called when a summarize attempt is made but no OpenRouter API key is set.
   * Panels typically react by opening a key-prompt dialog rather than erroring.
   */
  onMissingApiKey?: () => void
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

export function useSermonSummary({ onMissingApiKey }: UseSermonSummaryOptions = {}) {
  const enabled = useSermonSummaryStore((s) => s.enabled)
  const status = useSermonSummaryStore((s) => s.status)
  const summaryText = useSermonSummaryStore((s) => s.summaryText)
  const paragraphs = useSermonSummaryStore((s) => s.paragraphs)
  const lastUpdatedAt = useSermonSummaryStore((s) => s.lastUpdatedAt)

  const segments = useTranscriptStore((s) => s.segments)
  const wordsHeard = useMemo(
    () => segments.reduce((n, seg) => n + seg.text.split(/\s+/).filter(Boolean).length, 0),
    [segments],
  )

  const inFlight = useRef(false)

  const runSummarize = useCallback(
    async (force: boolean) => {
      if (inFlight.current) return

      const summaryStore = useSermonSummaryStore.getState()
      const transcript = useTranscriptStore
        .getState()
        .segments.map((s) => s.text)
        .join("\n")
      const finalWordCount = wordCount(transcript)

      if (!force && !shouldRefresh(summaryStore, Date.now(), finalWordCount)) return

      const { openrouterApiKey, summaryModel } = useSettingsStore.getState()
      if (!openrouterApiKey) {
        onMissingApiKey?.()
        return
      }

      inFlight.current = true
      summaryStore.setStatus("updating")
      try {
        const result = await invoke<SummaryResult>("summarize_transcript", {
          transcript,
          priorSummary: summaryStore.summaryText || undefined,
          model: summaryModel,
          apiKey: openrouterApiKey,
        })
        useSermonSummaryStore
          .getState()
          .applyResult(result.text, result.paragraphs, finalWordCount, Date.now())
      } catch (e) {
        useSermonSummaryStore.getState().setError(String(e))
        toast.error("Sermon summary failed", { description: String(e) })
      } finally {
        inFlight.current = false
      }
    },
    [onMissingApiKey],
  )

  const refreshNow = useCallback(() => runSummarize(true), [runSummarize])

  // Rolling auto-refresh: while transcribing with the toggle on, poll the
  // cadence gate and summarize when enough new material has accrued.
  useEffect(() => {
    const id = setInterval(() => {
      const { enabled: on } = useSermonSummaryStore.getState()
      const { isTranscribing } = useTranscriptStore.getState()
      if (on && isTranscribing) void runSummarize(false)
    }, POLL_INTERVAL_MS)
    return () => clearInterval(id)
  }, [runSummarize])

  // Reset summary content when a new sermon starts (transcribe false → true).
  // The toggle and the stable deck id survive (store.reset contract).
  const wasTranscribing = useRef(useTranscriptStore.getState().isTranscribing)
  const isTranscribing = useTranscriptStore((s) => s.isTranscribing)
  useEffect(() => {
    if (isTranscribing && !wasTranscribing.current) {
      useSermonSummaryStore.getState().reset()
    }
    wasTranscribing.current = isTranscribing
  }, [isTranscribing])

  const present = useCallback(() => {
    const s = useSermonSummaryStore.getState()
    if (s.paragraphs.length === 0) {
      toast.info("No summary yet")
      return
    }

    // Resolve the default presentation theme's master exactly as openNew does.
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
    const updated = schedule.updatePresentationItem(deck.id, deck.slides, deck.title)
    if (!updated) schedule.addPresentation(deck)

    // If this deck is LIVE right now, re-air the current slide so the
    // projector shows the refreshed summary immediately — updating the
    // schedule item alone never re-publishes the program.
    const after = useScheduleStore.getState()
    if (
      after.liveItem?.kind === "presentation" &&
      after.liveItem.presentationId === deck.id
    ) {
      scheduleActions.selectSlide(
        Math.min(after.liveSlideIndex, deck.slides.length - 1),
      )
    }

    const item = after.items.find(
      (i) => i.kind === "presentation" && i.presentationId === deck.id,
    )
    if (item) useScheduleStore.getState().flashItem(item.id)
  }, [])

  return {
    enabled,
    status,
    summaryText,
    paragraphs,
    lastUpdatedAt,
    wordsHeard,
    refreshNow,
    present,
  }
}
