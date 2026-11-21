import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useNdiFeeds, useNdiStore, type NdiOutputId } from "@/stores/ndi-store"
import { applyNdiOutput, readNdiFeed } from "@/lib/ndi-lifecycle"
import { getNdiStatus, NDI_OUTPUT_IDS, type NdiStatus } from "@/lib/ndi-status"
import type { NdiAlphaMode, NdiFrameRate, NdiResolution } from "@/types/ndi"

const RES_OPTS: { value: NdiResolution; label: string }[] = [
  { value: "r720p", label: "720p" },
  { value: "r1080p", label: "1080p" },
  { value: "r4k", label: "4K" },
]
const FPS_OPTS: { value: NdiFrameRate; label: string }[] = [
  { value: "fps24", label: "24 fps" },
  { value: "fps30", label: "30 fps" },
  { value: "fps60", label: "60 fps" },
]
const ALPHA_OPTS: { value: NdiAlphaMode; label: string }[] = [
  { value: "noneOpaque", label: "Opaque" },
  { value: "straightAlpha", label: "Straight alpha" },
  { value: "premultipliedAlpha", label: "Premultiplied" },
]

function ConfigSelect<T extends string>({
  label,
  value,
  opts,
  disabled,
  onChange,
}: {
  label: string
  value: T
  opts: { value: T; label: string }[]
  disabled?: boolean
  onChange: (v: T) => void
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[0.625rem] tracking-wider text-muted-foreground uppercase">
        {label}
      </span>
      <Select value={value} onValueChange={(v) => onChange(v as T)} disabled={disabled}>
        <SelectTrigger className="h-7 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {opts.map((o) => (
            <SelectItem key={o.value} value={o.value} className="text-xs">
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  )
}

function OutputCard({ id, title, subtitle }: { id: NdiOutputId; title: string; subtitle: string }) {
  const cfg = useNdiStore((s) => s[id])
  const setOutput = useNdiStore((s) => s.setOutput)
  const [status, setStatus] = useState<NdiStatus | null>(null)

  // Poll the session status. Rust owns it.
  useEffect(() => {
    let cancelled = false
    const tick = async () => {
      const s = await getNdiStatus(NDI_OUTPUT_IDS[id])
      if (!cancelled) setStatus(s)
    }
    void tick()
    const t = setInterval(tick, 2000)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [id])

  // What the backend last reported, not the switch: a failed stop can leave
  // the feed running.
  const { on, unknown, busy } = useNdiFeeds((s) => s[id])
  // The profile is locked while live, while Hark can't tell whether the feed
  // is off, and while a start or stop is out. Change it while off, then enable.
  const locked = cfg.enabled || on || unknown || busy
  const onToggle = (enabled: boolean) => {
    setOutput(id, { enabled })
    void applyNdiOutput(id)
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div
            className={`size-2 rounded-full ${status?.active ? "animate-pulse bg-text-2" : "bg-muted-foreground/30"}`}
          />
          <div>
            <p className="text-sm font-medium">{title}</p>
            <p className="text-[0.625rem] text-muted-foreground">{subtitle}</p>
          </div>
        </div>
        <Switch checked={cfg.enabled} onCheckedChange={onToggle} />
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-[0.625rem] tracking-wider text-muted-foreground uppercase">
          Source name
        </span>
        <Input
          value={cfg.sourceName}
          disabled={locked}
          onChange={(e) => setOutput(id, { sourceName: e.target.value })}
          className="h-7 text-xs"
        />
      </label>

      <div className="grid grid-cols-3 gap-2">
        <ConfigSelect
          label="Resolution"
          value={cfg.resolution}
          opts={RES_OPTS}
          disabled={locked}
          onChange={(v) => setOutput(id, { resolution: v })}
        />
        <ConfigSelect
          label="Frame rate"
          value={cfg.frameRate}
          opts={FPS_OPTS}
          disabled={locked}
          onChange={(v) => setOutput(id, { frameRate: v })}
        />
        <ConfigSelect
          label="Alpha"
          value={cfg.alphaMode}
          opts={ALPHA_OPTS}
          disabled={locked}
          onChange={(v) => setOutput(id, { alphaMode: v })}
        />
      </div>

      {unknown && <UnknownFeed id={id} />}
      <p className="text-[0.625rem] text-muted-foreground">
        {status?.active
          ? `Live · ${status.width}×${status.height} @ ${status.fps} fps`
          : "Idle. Turn on to broadcast as an NDI source."}
      </p>
    </div>
  )
}

/**
 * Hark couldn't read whether this feed runs, so it may still be on. Read it
 * again, or stop it without starting a new feed first.
 */
function UnknownFeed({ id }: { id: NdiOutputId }) {
  const busy = useNdiFeeds((s) => s[id].busy)
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-xs font-medium text-warning">Hark can't tell if this feed is off.</p>
      <Button
        size="sm"
        variant="outline"
        aria-disabled={busy}
        className="aria-disabled:opacity-40"
        onClick={() => !busy && void readNdiFeed(id)}
      >
        Read again
      </Button>
      <Button
        size="sm"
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
    <div className="flex flex-col gap-4">
      <p className="text-xs text-muted-foreground">
        Send Hark onto the network as NDI sources for OBS, vMix, Resolume, and other switchers. The
        Audience output streams the verse and lyrics graphics. For a clean key and fill over a
        camera, use a <strong>transparent</strong> theme background and{" "}
        <strong>straight-alpha</strong> mode.
      </p>

      <OutputCard
        id="audience"
        title="Audience"
        subtitle="Verse / lyrics graphics (alpha key/fill)"
      />

      <OutputCard
        id="stage"
        title="Stage Display"
        subtitle="Confidence monitor with current, next, clock and message"
      />

      <div className="rounded-lg border border-dashed border-border p-3">
        <p className="text-[0.625rem] leading-relaxed text-muted-foreground">
          Full-program capture (slides, motion backgrounds, video) arrives in a later phase. The
          Audience source carries the verse/lyrics canvas while a verse is live; the Stage source
          mirrors the stage display text.
        </p>
      </div>
    </div>
  )
}
