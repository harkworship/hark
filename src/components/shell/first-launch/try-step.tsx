/** Setup: say a verse and see Hark find it. */
import { useSettingsStore } from "@/stores/settings-store"
import { useMicChoices } from "@/lib/mic-choices"
import { useSetup, setup } from "@/engine/first-launch"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useState, useEffect } from "react"
import { useSpeechModel } from "@/lib/speech-model"
import { Button } from "@/components/ui/button"
import { Loader } from "@/components/ui/loader"
import { cn } from "@/lib/utils"
import { TriangleAlertIcon } from "lucide-react"
import { MicMeter } from "@/components/settings/microphone-section"
import { Layout, CARD, Glow } from "./layout"
import { openHark } from "./leave"
import { closeCard } from "./focus"
import { UseKeyInstead, ModelWait, SlowWords, LateWords, NothingHeard, Found } from "./try-notes"

/** The chosen mic's name, or the system default's. */
function useMicName(): string {
  const id = useSettingsStore((s) => s.audioDeviceId)
  const { devices } = useMicChoices()
  if (id === null) return "System default"
  return devices.find((d) => d.id === id)?.name ?? id
}

/** How long Hark listens with nothing heard before Try it says so. */
const NOTHING_HEARD_MS = 15_000

/** The words Hark heard since Try it began, newest last. */
function useWordsHeard(): string {
  const from = useSetup((s) => s.from)
  return useTranscriptStore((s) =>
    [...s.segments.slice(from).map((seg) => seg.text), s.currentPartial].join(" ").trim(),
  )
}

/**
 * True once Hark has listened for 15 seconds and heard nothing. Words or a
 * verse end it, and listening again starts the count over.
 */
function useNothingHeard(listening: boolean, heard: boolean): boolean {
  const since = useSetup((s) => s.since)
  // The run that timed out, so listening again starts the count over.
  const [fired, setFired] = useState<number | null>(null)
  const waiting = listening && !heard
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setFired(since), NOTHING_HEARD_MS)
    return () => clearTimeout(timer)
  }, [waiting, since])
  return waiting && fired === since
}

/** The most of what Hark heard that Try it shows, from the end. */
const CLIP = 110

export function TryStep() {
  const starting = useSetup((s) => s.starting)
  const listening = useSetup((s) => s.listening)
  const waiting = useSetup((s) => s.waitingForModel)
  const error = useSetup((s) => s.error)
  const found = useSetup((s) => s.found)
  const offline = useSetup((s) => s.offline)
  const from = useSetup((s) => s.from)
  const mic = useMicName()
  const words = useWordsHeard()
  const late = useTranscriptStore((s) => s.late)
  const lateDeepgram = !offline && late
  const quiet = useNothingHeard(listening, words !== "" || found !== null)
  // The speed check already said words would come late here, so no words yet
  // is that, not a mic fault.
  const slow = useSpeechModel((s) => (s.check?.verdict === "too_slow" ? s.check : null))
  const newest = useTranscriptStore((s) => (s.segments.length > from ? s.segments.at(-1) : null))

  return (
    <Layout
      n={5}
      title="Try it. Say a verse out loud."
      intro="Read a verse, or just say “John 3:16”. Hark finds it and puts it in Preview. Nothing goes on screen until you press Show."
      back="keys"
      action={
        error ? (
          <Button size="lg" className="short:h-10" onClick={() => void setup.listen()}>
            Try again
          </Button>
        ) : quiet || waiting ? (
          // Once Hark is listening, setup is done even with no words yet, so
          // this leaves like Open Hark, into the tour.
          <Button
            size="lg"
            className="short:h-10"
            onClick={listening ? openHark : () => closeCard(() => setup.hide())}
          >
            Open Hark anyway
          </Button>
        ) : (
          <Button size="lg" className="short:h-10" disabled={!listening} onClick={openHark}>
            {starting ? (
              <>
                <Loader />
                Starting…
              </>
            ) : (
              "Open Hark"
            )}
          </Button>
        )
      }
      card={
        <section data-slot="first-launch-card" className={cn(CARD, "gap-5 short:gap-3")}>
          <Glow />
          {/* Polite, and always there, so the reason is read when it appears. The
              assertive alert is kept for crashes and a lost screen. */}
          <div role="status" data-slot="setup-error" className="empty:hidden">
            {error && (
              <div className="flex flex-col items-start gap-3">
                <p className="flex items-start gap-2 text-base text-warning">
                  <TriangleAlertIcon className="mt-1 size-4 shrink-0" aria-hidden />
                  <span>{error}</span>
                </p>
                {offline && <UseKeyInstead />}
              </div>
            )}
          </div>
          {waiting && !error && <ModelWait />}
          {!error && !waiting && (
            <>
              <div className="flex flex-col gap-3 border-b border-hairline pb-5 short:gap-2 short:pb-3">
                <div className="flex items-center justify-between gap-4">
                  <MicMeter
                    small
                    words={{
                      hearing: "Hearing you",
                      quiet: starting
                        ? "Starting"
                        : lateDeepgram
                          ? "Listening, words late"
                          : quiet
                            ? offline && slow
                              ? "Waiting for words"
                              : "Not hearing anything"
                            : "Listening",
                      quietWarns: quiet || lateDeepgram,
                    }}
                  />
                  <span className="truncate text-sm text-text-2">{mic}</span>
                </div>
                {/* Two lines at most, and it's the newest words that stay. */}
                <p
                  className={cn(
                    "flex max-h-[2lh] flex-col justify-end overflow-hidden text-xl leading-snug short:text-lg",
                    words ? "text-text" : "text-text-3",
                  )}
                >
                  {words
                    ? `“${words.length > CLIP ? `…${words.slice(-CLIP)}` : words}”`
                    : "Waiting for words…"}
                </p>
                {listening && lateDeepgram && !quiet && (
                  <p className="flex items-start gap-2 text-compact text-warning">
                    <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span>Using a backup connection, so words arrive a few seconds late.</span>
                  </p>
                )}
                <p aria-live="polite" className="sr-only" data-heard-phrase>
                  {newest && <span key={newest.id}>{newest.text}</span>}
                </p>
              </div>
              {quiet && !found ? (
                offline && slow ? (
                  <SlowWords seconds={slow.phraseSeconds} />
                ) : lateDeepgram ? (
                  <LateWords />
                ) : (
                  <NothingHeard />
                )
              ) : (
                <Found />
              )}
            </>
          )}
        </section>
      }
    />
  )
}
