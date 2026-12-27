import type { ComponentProps } from "react"
import { whenOpened } from "@/components/load-later"
import { Overlay } from "@/components/overlay"
import { useUiStore } from "@/stores/ui-store"

const Setup = whenOpened(() => import("./broadcast-settings").then((m) => m.BroadcastSettings))

export function BroadcastSettings(props: ComponentProps<typeof Setup>) {
  return <Setup {...props} />
}

const useAlertOpen = () => useUiStore((s) => s.alertOpen)
const AlertDialog = whenOpened(() => import("./alert-window").then((m) => m.AlertWindow))

export function AlertWindow() {
  const open = useAlertOpen()
  return (
    <Overlay name="Alert the room" useOpen={useAlertOpen} close={useUiStore.getState().closeAlert}>
      <AlertDialog open={open} />
    </Overlay>
  )
}
