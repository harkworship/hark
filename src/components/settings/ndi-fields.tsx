import type { ReactNode } from "react"
import { TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { applyNdiOutput, readNdiFeed } from "@/lib/ndi-lifecycle"
import { cn } from "@/lib/utils"
import { useNdiFeeds, useNdiStore, type NdiOutputId } from "@/stores/ndi-store"
import { useNdiOutput } from "@/lib/use-ndi-output"
import { ndiErrorText } from "@/lib/ndi-status"
import { NDI_BACKGROUNDS, ndiRates, NDI_SIZES } from "./ndi-options"
import { Choice, Field } from "./parts"
import { Loader } from "@/components/ui/loader"

const RATES = ndiRates("fps")

/** The one-line state of an output, with its error and the unknown-feed buttons. */
export function NdiStatus({ id }: { id: NdiOutputId }) {
  return (
    <div className="flex flex-col gap-1.5">
      <NdiStatusLine id={id} />
      <NdiTrouble id={id} />
    </div>
  )
}

/** The one-line state of an output: off, starting, sending and so on. */
function NdiStatusLine({ id }: { id: NdiOutputId }) {
  const { cfg, feed } = useNdiOutput(id)
  const { on, unknown, error, busy } = feed
  const stopping = !cfg.enabled && busy
  return (
    <p
      role="status"
      className="flex min-w-0 items-center gap-2 text-compact font-semibold text-text"
    >
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full",
          on ? "bg-action" : unknown || error ? "bg-warning" : "bg-text-3",
        )}
      />
      {!unknown && !stopping && !on && cfg.enabled && busy && <Loader />}
      <span className="truncate">
        {unknown
          ? "May still be on"
          : stopping
            ? "Stopping"
            : on
              ? `Sending as "${cfg.sourceName}"`
              : cfg.enabled && busy
                ? "Starting"
                : "Off"}
      </span>
    </p>
  )
}

/** Why the last start or stop failed, and the buttons for a feed Hark can't read. */
export function NdiTrouble({ id, className }: { id: NdiOutputId; className?: string }) {
  const { feed } = useNdiOutput(id)
  const { on, unknown, error, failed } = feed
  if (!error && !unknown) return null
  return (
    <div className={cn("flex flex-col gap-4 short:gap-3", className)}>
      {error && (
        <p
          title={error}
          className="flex items-start gap-2 text-compact font-medium break-words text-warning"
        >
          <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
          <span className="min-w-0">
            {failed === "stop" ? "Didn't stop" : on ? "Didn't restart" : "Didn't start"}:{" "}
            {ndiErrorText(error)}
          </span>
        </p>
      )}
      {unknown && <UnknownFeed id={id} />}
    </div>
  )
}

const lockedId = (id: NdiOutputId) => `ndi-${id}-locked`

/** Why the name and picture fields can't be changed now. Nothing when they can. */
export function NdiLocked({ id }: { id: NdiOutputId }) {
  const { cfg, feed, locked } = useNdiOutput(id)
  if (!locked) return null
  return (
    <p id={lockedId(id)} className="text-compact text-text-2">
      {feed.unknown
        ? "These settings stay locked until Hark knows the feed is off."
        : cfg.enabled
          ? "Turn the feed off to change these settings."
          : feed.busy
            ? "These settings stay locked until the feed has stopped."
            : "The feed is still running. Turn it on, then off, to stop it again."}
    </p>
  )
}

/** The source name field. */
export function NdiNameField({
  id,
  label = "Source name",
  action,
}: {
  id: NdiOutputId
  label?: string
  action?: ReactNode
}) {
  const { cfg, setOutput, locked } = useNdiOutput(id)
  return (
    <Field id={`ndi-${id}-name`} label={label} action={action}>
      <Input
        id={`ndi-${id}-name`}
        value={cfg.sourceName}
        disabled={locked}
        aria-describedby={locked ? lockedId(id) : undefined}
        onChange={(e) => setOutput(id, { sourceName: e.target.value })}
      />
    </Field>
  )
}

/** Picture size, frame rate and background. */
export function NdiPictureFields({ id }: { id: NdiOutputId }) {
  const { cfg, setOutput, locked } = useNdiOutput(id)
  const describedBy = locked ? lockedId(id) : undefined
  return (
    <>
      <Field id={`ndi-${id}-size`} label="Picture size">
        <Choice
          id={`ndi-${id}-size`}
          value={cfg.resolution}
          options={NDI_SIZES}
          disabled={locked}
          describedBy={describedBy}
          onChange={(resolution) => setOutput(id, { resolution })}
        />
      </Field>
      <Field id={`ndi-${id}-rate`} label="Frame rate">
        <Choice
          id={`ndi-${id}-rate`}
          value={cfg.frameRate}
          options={RATES}
          disabled={locked}
          describedBy={describedBy}
          onChange={(frameRate) => setOutput(id, { frameRate })}
        />
      </Field>
      <Field id={`ndi-${id}-background`} label="Background">
        <Choice
          id={`ndi-${id}-background`}
          value={cfg.alphaMode}
          options={NDI_BACKGROUNDS}
          disabled={locked}
          describedBy={describedBy}
          onChange={(alphaMode) => setOutput(id, { alphaMode })}
        />
      </Field>
    </>
  )
}

/**
 * Hark couldn't read whether this feed runs, so it may still be on. Read it
 * again, or stop it without starting a new feed first.
 */
function UnknownFeed({ id }: { id: NdiOutputId }) {
  const busy = useNdiFeeds((s) => s[id].busy)
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-compact font-medium text-warning">Hark can't tell if this feed is off.</p>
      <Button
        variant="outline"
        aria-disabled={busy}
        className="aria-disabled:opacity-40"
        onClick={() => !busy && void readNdiFeed(id)}
      >
        Read again
      </Button>
      <Button
        variant="outline"
        aria-disabled={busy}
        className="aria-disabled:opacity-40"
        onClick={() => {
          if (busy) return
          useNdiStore.getState().setOutput(id, { enabled: false })
          void applyNdiOutput(id)
        }}
      >
        Stop
      </Button>
    </div>
  )
}
