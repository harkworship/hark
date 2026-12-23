import { lazy, Suspense, useState } from "react"
import { tourOffer, useSetup } from "@/engine/first-launch"
import { useSetupCovers } from "@/engine/setup-covers"
import { useSettingsStore } from "@/stores/settings-store"

const Setup = lazy(() =>
  import("@/components/shell/first-launch").then((m) => ({ default: m.FirstLaunch })),
)

/**
 * First launch setup and the tour offer after it. Most launches need neither,
 * so their code loads only when one is due, as with the Studio in lazy.tsx.
 * While it loads, a plain cover keeps the desk out of sight, as the screens
 * will. It is modal as they are, so the app's shortcuts stay quiet under it.
 */
export function FirstLaunch() {
  const covering = useSetupCovers()
  const done = useSettingsStore((s) => s.setupDone)
  const offered = useSettingsStore((s) => s.tourOffered)
  const finished = useSetup((s) => s.finished)
  const open = covering || tourOffer(done, offered, finished)
  const [wanted, setWanted] = useState(open)
  if (open && !wanted) setWanted(true)
  if (!wanted) return null
  return (
    <Suspense fallback={covering ? <Cover /> : null}>
      <Setup />
    </Suspense>
  )
}

function Cover() {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Setup"
      aria-busy="true"
      data-slot="first-launch-cover"
      className="absolute inset-0 z-50 bg-canvas"
    />
  )
}
