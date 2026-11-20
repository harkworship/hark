import { useRef, useState } from "react"
import { CastIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { applyNdiOutput, readNdiFeed } from "@/lib/ndi-lifecycle"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { useUiStore } from "@/stores/ui-store"
import type { NdiAlphaMode, NdiFrameRate, NdiResolution } from "@/types/ndi"
import { cn } from "@/lib/utils"
import { Card, CardHead, FieldLabel, SectionHead } from "./parts"

const SIZES: [NdiResolution, string][] = [
  ["r720p", "HD (720p)"],
  ["r1080p", "Full HD (1080p)"],
  ["r4k", "4K (2160p)"],
]

const RATES: [NdiFrameRate, string][] = [
  ["fps24", "24 frames per second"],
  ["fps30", "30 frames per second"],
  ["fps60", "60 frames per second"],
]

const BACKGROUNDS: [NdiAlphaMode, string][] = [
  ["straightAlpha", "See-through"],
  ["premultipliedAlpha", "See-through (premultiplied)"],
  ["noneOpaque", "Solid"],
]

/** The main picture as an NDI source. The feed itself starts and stops in Screens. */
export function VideoSection() {
  const feed = useNdiStore((s) => s.audience)
  const setOutput = useNdiStore((s) => s.setOutput)
  // What the backend reported, not the switch: a start can fail.
  const { on, unknown, error, busy } = useNdiFeeds((s) => s.audience)
  // Changes reach a feed only when it starts, so they lock while one runs,
  // even one a failed stop left on or one Hark can't tell is off, and while
  // a start or stop is out.
  const locked = feed.enabled || on || unknown || busy
  // The switch in Screens is off, but the feed still runs or a start or stop
  // has not replied yet.
  const stopping = !feed.enabled && (on || busy)
  // Every request and read has replied, and the feed runs with its switch
  // off: a stop failed, or a read found it still on.
  const stuck = on && !feed.enabled && !busy
  // A retry's button stays in place while it runs, so focus stays on it.
  // Once the feed is known to be off the button goes, and focus moves on to
  // Open Screens, unless it was moved somewhere else meanwhile. When a read
  // finds the feed still on, Read again goes and focus moves to the stop.
  const [retrying, setRetrying] = useState<"stop" | "read" | null>(null)
  const openScreens = useRef<HTMLButtonElement>(null)
  const stopButton = useRef<HTMLButtonElement>(null)
  const retry = (kind: "stop" | "read", button: HTMLElement) => {
    if (retrying) return
    setRetrying(kind)
    if (kind === "stop") setOutput("audience", { enabled: false })
    const done = kind === "stop" ? applyNdiOutput("audience") : readNdiFeed("audience")
    void done.finally(() => {
      setRetrying(null)
      const now = useNdiFeeds.getState().audience
      const settled = !now.unknown && !(now.on && !useNdiStore.getState().audience.enabled)
      // Focus is still on the button, or went nowhere when its row went away.
      const active = document.activeElement
      const held =
        active === button ||
        (!button.isConnected &&
          (active === document.body || active?.getAttribute("role") === "dialog"))
      if (!held) return
      if (settled) openScreens.current?.focus()
      else if (!button.isConnected) stopButton.current?.focus()
    })
  }

  return (
    <>
      <SectionHead
        title="Video feed"
        intro="Send Hark's picture to other video software on your network."
      />
      <Card>
        <div className="flex flex-col gap-1">
          <p role="status" className="flex items-center gap-2.5 text-sm font-semibold text-text">
            <span
              aria-hidden
              className={cn(
                "size-2 rounded-full",
                on ? "bg-action" : unknown ? "bg-warning" : "bg-text-3",
              )}
            />
            {unknown
              ? "Video feed may still be on"
              : !feed.enabled && busy
                ? "Video feed is stopping"
                : on
                  ? "Video feed is on"
                  : "Video feed is off"}
          </p>
          {error ? (
            <p className="flex items-start gap-2 text-[13px] font-medium text-warning">
              <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
              {feed.enabled
                ? on
                  ? "The feed didn't restart"
                  : "The feed didn't start"
                : "The feed didn't stop"}
              : {error}
            </p>
          ) : (
            <p className="text-[13px] text-text-2">
              {unknown
                ? "Hark couldn't read whether the feed is sending."
                : on
                  ? `OBS and vMix can add the NDI source "${feed.sourceName}".`
                  : feed.enabled
                    ? "Starting the feed…"
                    : `When on, add the NDI source "${feed.sourceName}" in OBS or vMix.`}
            </p>
          )}
        </div>
      </Card>
      <Card>
        <CardHead title="Picture" />
        <div className="grid grid-cols-3 gap-4">
          <Field id="feed-size" label="Picture size">
            <Choice
              id="feed-size"
              value={feed.resolution}
              options={SIZES}
              disabled={locked}
              onChange={(resolution) => setOutput("audience", { resolution })}
            />
          </Field>
          <Field id="feed-rate" label="Frame rate">
            <Choice
              id="feed-rate"
              value={feed.frameRate}
              options={RATES}
              disabled={locked}
              onChange={(frameRate) => setOutput("audience", { frameRate })}
            />
          </Field>
          <Field id="feed-background" label="Background">
            <Choice
              id="feed-background"
              value={feed.alphaMode}
              options={BACKGROUNDS}
              disabled={locked}
              onChange={(alphaMode) => setOutput("audience", { alphaMode })}
            />
          </Field>
        </div>
        <p className="text-[13px] text-text-2">
          See-through places verses over camera video in OBS or vMix.
        </p>
        {unknown ? (
          <div className="flex items-center gap-4">
            <p className="text-[13px] text-text-2">
              These settings stay locked until Hark knows the feed is off. Read it again, or stop
              it.
            </p>
            <Button
              key="read"
              variant="outline"
              aria-disabled={retrying !== null}
              className="aria-disabled:opacity-40"
              onClick={(e) => retry("read", e.currentTarget)}
            >
              Read again
            </Button>
            {/* Keyed like the stuck row's stop, so a failed stop keeps focus on it. */}
            <Button
              key="stop"
              ref={stopButton}
              variant="outline"
              aria-disabled={retrying !== null}
              className="aria-disabled:opacity-40"
              onClick={(e) => retry("stop", e.currentTarget)}
            >
              Stop feed
            </Button>
          </div>
        ) : stuck || retrying === "stop" ? (
          <div className="flex items-center gap-4">
            <p className="text-[13px] text-text-2">
              {retrying
                ? "These settings stay locked until the feed has stopped."
                : "These settings lock while the feed is on. The feed is still running, so stop it again."}
            </p>
            <Button
              key="stop"
              ref={stopButton}
              variant="outline"
              aria-disabled={retrying !== null}
              className="aria-disabled:opacity-40"
              onClick={(e) => retry("stop", e.currentTarget)}
            >
              Try stopping again
            </Button>
          </div>
        ) : (
          locked && (
            <p className="text-[13px] text-text-2">
              {stopping
                ? "These settings stay locked until the feed has stopped."
                : "These settings lock while the feed is switched on in Screens. To change them, switch it off there."}
            </p>
          )
        )}
        <div className="flex items-center gap-4">
          <Button
            ref={openScreens}
            onClick={() => {
              useSettingsDialogStore.getState().closeSettings()
              useUiStore.getState().openScreens("ndi")
            }}
          >
            <CastIcon />
            Open Screens
          </Button>
          <span className="text-[13px] text-text-2">
            {stopping
              ? "Or turn the feed back on in Screens."
              : locked
                ? "Turn the feed off or on in Screens."
                : "Next, turn the feed on in Screens."}
          </span>
        </div>
      </Card>
    </>
  )
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {children}
    </div>
  )
}

function Choice<T extends string>({
  id,
  value,
  options,
  disabled,
  onChange,
}: {
  id: string
  value: T
  options: [T, string][]
  disabled: boolean
  onChange: (value: T) => void
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as T)} disabled={disabled}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        {options.map(([v, label]) => (
          <SelectItem key={v} value={v}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
