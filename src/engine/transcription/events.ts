import { openSettings } from "@/lib/settings-dialog"
import { useAudioStore } from "@/stores/audio-store"
import { useBibleStore, type ActiveTranslation } from "@/stores/bible-store"
import { closeMicTest, useMicTest } from "@/stores/mic-test-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { AudioLevel } from "@/types"
import { island } from "../island"
import { notify } from "../notify"
import { all, on } from "../tauri"
import {
  answerIfReady,
  answerWaiting,
  failure,
  forgetFailure,
  isReady,
  MIC_FAILED,
  owned,
  PROVIDER_CLOSED,
  STT_ERROR,
} from "./failures"
import {
  endMicProblem,
  followTranslation,
  isListening,
  isPractice,
  isTest,
  onSession,
  providerReady,
  quietMeter,
  run,
  START_FAILED,
  type Tagged,
} from "./run"
import { ended, keeps, markEnded, practices, practiceSegments, tests, words } from "./words"

interface TranscriptPayload {
  text: string
  is_final: boolean
  confidence: number
}

/** Why a session ended on its own, and the Bible in force when it did. */
type Ended = ActiveTranslation & { error: string | null }

/** Bibles asked for by their language, not by the short name Hark keeps them under. */
const SAID: Record<string, string> = {
  FreJND: "French Bible",
  SpaRV: "Spanish Bible",
  PorBLivre: "Portuguese Bible",
  GerElb1905: "German Bible",
  ChiUn: "Chinese Bible",
}

/** The time of day as the operator reads it, like 10:44. */
function clock(): string {
  return new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}

/**
 * Whisper reports a failed chunk and carries on without sending stt_connected
 * again, so its next words prove it is working. Deepgram's words do not: REST
 * carries them while the socket is down, so the start is only a working one once
 * stt_connected or stt_late says so.
 */
function heardWords(): void {
  if (run.provider !== "whisper") return
  providerReady()
  const t = useTranscriptStore.getState()
  if (
    t.isTranscribing &&
    (t.connectionStatus === "error" || t.connectionStatus === "disconnected")
  ) {
    t.setConnectionStatus("connected")
    forgetFailure()
  }
}

