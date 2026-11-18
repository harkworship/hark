import { useState } from "react"
import { LevelMeter } from "@/components/ui/level-meter"
import { LiveIndicator } from "@/components/ui/live-indicator"
import { MicIcon, PaletteIcon, CastIcon, SunIcon, MoonIcon, TimerIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { SettingsDialog } from "@/components/settings-dialog"
import { ThemeDesigner } from "@/components/lazy"
import { BroadcastSettings } from "@/components/broadcast/broadcast-settings"
import { CountdownDialog } from "@/components/controls/countdown-dialog"
import { useBroadcastStore } from "@/stores"
import { useTheme } from "@/components/theme-provider"

export function TransportBar() {
  const { theme, setTheme } = useTheme()
  const onAir = useBroadcastStore((s) => s.program !== null)
  const programCountdown = useBroadcastStore((s) => s.programCountdown)
  const [broadcastOpen, setBroadcastOpen] = useState(false)
  const [countdownOpen, setCountdownOpen] = useState(false)

  return (
    <div
      data-slot="transport-bar"
      className="col-span-4 flex h-14 items-center justify-between border-b border-border  bg-card px-3"
    >
      <span className="text-sm font-semibold tracking-tight text-foreground">Hark</span>

      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <MicIcon className="size-3.5 text-muted-foreground" />
          <LevelMeter bars={4} />
        </div>
        <LiveIndicator active={onAir} label={onAir ? "ON AIR" : "OFF AIR"} />
        <Button
          variant="ghost"
          size="icon-sm"
          title={programCountdown ? "Stop the countdown" : "Start a pre-service countdown"}
          className={programCountdown ? "text-amber-500" : undefined}
          onClick={() =>
            programCountdown
              ? useBroadcastStore.getState().stopCountdown()
              : setCountdownOpen(true)
          }
        >
          <TimerIcon className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title="Toggle theme"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
        >
          {theme === "dark" ? (
            <SunIcon className="size-3.5" />
          ) : (
            <MoonIcon className="size-3.5" />
          )}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title="Broadcast Settings"
          onClick={() => setBroadcastOpen(true)}
        >
          <CastIcon className="size-3.5" />
        </Button>
        <BroadcastSettings open={broadcastOpen} onOpenChange={setBroadcastOpen} />
        <Button
          variant="ghost"
          size="icon-sm"
          title="Theme Designer"
          onClick={() => useBroadcastStore.getState().setDesignerOpen(true)}
        >
          <PaletteIcon className="size-3.5" />
        </Button>
        <ThemeDesigner />
        <SettingsDialog />
        <CountdownDialog open={countdownOpen} onOpenChange={setCountdownOpen} />
      </div>
    </div>
  )
}
