import type { ReactNode } from "react"
import { TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { applyNdiOutput, readNdiFeed } from "@/lib/ndi-lifecycle"
import { cn } from "@/lib/utils"
import { useNdiFeeds, useNdiStore, type NdiOutputId } from "@/stores/ndi-store"
import type { NdiAlphaMode, NdiFrameRate, NdiResolution } from "@/types/ndi"
import { useNdiOutput } from "@/lib/use-ndi-output"
import { ndiErrorText } from "@/lib/ndi-status"
import { Card, CardHead, Choice, Field } from "./parts"
import { Loader } from "@/components/ui/loader"

const SIZES: [NdiResolution, string][] = [
  ["r720p", "HD (720p)"],
  ["r1080p", "Full HD (1080p)"],
  ["r4k", "4K (2160p)"],
]
const RATES: [NdiFrameRate, string][] = [
  ["fps24", "24 fps"],
  ["fps25", "25 fps"],
  ["fps2997", "29.97 fps"],
  ["fps30", "30 fps"],
  ["fps50", "50 fps"],
  ["fps5994", "59.94 fps"],
  ["fps60", "60 fps"],
]
const BACKGROUNDS: [NdiAlphaMode, string][] = [
  ["noneOpaque", "Solid"],
  ["straightAlpha", "See-through"],
  ["premultipliedAlpha", "See-through (premultiplied)"],
]

/** The one-line state of an output, with its error and the unknown-feed buttons. */
export function NdiStatus({
  id,
  className,
  compact = false,
}: {
  id: NdiOutputId
  className?: string
  compact?: boolean
}) {
  return (
    <div className={cn("flex flex-col gap-4 short:gap-3", className)}>
      <NdiStatusLine id={id} compact={compact} />
      <NdiTrouble id={id} />
    </div>
  )
}

/** The one-line state of an output: off, starting, sending and so on. */
export function NdiStatusLine({ id, compact = false }: { id: NdiOutputId; compact?: boolean }) {
  const { cfg, feed } = useNdiOutput(id)
  const { on, unknown, error, busy } = feed
  const stopping = !cfg.enabled && busy
  return (
    <p
      role="status"
      className={cn(
        "flex min-w-0 items-center gap-2 font-semibold text-text",
        compact ? "text-compact" : "text-sm",
      )}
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
        onChange={(e) => setOutput(id, { sourceName: e.target.value })}
      />
    </Field>
  )
}

/** Picture size, frame rate and background. */
export function NdiPictureFields({ id }: { id: NdiOutputId }) {
  const { cfg, setOutput, locked } = useNdiOutput(id)
  return (
    <>
      <Field id={`ndi-${id}-size`} label="Picture size">
        <Choice
          id={`ndi-${id}-size`}
          value={cfg.resolution}
          options={SIZES}
          disabled={locked}
          onChange={(resolution) => setOutput(id, { resolution })}
        />
      </Field>
      <Field id={`ndi-${id}-rate`} label="Frame rate">
        <Choice
          id={`ndi-${id}-rate`}
          value={cfg.frameRate}
          options={RATES}
          disabled={locked}
          onChange={(frameRate) => setOutput(id, { frameRate })}
        />
      </Field>
      <Field id={`ndi-${id}-background`} label="Background">
        <Choice
          id={`ndi-${id}-background`}
          value={cfg.alphaMode}
          options={BACKGROUNDS}
          disabled={locked}
          onChange={(alphaMode) => setOutput(id, { alphaMode })}
        />
      </Field>
    </>
  )
}

function OutputCard({ id, title, detail }: { id: NdiOutputId; title: string; detail: string }) {
  const { cfg, toggle } = useNdiOutput(id)
  return (
    <Card aria-labelledby={`ndi-${id}-title`}>
      <CardHead
        id={`ndi-${id}-title`}
        title={title}
        detail={detail}
        aside={
          <Switch
            aria-label={`Send ${title} as an NDI source`}
            checked={cfg.enabled}
            onCheckedChange={toggle}
          />
        }
      />
      <NdiStatus id={id} />
      <div className="grid grid-cols-2 gap-4 short:gap-x-3 short:gap-y-2.5">
        <NdiNameField id={id} />
        <NdiPictureFields id={id} />
      </div>
    </Card>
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

export function NdiSection() {
  return (
    <div className="[container-type:inline-size] flex flex-col gap-4 [container-name:ndi] short:gap-3">
      <p className="text-sm text-text-2">
        Send Hark's screens onto the network as NDI sources for OBS, vMix and other video software.
      </p>
      {/* Side by side when there is room, so both fit without a scrollbar. */}
      <div className="grid gap-4 short:gap-3 [@container_ndi_(min-width:40rem)]:grid-cols-2">
        <OutputCard
          id="audience"
          title="Audience"
          detail="The verse and lyrics graphics. Choose See-through to key them over camera video."
        />
        <OutputCard
          id="stage"
          title="Stage display"
          detail="The confidence monitor: current, next, the clock and messages."
        />
      </div>
      <p className="text-compact text-text-2">Slides, motion backgrounds and video are not sent.</p>
    </div>
  )
}
