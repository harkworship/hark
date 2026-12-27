import { AlertBand } from "@/components/broadcast/alert-band"
import { STAGE_FIT } from "@/components/ui/stage-preview"
import { fitScreen, type ScreenSize } from "@/lib/screen-geometry"
import { cn } from "@/lib/utils"
import { alertShows, useAlerts } from "@/stores/alert-store"

/** The alert the room sees, over a monitor's picture. Its words stay still here, so it costs nothing. */
export function AlertOver({ size }: { size?: ScreenSize }) {
  const up = useAlerts((s) => (alertShows(s) ? s.up : null))
  if (!up) return null
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <div
        className={cn("relative overflow-hidden", !size && `aspect-video rounded-md ${STAGE_FIT}`)}
        style={size && fitScreen(size)}
      >
        <AlertBand alert={up} />
      </div>
    </div>
  )
}
