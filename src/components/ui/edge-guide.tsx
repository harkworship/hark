import { EDGE_INSET } from "@/lib/screen-geometry"

/** Operator overlay only. The inset is also a snap target in Slides. */
export function EdgeGuide() {
  return (
    <div
      aria-hidden
      data-testid="edge-guide"
      className="pointer-events-none absolute border border-dashed border-white/75 shadow-[0_0_0_1px_#0006,inset_0_0_0_1px_#0006]"
      style={{ inset: `${EDGE_INSET * 100}%` }}
    />
  )
}
