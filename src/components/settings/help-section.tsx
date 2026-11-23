import { useState } from "react"
import { PlayIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useShortcuts } from "@/lib/hotkeys-live"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { tour, useTourBlocked } from "@/lib/tour"
import licence from "../../../LICENSE?raw"
import ndiNotices from "../../../sdk/ndi/libndi_licenses.txt?raw"
import { NDI_TRADEMARK, NdiSiteLink } from "@/components/broadcast/ndi-credit"
import { Card, CardHead, SectionHead } from "./parts"

export function HelpSection() {
  const shortcuts = useShortcuts()
  return (
    <>
      <SectionHead
        title="Help"
        intro="Take the tour, look up shortcuts, or see where Hark comes from."
      />
      <TourCard />
      <Card>
        <CardHead
          title="Keyboard shortcuts"
          detail="Close Settings and press ? when you're not typing to see these. Change them in Shortcuts. Double-click a Preview item to show it on screen."
        />
        <dl className="grid grid-cols-2 gap-x-8 gap-y-3">
          {shortcuts.map(({ label, keys, also }) => (
            <div key={label} className="flex items-start justify-between gap-4">
              <dt className="text-sm text-text-2">{label}</dt>
              <dd className="flex shrink-0 flex-col items-end gap-1">
                <Keys keys={keys} />
                {also && <Keys keys={also} />}
              </dd>
            </div>
          ))}
        </dl>
      </Card>
      <About />
      <NdiNotice />
    </>
  )
}

/** Settings closes first, so the tour can point at the live screen. */
function TourCard() {
  const blocked = useTourBlocked()
  /** `byKey`: pressed from the keyboard, so the tour's end hands the keys back. */
  const start = (byKey: boolean) => {
    useSettingsDialogStore.getState().closeSettings()
    // Wait a frame for the dialog to let go of focus, then focus goes back to
    // the Settings button when the tour ends.
    requestAnimationFrame(() =>
      tour.start(document.querySelector<HTMLElement>('[data-tour="settings"]'), byKey),
    )
  }
  return (
    <Card>
      <CardHead
        title="Take the tour again"
        detail={`A short walk around the live screen. ${blocked ?? "Six stops, about a minute."}`}
        aside={
          <Button
            variant="outline"
            size="sm"
            disabled={blocked !== null}
            onClick={(e) => start(e.detail === 0)}
          >
            <PlayIcon />
            Start tour
          </Button>
        }
      />
    </Card>
  )
}

function Keys({ keys }: { keys: string }) {
  return (
    <kbd className="rounded-md bg-inset px-2 py-0.5 font-sans text-compact font-semibold text-text ring-1 ring-control-line">
      {keys}
    </kbd>
  )
}

function About() {
  const [open, setOpen] = useState(false)
  return (
    <Card>
      <CardHead
        title={`Hark ${__HARK_VERSION__}`}
        detail="Hark is based on Rhema by openbezal, used under the MIT licence. Thank you to everyone who built it."
        aside={
          <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide the licence" : "Read the licence"}
          </Button>
        }
      />
      {open && (
        <pre className="max-h-56 overflow-y-auto rounded-tile bg-inset p-4 font-mono text-xs whitespace-pre-wrap text-text-2">
          {licence}
        </pre>
      )}
    </Card>
  )
}

/** NDI's SDK license asks for its copyright and notices to go out with the library. */
function NdiNotice() {
  const [open, setOpen] = useState(false)
  return (
    <Card>
      <CardHead
        title="NDI"
        detail={
          <>
            Hark sends its screens over NDI with NDI's own runtime library, copyright Vizrt NDI AB.{" "}
            {NDI_TRADEMARK} Learn more at <NdiSiteLink />.
          </>
        }
        aside={
          <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide the notices" : "Read the notices"}
          </Button>
        }
      />
      {open && (
        <pre className="max-h-56 overflow-y-auto rounded-tile bg-inset p-4 font-mono text-xs whitespace-pre-wrap text-text-2">
          {ndiNotices}
        </pre>
      )}
    </Card>
  )
}
