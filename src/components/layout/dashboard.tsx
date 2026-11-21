import { DeskView } from "@/components/desks/desk-view"
import { FirstLaunch } from "@/components/shell/first-launch"
import { TopBar } from "@/components/shell/top-bar"
import { Tour } from "@/components/shell/tour"

/**
 * The main window: the top bar, which never moves, over the desk you are on.
 * First launch setup and the tour sit over both when they are showing.
 */
export function Dashboard() {
  return (
    <div className="fixed inset-0 grid grid-rows-[64px_minmax(0,1fr)] overflow-hidden bg-canvas">
      <TopBar />
      <DeskView />
      <FirstLaunch />
      <Tour />
    </div>
  )
}
