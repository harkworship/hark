/** What the last setup step shows: the verse it found, or why nothing is there yet. */
import { Button } from "@/components/ui/button"
import { setup, useSetup } from "@/engine/first-launch"
import { useSpeechModel, megabytes } from "@/lib/speech-model"
import { useBibleStore } from "@/stores/bible-store"
import {
  BookOpenIcon,
  PlayIcon,
  LoaderCircleIcon,
  TriangleAlertIcon,
  ChevronLeftIcon,
} from "lucide-react"

/** Back to Hearing with a key, for when speech on this computer can't start. */
export function UseKeyInstead() {
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={() => {
        setup.useKey()
        setup.goto("speech")
      }}
    >
      Use a key instead
    </Button>
  )
}

/** The model is still downloading, and Try it listens as soon as it lands. */
export function ModelWait() {
  const received = useSpeechModel((s) => s.received ?? 0)
  const bytes = useSpeechModel((s) => s.status?.bytes ?? 0)
  const verifying = useSpeechModel((s) => s.verifying)
  const pct = bytes > 0 ? Math.min(100, Math.round((received / bytes) * 100)) : 0
  return (
    <div data-slot="setup-model-wait" className="flex flex-col items-start gap-3 py-4">
      <h3 className="font-display text-3xl leading-tight font-semibold">Almost there</h3>
      <p className="text-sm text-text-2">
        The speech model is still downloading. Hark starts listening as soon as it lands.
      </p>
      <div className="flex w-full flex-col gap-2">
        <span className="text-compact text-text-2">
          {verifying ? "Checking the download…" : `${megabytes(received)} of ${megabytes(bytes)}`}
        </span>
        <div
          role="progressbar"
          aria-label="Speech model download"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          className="h-1.5 overflow-hidden rounded-full bg-control-hover"
        >
          <div className="h-full bg-text-2" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <UseKeyInstead />
    </div>
  )
}

/** The verse Hark found, or what it is waiting for, beside Preview. */
export function Found() {
  const found = useSetup((s) => s.found)
  const title = useBibleStore(
    (s) => s.translations.find((t) => t.id === found?.translation_id)?.title,
  )
  // Practice only: Show here changes nothing but this box.
  const shown = useSetup((s) => s.shown)
  return (
    <div className="grid min-h-0 grid-cols-[minmax(0,220px)_minmax(0,1fr)] gap-6 short:gap-4">
      <section
        role="status"
        data-slot={found ? "setup-found" : undefined}
        className="flex flex-col gap-1.5"
      >
        {found ? (
          <>
            <p className="flex items-center gap-2 text-sm font-semibold text-hear">
              <BookOpenIcon className="size-4" aria-hidden />
              Hark found it
            </p>
            <p className="font-display text-4xl leading-tight font-semibold text-balance short:text-3xl">
              {bareRef(found.verse_ref)}
            </p>
            {title && <p className="text-sm text-text-2">{title}</p>}
            <Button
              variant="secondary"
              className="mt-auto self-start"
              disabled={shown}
              onClick={() => useSetup.setState({ shown: true })}
            >
              <PlayIcon />
              {shown ? "Shown" : "Show"}
            </Button>
            <p className="text-compact text-text-3">
              Setup uses a practice screen. In Hark, the verse also waits in Heard today.
            </p>
          </>
        ) : (
          <>
            <p className="flex items-center gap-2 text-sm text-text-2">
              <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
              Waiting for a verse
            </p>
            <p className="text-sm text-text-3">When Hark finds one, it shows up here.</p>
            <p className="mt-auto text-compact text-text-3">
              Try another: Psalm 23, or “the Lord is my shepherd”.
            </p>
          </>
        )}
      </section>
      <div className="flex min-h-0 flex-col gap-2">
        <p className="text-sm">
          <span className="font-semibold">{shown ? "Practice screen" : "Preview"}</span>
          <span className="ml-2 text-text-2">
            {shown ? "Nobody else sees it" : "Only you can see this"}
          </span>
        </p>
        <div
          data-slot="setup-preview"
          className="flex aspect-video max-h-64 min-h-0 flex-col items-center justify-center gap-3 overflow-hidden rounded-md border border-hairline bg-ink px-8 text-center short:max-h-44"
        >
          {found ? (
            <>
              <p className="line-clamp-4 text-base leading-snug short:line-clamp-3 short:text-sm">
                {found.verse_text}
              </p>
              <p className="text-compact font-semibold text-text-2">{found.verse_ref}</p>
            </>
          ) : (
            <p className="text-sm text-text-3">Empty</p>
          )}
        </div>
      </div>
    </div>
  )
}

/** A verse reference with its translation cut off: "John 3:16 (KJV)" is "John 3:16". */
function bareRef(reference: string): string {
  return reference.replace(/\s*\([^()]*\)$/, "")
}

export function NothingHeard() {
  return (
    <section role="status" className="flex flex-col items-start gap-2">
      <p className="flex items-center gap-2 text-compact text-warning">
        <TriangleAlertIcon className="size-4" aria-hidden />
        Nothing heard for 15 seconds
      </p>
      <p className="font-display text-3xl leading-tight font-semibold">Hark can't hear you</p>
      <p className="text-sm text-text-2">
        Check that the mic is plugged in and turned on, and that the bar moves when you speak. If it
        moves but no words appear, speak a little closer and read slowly.
      </p>
      <Button variant="secondary" size="sm" className="mt-2" onClick={() => setup.goto("mic")}>
        <ChevronLeftIcon />
        Check the microphone
      </Button>
    </section>
  )
}

/** No words yet on a computer the speed check found too slow for Whisper. */
export function SlowWords({ seconds }: { seconds: number | null }) {
  return (
    <section role="status" className="flex flex-col items-start gap-2">
      <p className="flex items-center gap-2 text-compact text-warning">
        <TriangleAlertIcon className="size-4" aria-hidden />
        No words yet
      </p>
      <p className="font-display text-3xl leading-tight font-semibold">
        Words are slow on this computer
      </p>
      <p className="text-sm text-text-2">
        {seconds === null
          ? "Speech on this computer is too slow here, so words may take a long time to show up."
          : `Each phrase takes about ${Math.round(seconds)} seconds to turn into words here, so they may take a long time to show up.`}{" "}
        Deepgram is much quicker.
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="mt-2"
        onClick={() => {
          setup.useKey()
          setup.goto("speech")
        }}
      >
        Use Deepgram instead
      </Button>
    </section>
  )
}

/** No words yet while Deepgram's live socket is blocked and REST carries them. */
export function LateWords() {
  return (
    <section role="status" className="flex flex-col items-start gap-2">
      <p className="flex items-center gap-2 text-compact text-warning">
        <TriangleAlertIcon className="size-4" aria-hidden />
        No words yet
      </p>
      <p className="font-display text-3xl leading-tight font-semibold">Words are arriving late</p>
      <p className="text-sm text-text-2">
        Deepgram's live connection is blocked on this network, so Hark is using a backup connection.
        Words take a few seconds to show up after you speak, or you can switch to speech on this
        computer.
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="mt-2"
        onClick={() => {
          setup.useOffline()
          setup.goto("speech")
        }}
      >
        Use speech on this computer
      </Button>
    </section>
  )
}
