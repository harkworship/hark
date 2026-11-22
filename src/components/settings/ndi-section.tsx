import { TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { applyNdiOutput, readNdiFeed } from "@/lib/ndi-lifecycle"
import { cn } from "@/lib/utils"
import { useNdiFeeds, useNdiStore, type NdiOutputId } from "@/stores/ndi-store"
import type { NdiAlphaMode, NdiFrameRate, NdiResolution } from "@/types/ndi"
import { Card, CardHead, Choice, Field } from "./parts"

const SIZES: [NdiResolution, string][] = [
  ["r720p", "HD (720p)"],
  ["r1080p", "Full HD (1080p)"],
  ["r4k", "4K (2160p)"],
]
const RATES: [NdiFrameRate, string][] = [
  ["fps24", "24 fps"],
  ["fps30", "30 fps"],
  ["fps60", "60 fps"],
]
const BACKGROUNDS: [NdiAlphaMode, string][] = [
  ["noneOpaque", "Solid"],
  ["straightAlpha", "See-through"],
  ["premultipliedAlpha", "See-through (premultiplied)"],
]

/**
 * One NDI source. Everything shown here comes from the stores: the switch is
 * what the operator asked for, and `useNdiFeeds` is what the backend said
 * when the last start or stop replied.
 */
function OutputCard({ id, title, detail }: { id: NdiOutputId; title: string; detail: string }) {
  const cfg = useNdiStore((s) => s[id])
  const setOutput = useNdiStore((s) => s.setOutput)
  const { on, unknown, error, failed, busy } = useNdiFeeds((s) => s[id])
  // The profile is locked while live, while Hark can't tell whether the feed
  // is off, and while a start or stop is out. Change it while off, then turn on.
  const locked = cfg.enabled || on || unknown || busy
  const toggle = (enabled: boolean) => {
    setOutput(id, { enabled })
    void applyNdiOutput(id)
  }
  const stopping = !cfg.enabled && busy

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
      <p role="status" className="flex items-center gap-2.5 text-sm font-semibold text-text">
        <span
          aria-hidden
          className={cn(
            "size-2 rounded-full",
            on ? "bg-action" : unknown || error ? "bg-warning" : "bg-text-3",
          )}
        />
        {unknown
          ? "May still be on"
          : stopping
            ? "Stopping"
            : on
              ? `Sending as "${cfg.sourceName}"`
              : cfg.enabled && busy
                ? "Starting"
                : "Off"}
      </p>
      {error && (
        <p className="flex items-start gap-2 text-compact font-medium text-warning">
          <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
          {failed === "stop" ? "Didn't stop" : on ? "Didn't restart" : "Didn't start"}: {error}
        </p>
      )}
      {unknown && <UnknownFeed id={id} />}
      <div className="grid grid-cols-2 gap-4 short:gap-x-3 short:gap-y-2.5">
        <Field id={`ndi-${id}-name`} label="Source name">
          <Input
            id={`ndi-${id}-name`}
            value={cfg.sourceName}
            disabled={locked}
            onChange={(e) => setOutput(id, { sourceName: e.target.value })}
          />
        </Field>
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
