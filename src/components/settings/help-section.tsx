import { useState } from "react"
import { Button } from "@/components/ui/button"
import { SHORTCUTS } from "@/lib/keys"
import licence from "../../../LICENSE?raw"
import { Card, CardHead, SectionHead } from "./parts"

export function HelpSection() {
  return (
    <>
      <SectionHead title="Help" intro="Look up shortcuts, or see where Hark comes from." />
      <Card>
        <CardHead
          title="Keyboard shortcuts"
          detail="Close Settings and press ? when you're not typing to see these. Double-click a Preview item to show it on screen."
        />
        <dl className="grid grid-cols-2 gap-x-8 gap-y-3">
          {SHORTCUTS.map(({ label, keys, also }) => (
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
    </>
  )
}

function Keys({ keys }: { keys: string }) {
  return (
    <kbd className="rounded-md bg-inset px-2 py-0.5 font-sans text-[13px] font-semibold text-text ring-1 ring-control-line">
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
