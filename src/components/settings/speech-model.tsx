import { useEffect } from "react"
import { CheckIcon, DownloadIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { canRun, megabytes, speechModel, useSpeechModel, verdictWords } from "@/lib/speech-model"
import { Loader } from "@/components/ui/loader"
import { RemoveDownload } from "./remove-download"

/**
 * The speed check and the model download for speech on this computer. Setup
 * checks the speed as soon as it shows. Settings waits for the button, since
 * the check works the processor hard for a few seconds and a service may be
 * running.
 */
export function SpeechModel({
  autoCheck,
  onUseDeepgram,
  verdict = true,
}: {
  autoCheck: boolean
  onUseDeepgram: () => void
  /**
   * Say the speed check's verdict. Setup says it in a card of its own, which
   * also keeps the model's status fresh, so this one leaves that to it.
   */
  verdict?: boolean
}) {
  const check = useSpeechModel((s) => s.check)
  const checking = useSpeechModel((s) => s.checking)
  const error = useSpeechModel((s) => s.error)
  const downloading = useSpeechModel((s) => s.received !== null)

  useEffect(() => {
    if (!verdict) return
    void speechModel.refresh()
    const s = useSpeechModel.getState()
    if (autoCheck && s.check === null && !s.checking) void speechModel.checkSpeed()
  }, [autoCheck, verdict])

  const warn = check !== null && check.verdict !== "good" && check.verdict !== "slow"
  // While the model downloads, Cancel is the one action. The Deepgram card is right below.
  const decided = check !== null && !checking && !downloading
  return (
    <div data-slot="speech-model" className="flex flex-col gap-2 text-compact">
      {!verdict ? null : checking ? (
        <p className="flex items-center gap-2 text-text-2">
          <Loader />
          Checking how fast this computer is…
        </p>
      ) : check ? (
        <p
          data-verdict={check.verdict}
          className={warn ? "flex gap-2 text-warning" : "flex gap-2 text-text-2"}
        >
          {warn ? (
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          ) : check.verdict === "good" ? (
            <CheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          ) : null}
          <span>{verdictWords(check)}</span>
        </p>
      ) : (
        // Setup checks on its own, so it needs the button only after a failed check.
        (!autoCheck || error) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button variant="secondary" onClick={() => void speechModel.checkSpeed()}>
              {autoCheck ? "Check again" : "Check this computer's speed"}
            </Button>
            <span className="text-text-2">Takes a few seconds.</span>
          </div>
        )
      )}
      {/* One row for every action, so setup still fits a short screen. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden">
        {decided && check.verdict !== "good" && (
          <Button variant="secondary" onClick={onUseDeepgram}>
            Use Deepgram instead
          </Button>
        )}
        {decided && check.verdict === "low_memory" && (
          <Button variant="ghost" onClick={() => void speechModel.checkSpeed()}>
            Check again
          </Button>
        )}
        <ModelRow
          wouldLag={warn}
          removable={!autoCheck}
          // Settings may download before a check. Setup waits for one.
          offer={
            !checking && canRun(check) && (check ? check.verdict !== "low_memory" : !autoCheck)
          }
        />
      </div>
      {/* Polite, and always there, so the reason is read when it appears. */}
      <div role="status" data-slot="speech-model-error">
        {error && (
          <p className="flex gap-2 text-warning">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{error}</span>
          </p>
        )}
      </div>
    </div>
  )
}

/** Whether the model is here, its download, and in Settings a way to remove it. */
function ModelRow({
  wouldLag,
  removable,
  offer,
}: {
  wouldLag: boolean
  removable: boolean
  /** The offer waits for a measured speed, which may say not to download at all. */
  offer: boolean
}) {
  const status = useSpeechModel((s) => s.status)
  const received = useSpeechModel((s) => s.received)
  const verifying = useSpeechModel((s) => s.verifying)
  const cancelling = useSpeechModel((s) => s.cancelling)
  const removing = useSpeechModel((s) => s.removing)
  if (status === null) return null

  if (received !== null) {
    const pct = Math.min(100, Math.round((received / status.bytes) * 100))
    return (
      <div className="flex basis-full flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <span className="flex items-center gap-2 text-text-2">
            {verifying && <Loader />}
            {verifying
              ? "Checking the download…"
              : `Downloading ${megabytes(received)} of ${megabytes(status.bytes)}`}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={verifying || cancelling}
            onClick={speechModel.cancel}
          >
            {cancelling ? "Cancelling…" : "Cancel"}
          </Button>
        </div>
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
    )
  }

  if (status.ready) {
    return (
      <>
        <span className="flex items-center gap-2 text-text-2">
          <CheckIcon className="size-4 shrink-0" aria-hidden />
          Speech model downloaded
        </span>
        {removable && status.removable && (
          <RemoveDownload
            ask="Remove the speech model from this computer?"
            body={`Speech on this computer won't work without it. To use it again, Hark has to download all ${megabytes(status.bytes)} again, which needs the internet.`}
            removing={removing}
            onRemove={() => void speechModel.remove()}
          />
        )}
      </>
    )
  }

  return (
    <>
      {offer && (
        <Button
          variant={wouldLag ? "secondary" : "default"}
          disabled={removing}
          onClick={() => void speechModel.download()}
        >
          <DownloadIcon aria-hidden />
          {wouldLag ? "Download anyway" : "Download speech model"} ({megabytes(status.bytes)})
        </Button>
      )}
      {/* A download that stopped part way keeps its bytes until it finishes or goes. */}
      {removable && status.partial > 0 && (
        <RemoveDownload
          label={`Remove partial download (${megabytes(status.partial)})`}
          ask="Remove the partial download?"
          body={`The next download then starts from the beginning. That is all ${megabytes(status.bytes)}, and it needs the internet.`}
          removing={removing}
          onRemove={() => void speechModel.remove()}
        />
      )}
    </>
  )
}