/** Speech, audio and voice-command events from the backend. */
export function startTranscriptionEvents(): () => void {
  const transcript = () => useTranscriptStore.getState()
  return all([
    onSession("stt_connected", () => {
      providerReady()
      transcript().setConnectionStatus("connected")
      forgetFailure()
      answerIfReady()
    }),
    // The live socket never opened but REST carries the words, a few seconds late.
    // That is a working start, so it counts as ready, and the operator is told why
    // the words are slow.
    onSession<string>("stt_late", (message) => {
      providerReady()
      transcript().setConnectionStatus("connected")
      // The status says words come late until the live socket connects.
      transcript().setLate(true)
      forgetFailure()
      // First launch shows no late state of its own, so its start hears this too. A mic
      // test only shows words and leaves the service's notices alone.
      if (!isTest()) notify.warn("Words are arriving late", { detail: message })
      answerIfReady()
    }),
    onSession("stt_disconnected", () => transcript().setConnectionStatus("disconnected")),
    // The provider ended without a stop from here, so nothing is listening now.
    // Before it was ready, listening never began, so the start failed.
    onSession<Ended>("stt_ended", (ended) => {
      const error = ended.error
      const began = run.readyFor === run.session
      markEnded(run.session)
      const said = owned()
      failure.last = { origin: run.origin, why: error ?? PROVIDER_CLOSED }
      answerWaiting(error ?? PROVIDER_CLOSED, true)
      failure.ownedFor = null
      if (!isTest() && !isPractice()) island.stopService()
      run.session++
      quietMeter()
      followTranslation(ended)
      closeMicTest()
      const t = transcript()
      t.setTranscribing(false)
      t.setStarting(false)
      t.setPartial("")
      t.setConnectionStatus(error ? "error" : "disconnected")
      endMicProblem()
      // Setup owns the errors of its own start and says this one itself.
      if (said) return
      failure.reportedFor = run.origin
      if (began) {
        notify.error("Transcription stopped", {
          detail: error ?? PROVIDER_CLOSED,
        })
      } else {
        notify.error("Couldn't start transcription", {
          detail: error ?? "The speech provider stopped before it was ready.",
          id: START_FAILED,
        })
      }
    }),
    // Speech the provider could not transcribe. It says nothing about the
    // connection, so the status stays as it is. It comes after a stop too, so it
    // counts for the current session and the last few that stopped, however late. A mic
    // test or practice session never posts this to the service's island. A repeat of
    // the same message from the same session replaces the one up, so an overflow told
    // each minute doesn't stack.
    on<Tagged<string>>("stt_missed", ({ session: heardIn, data }) => {
      if (heardIn !== run.session && !ended.includes(heardIn)) return
      if (tests.has(heardIn) || practices.has(heardIn)) return
      notify.warn("Some speech wasn't transcribed", {
        detail: data,
        id: `stt-missed-${heardIn}-${data}`,
      })
    }),
    onSession<string>("stt_error", (msg) => {
      transcript().setConnectionStatus("error")
      failure.last = { origin: run.origin, why: msg }
      // An error before the session is ready means it won't be.
      answerWaiting(msg, true)
      if (!owned()) {
        failure.reportedFor = run.origin
        notify.error("Transcription error", { detail: msg, id: STT_ERROR })
      }
    }),

    // The Rust fanout watchdog reports when the OS device disappears and comes
    // back. The STT provider stays alive across the gap. A late report from a
    // run a mic change replaced says nothing about the mic in use now.
    onSession("audio_source_lost", () => {
      useAudioStore.getState().setSourceLost(true)
      if (!isReady()) answerWaiting(MIC_FAILED, true)
      if (owned()) return
      island.setProblem({
        label: "Mic disconnected",
        title: "Hark can't hear the sermon",
        detail: `Check the mic cable or pick another mic. Nothing heard since ${clock()}. Detection is paused.`,
        action: { label: "Fix mic", run: () => openSettings("audio") },
      })
    }),
    onSession("audio_source_recovered", () => {
      useAudioStore.getState().setSourceLost(false)
      if (failure.own?.id === run.session && failure.own.why === MIC_FAILED) failure.own = null
      island.fixProblem("Mic is back")
      answerIfReady()
    }),

    // Levels come from two places. Transcription tags them with its session:
    // one from the last capture can land after a stop or a quick restart, and
    // the meter would light before this mic sends any. The settings mic check
    // runs only while nothing listens and tags them with a null session, so it
    // never lights the meter over a live session.
    on<Tagged<AudioLevel> | { session: null; data: AudioLevel }>("audio_level", (tagged) => {
      if (tagged.session === null ? !isListening() : tagged.session === run.metered) {
        useAudioStore.getState().setLevel(tagged.data)
      }
      // Only a level this session's own capture measured says its mic works.
      // The mic check's levels carry no session. The zero sent with a lost
      // source follows audio_source_lost, so the lost flag is already set.
      if (tagged.session !== run.session || useAudioStore.getState().sourceLost) return
      if (run.micFor === run.session) return
      run.micFor = run.session
      answerIfReady()
    }),

    // A partial from a session that has ended would never be replaced.
    on<Tagged<TranscriptPayload>>("transcript_partial", ({ session: heardIn, data }) => {
      if (heardIn !== run.session) return
      heardWords()
      if (practices.has(heardIn) && !words.showPractice) return
      transcript().setPartial(data.text)
    }),
    on<Tagged<TranscriptPayload>>("transcript_final", ({ session: heardIn, data }) => {
      if (!keeps(heardIn)) return
      if (heardIn === run.session) heardWords()
      const segment = {
        id: crypto.randomUUID(),
        text: data.text,
        is_final: true,
        confidence: data.confidence,
        words: [],
        timestamp: Date.now(),
      }
      if (practices.has(heardIn)) practiceSegments.add(segment.id)
      const test = useMicTest.getState()
      if (heardIn === run.session || !test.open) {
        transcript().addSegment(segment)
        return
      }
      // Heard by the service before Test mic opened. It goes in the
      // transcript ahead of the test's words, so the test card does not show
      // it and closing the test does not take it out.
      useTranscriptStore.setState((s) => ({
        segments: [...s.segments.slice(0, test.from), segment, ...s.segments.slice(test.from)],
      }))
      useMicTest.setState({ from: test.from + 1 })
    }),

    // "read in NIV", "switch to ESV". A command from a session already
    // stopped, by a mic change say, is dropped here. The stop's reply carries
    // the translation it switched to, and so does stt_ended (see
    // followTranslation). Test mic never sends one, and one is ignored if it did.
    onSession<ActiveTranslation & { abbreviation: string }>("translation_command", (switched) => {
      if (isTest() || isPractice()) return
      const bible = () => useBibleStore.getState().activeTranslationId
      const was = bible()
      followTranslation(switched)
      // Nobody at the desk pressed anything, so the operator is told.
      if (bible() !== was) {
        notify.info(`Bible changed to ${switched.abbreviation}`, { id: "voice-bible" })
      }
    }),

    // "read in NIV" when the NIV was never added.
    onSession<string>("bible_missing", (abbreviation) => {
      if (isTest() || isPractice()) return
      notify.info(`The ${SAID[abbreviation] ?? abbreviation} isn't on this computer`, {
        id: "voice-bible",
        detail: "Settings > Bible version has the Bibles you can add.",
      })
    }),
  ])
}
