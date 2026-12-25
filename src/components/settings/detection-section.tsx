import { TriangleAlertIcon } from "lucide-react"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { COOLDOWN_MS } from "@/engine/detection"
import { cn } from "@/lib/utils"
import { useSettingsStore } from "@/stores/settings-store"
import { Card, FieldLabel, SectionHead, SwitchRow } from "./parts"

/**
 * A verse read out scores 90% or more, and Hark only acts on what reaches 80%,
 * so the slider starts at 80, which is also the recommended setting.
 */
const LOWEST = 80

export function DetectionSection() {
  const add = useSettingsStore((s) => s.addHeardToSchedule)
  const setAdd = useSettingsStore((s) => s.setAddHeardToSchedule)
  const auto = useSettingsStore((s) => s.autoTake)
  const setAuto = useSettingsStore((s) => s.setAutoTake)

  return (
    <>
      <SectionHead
        title="Verse detection"
        intro="Hark listens for Bible verses and hymns in the sermon. Choose how much it does on its own."
      />
      <Card>
        <SwitchRow
          id="add-heard"
          title="Add heard verses and hymns to the schedule"
          detail="Verses and hymns Hark is sure of join the schedule as it hears them."
        >
          <Switch id="add-heard" checked={add} onCheckedChange={setAdd} />
        </SwitchRow>
      </Card>
      <Card>
        <SwitchRow
          id="auto-take"
          title="Show heard verses and hymns on screen automatically"
          detail={
            <div className="mt-1 flex flex-col gap-1">
              <p
                id="auto-take-warning"
                className={cn(
                  "flex items-start gap-2 font-medium",
                  auto ? "text-warning" : "text-text-2",
                )}
              >
                <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
                When on, heard verses and hymns go on the room's screens without your approval.
              </p>
              <p className="pl-6">
                Hark waits {COOLDOWN_MS / 1000} seconds between changes so the screen doesn't
                flicker. A verse read in order goes up when the wait ends. Anything else heard
                sooner waits for you on the heard card, and so does everything heard while the
                screens are blank.
              </p>
            </div>
          }
        >
          <Switch
            id="auto-take"
            aria-describedby="auto-take-warning"
            checked={auto}
            onCheckedChange={setAuto}
          />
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

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between text-compact">
        <FieldLabel id="threshold-label" className="text-sm font-semibold text-text">
          How sure Hark must be that it heard a verse or hymn
        </FieldLabel>
        <span className="font-medium text-text tabular-nums">{percent}%</span>
      </div>
      <Slider
        aria-labelledby="threshold-label"
        min={LOWEST}
        max={100}
        step={1}
        value={[percent]}
        onValueChange={([v]) => setThreshold(v! / 100)}
      />
      <div className="flex justify-between text-compact text-text-2">
        <span>Recommended</span>
        <span>Fewer, surer</span>
      </div>
      <p className="text-compact text-text-2">
        Raise it if Hark adds or shows verses or hymns nobody mentioned.
      </p>
    </div>
  )
}
