import { DeskView } from "@/components/desks/desk-view"
import { Overlay } from "@/components/overlay"
import { FirstLaunch } from "@/components/shell/first-launch-gate"
import { TopBar } from "@/components/shell/top-bar"
import { Tour } from "@/components/shell/tour"
import { useSetupCovers } from "@/engine/setup-covers"
import { tour, useTour } from "@/engine/tour"

const useTouring = () => useTour((s) => s.steps !== null)

/**
 * The main window: the top bar, which never moves, over the desk you are on.
 * First launch setup and the tour sit over both when they are showing. Setup
 * covers the whole window, so the top bar and desk are out of reach while it
 * does: nothing behind it is clickable or in the tab order.
 */
export function Dashboard() {
  const covered = useSetupCovers()
  return (
    <div className="fixed inset-0 grid grid-rows-[80px_minmax(0,1fr)] overflow-hidden bg-canvas">
      <div inert={covered} className="contents">
        <TopBar />
        <DeskView />
      </div>
      <FirstLaunch />
      <Overlay name="Tour" useOpen={useTouring} close={() => tour.end()}>
        <Tour />
      </Overlay>
    </div>
  )
}
