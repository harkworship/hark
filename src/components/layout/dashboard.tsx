import { TransportBar } from "@/components/controls/transport-bar"
import { TranscriptPanel } from "@/components/panels/transcript-panel"
import { PreviewPanel } from "@/components/panels/preview-panel"
import { ProgramPanel } from "@/components/panels/program-panel"
import { SchedulePanel } from "@/components/panels/schedule-panel"
import { SlideStrip } from "@/components/panels/slide-strip"
import { SearchPanel } from "@/components/panels/search-panel"
import { DetectionsPanel } from "@/components/panels/detections-panel"

export function Dashboard() {
  return (
    <div
      style={{
        position: "fixed",
        inset: "0px",
        display: "grid",
        gridTemplateRows: "56px minmax(0, 2fr) 96px minmax(0, 3fr)",
        overflow: "hidden",
      }}
      className="bg-background"
    >
      {/* Row 1: Transport Bar */}
      <div className="col-span-4">
        <TransportBar />
      </div>

      {/* Row 2: 4 panels */}
      <div
        className="col-span-4 min-h-0 *:min-h-0"
        style={{
          padding: "12px",
          display: "grid",
          gap: "12px",
          minHeight: 0,
          overflow: "hidden",
          gridTemplateColumns: "320px minmax(0, 1fr) minmax(0, 1fr) 320px",
          gridTemplateRows: "minmax(0, 1fr)",
        }}
      >
        <TranscriptPanel />
        <PreviewPanel />
        <ProgramPanel />
        <SchedulePanel />
      </div>

      {/* Row 3: Slide strip — slides of the active schedule item */}
      <div className="col-span-4 min-h-0 overflow-hidden px-3 pb-3">
        <SlideStrip />
      </div>

      {/* Row 4: Search + Detections (own grid, independent of top row columns) */}
      <div className="col-span-4 grid min-h-0 grid-cols-[2fr_1fr] gap-3 px-3 pb-3">
        <SearchPanel />
        <DetectionsPanel />
      </div>
    </div>
  )
}
