import { XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { removeAlert } from "@/engine/alert"
import type { AlertUp } from "@/lib/alert"
import { useAriaKeys, useKeyLabel } from "@/lib/hotkeys-live"
import { useAlerts } from "@/stores/alert-store"
import { useTimeLeft } from "./use-time-left"

function TimeLeft({ alert }: { alert: AlertUp }) {
  return (
    <span
      data-tick
      className="text-compact font-medium text-text-2 tabular-nums @max-[340px]/panel-header:hidden piece-strip:hidden"
    >
      {useTimeLeft(alert)}
    </span>
  )
}

/** Takes the alert off the room's screen. It is there only while one is up, and `brief` is for the island's row. */
export function RemoveAlert({ brief = false }: { brief?: boolean }) {
  const up = useAlerts((s) => s.up)
  const keys = useAriaKeys("removeAlert")
  const label = useKeyLabel("removeAlert")
  if (!up) return null
  return (
    <Button
      variant="secondary"
      size="sm"
      aria-keyshortcuts={keys}
      title={`Remove alert (${label})`}
      className={
        brief
          ? "group-data-[brief]/row:size-8 group-data-[brief]/row:p-0 group-data-[brief]/row:has-[>svg:first-child]:pl-0"
          : "piece-narrow:size-8 piece-narrow:p-0 piece-narrow:has-[>svg:first-child]:pl-0 piece-mini:size-8 piece-mini:p-0 piece-mini:has-[>svg:first-child]:pl-0"
      }
      onClick={removeAlert}
    >
      <XIcon
        className={
          brief
            ? "hidden group-data-[brief]/row:block"
            : "hidden piece-narrow:block piece-mini:block"
        }
      />
      <span
        className={
          brief ? "group-data-[brief]/row:sr-only" : "piece-narrow:sr-only piece-mini:sr-only"
        }
      >
        Remove alert
      </span>
      {!brief && <TimeLeft key={up.id} alert={up} />}
      {!brief && label && (
        <Kbd className="h-5 bg-inset px-1.5 @max-[400px]/panel-header:hidden piece-strip:hidden">
          {label}
        </Kbd>
      )}
    </Button>
  )
}
