import { DeskView } from "@/components/desks/desk-view"
import { TopBar } from "@/components/shell/top-bar"

/** The main window: the top bar, which never moves, over the desk you are on. */
export function Dashboard() {
  return (
    <div className="fixed inset-0 grid grid-rows-[64px_minmax(0,1fr)] overflow-hidden bg-canvas">
      <TopBar />
      <DeskView />
    </div>
  )
}
