import { TriangleAlertIcon } from "lucide-react"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"
import { useSettingsStore } from "@/stores/settings-store"
import { Card, FieldLabel, SectionHead, SwitchRow } from "./parts"

/** The slider's range. Below 35% Hark would show almost anything it half heard. */
const LOWEST = 35
const RECOMMENDED = 80

export function DetectionSection() {
  const add = useSettingsStore((s) => s.addHeardToSchedule)
  const setAdd = useSettingsStore((s) => s.setAddHeardToSchedule)
  const auto = useSettingsStore((s) => s.autoTake)
  const setAuto = useSettingsStore((s) => s.setAutoTake)
  const cooldown = useSettingsStore((s) => s.cooldownMs)

  return (
    <>
      <SectionHead
        title="Verse detection"
        intro="Hark listens for Bible verses in the sermon. Choose how much it does on its own."
      />
      <Card>
        <SwitchRow
          id="add-heard"
          title="Add heard verses to the schedule"
          detail="Verses Hark is sure of join the schedule as it hears them."
        >
          <Switch id="add-heard" checked={add} onCheckedChange={setAdd} />
        </SwitchRow>
      </Card>
      <Card>
        <SwitchRow
          id="auto-take"
          title="Show heard verses on screen automatically"
          detail={
            <div className="mt-1 flex flex-col gap-1">
              <p
                className={cn(
                  "flex items-start gap-2 font-medium",
                  auto ? "text-warning" : "text-text-2",
                )}
              >
                <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
                When on, heard verses go on the room's screens without your approval.
              </p>
              <p className="pl-6">
                Hark waits {cooldown / 1000} seconds between changes so the screen doesn't flicker.
              </p>
            </div>
          }
        >
          <Switch id="auto-take" checked={auto} onCheckedChange={setAuto} />
        </SwitchRow>
      </Card>
      <Card>
        <Threshold />
      </Card>
    </>
  )
}

function Threshold() {
  const threshold = useSettingsStore((s) => s.confidenceThreshold)
  const setThreshold = useSettingsStore((s) => s.setConfidenceThreshold)
  const percent = Math.round(threshold * 100)
  // Where the recommended mark sits along the track.
  const mark = ((RECOMMENDED - LOWEST) / (100 - LOWEST)) * 100

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between text-[13px]">
        <FieldLabel id="threshold-label" className="text-sm font-semibold text-text">
          How sure Hark must be that it heard a verse
        </FieldLabel>
        <span className="font-medium text-text tabular-nums">{percent}%</span>
      </div>
      <div className="relative">
        <span
          aria-hidden
          className="absolute top-1/2 h-7 w-px -translate-y-1/2 bg-text-3"
          style={{ left: `${mark}%` }}
        />
        <Slider
          aria-labelledby="threshold-label"
          min={LOWEST}
          max={100}
          step={1}
          value={[percent]}
          onValueChange={([v]) => setThreshold(v / 100)}
        />
      </div>
      <div className="relative flex justify-between text-[13px] text-text-2">
        <span>More verses</span>
        <span className="absolute -translate-x-1/2" style={{ left: `${mark}%` }}>
          Recommended
        </span>
        <span>Fewer, surer</span>
      </div>
      <p className="text-[13px] text-text-2">
        Lower it if Hark misses verses. Raise it if Hark hears verses that weren't read.
      </p>
    </div>
  )
}
