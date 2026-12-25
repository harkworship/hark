import { useEffect, useState } from "react"
import { PIECE_SHELL } from "@/components/ui/piece"
import { useAudioStore } from "@/stores/audio-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { cn } from "@/lib/utils"
import { splitVerseRefs } from "@/lib/verse-refs"

/** Listening this long with no words counts as not hearing. */
export const SILENT_MS = 20_000

/**
 * Unless Whisper has heard a voice since. A phrase can take it over 20 seconds
 * on an old laptop, so its words get this long to come.
 */
export const BEHIND_MS = 60_000

/** The level Whisper counts as a voice, WHISPER_VOICE_RMS in the stt crate. */
const VOICE_RMS = 0.01

/** The caption keeps this much of the tail, which is more than one line holds. */
const TAIL = 400

type State = "hearing" | "waiting" | "silent" | "off"

/**
 * When Hark last heard words, or started listening if it has heard none since.
 * Any change to the words, final or partial, counts.
 */
function useHeardAt(): number {
  const [heardAt, setHeardAt] = useState(() => Date.now())
  useEffect(
    () =>
      useTranscriptStore.subscribe((s, prev) => {
        const started =
          (s.isTranscribing || s.isStarting) && !(prev.isTranscribing || prev.isStarting)
        if (started || s.segments !== prev.segments || s.currentPartial !== prev.currentPartial) {
          setHeardAt(Date.now())
        }
      }),
    [],
  )
  return heardAt
}

/** When a voice first reached Whisper after the last words, or null if none has. */
function useVoiceAt(heardAt: number): number | null {
  const whisper = useSettingsStore((s) => s.sttProvider === "whisper")
  const [voice, setVoice] = useState<{ after: number; at: number } | null>(null)
  const voiceAt = whisper && voice?.after === heardAt ? voice.at : null
  // Levels come many times a second, so this stops listening at the first voice.
  const watching = whisper && voiceAt === null
  useEffect(() => {
    if (!watching) return
    return useAudioStore.subscribe((s) => {
      if (s.level.rms >= VOICE_RMS) setVoice({ after: heardAt, at: Date.now() })
    })
  }, [watching, heardAt])
  return voiceAt
}

/** True once `ms` has gone by since `at`. A new `at` starts the count over. */
function usePassed(at: number | null, ms: number): boolean {
  const [passed, setPassed] = useState<number | null>(null)
  useEffect(() => {
    if (at === null) return
    const t = setTimeout(() => setPassed(at), at + ms - Date.now())
    return () => clearTimeout(t)
  }, [at, ms])
  return at !== null && passed === at
}

/**
 * Hearing, waiting for words Whisper is late with, quiet for {@link SILENT_MS}
 * while listening, or the mic is off.
 */
function useCaptionState(heardAt: number): State {
  const listening = useTranscriptStore((s) => s.isTranscribing || s.isStarting)
  const failed = useTranscriptStore((s) => s.connectionStatus === "error")
  const voiceAt = useVoiceAt(heardAt)
  const quiet = usePassed(listening ? heardAt : null, SILENT_MS)
  const givenUp = usePassed(listening ? voiceAt : null, BEHIND_MS)
  if (!listening) return "off"
  if (!quiet) return "hearing"
  return voiceAt !== null && !givenUp && !failed ? "waiting" : "silent"
}

/** The latest words: the last final line and what is still coming in. */
function useLatestWords(): string {
  const last = useTranscriptStore((s) => s.segments.at(-1)?.text ?? "")
  const partial = useTranscriptStore((s) => s.currentPartial)
  const words = [last, partial].filter(Boolean).join(" ").trim()
  return words.length > TAIL ? words.slice(-TAIL) : words
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}

const STATUS: Record<State, string> = {
  hearing: "Hearing",
  waiting: "Waiting for words",
  silent: "Not hearing",
  off: "Mic is off",
}

/**
 * Live captions (Figma "Live captions"): one line of what Hark hears right
 * now, with verse references in Glacier. It has no header. When the line is
 * too long the start is cut, so the newest words stay in view. A piece taller
 * than the strip puts the status over the words, which wrap and fill it from
 * the bottom up, so again the newest words stay in view. A narrow strip stacks
 * the status over one line.
 */
export function CaptionsPiece() {
  const heardAt = useHeardAt()
  const state = useCaptionState(heardAt)
  const words = useLatestWords()

  const quiet =
    state === "off"
      ? "Press Start listening to see what Hark hears."
      : state === "silent"
        ? `Nothing heard since ${clock(heardAt)}`
        : words
          ? null
          : "Listening"

  return (
    <div
      data-slot="captions-piece"
      data-state={state}
      className={cn(
        PIECE_SHELL,
        "gap-1 px-6 piece-strip:items-center",
        // Under 304px the words get no room beside the status, so it goes on top.
        // 8px keeps the status off the top edge; under 64px tall that would cut
        // the line of words, so it drops to 2px.
        "[@container_piece_(max-width:304px)]:flex-col [@container_piece_(max-width:304px)]:items-stretch [@container_piece_(max-width:304px)]:justify-center [@container_piece_(max-width:304px)]:gap-0.5 [@container_piece_(max-width:304px)]:px-4 [@container_piece_(max-width:304px)_and_(height<64px)]:py-0.5! [@container_piece_(max-width:304px)_and_(height>=64px)]:py-2!",
      )}
    >
      <span
        data-part="status"
        className={cn(
          "shrink-0 text-sm leading-normal font-medium whitespace-nowrap",
          state === "silent" ? "text-warning" : "text-text-2",
        )}
      >
        {STATUS[state]}
      </span>
      {/* Taller than the strip, the words wrap and sit at the foot, and the
          oldest lines go off the top. On the strip's one line it runs right
          to left only for the overflow, so the ellipsis lands at the start and
          the end of the line shows. The words inside stay left to right, and
          a short line still sits at the left. A quiet note is not a running
          line, so it reads from its start and wraps onto a second line. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col justify-end overflow-hidden piece-strip:justify-center">
        <p
          data-part="caption"
          dir={quiet ? "ltr" : "rtl"}
          className={cn(
            "text-left text-base leading-normal tracking-normal",
            quiet
              ? "text-text-2 piece-strip:line-clamp-2 [@container_piece_(max-width:304px)]:text-sm [@container_piece_(max-width:304px)]:leading-tight [@container_piece_(max-width:304px)_and_(height<80px)]:line-clamp-1"
              : "text-text piece-strip:overflow-hidden piece-strip:text-ellipsis piece-strip:whitespace-nowrap",
          )}
        >
          <span dir="ltr">
            {quiet ??
              splitVerseRefs(words).map((part, i) =>
                part.ref ? (
                  <span key={i} data-ref className="text-hear">
                    {part.text}
                  </span>
                ) : (
                  part.text
                ),
              )}
          </span>
        </p>
      </div>
    </div>
  )
}
