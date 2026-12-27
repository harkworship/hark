import type { AlertLook } from "@/lib/alert"
import { AlertBand } from "./alert-band"

/** A small screen with an alert over it, in the church's colours. */
export function AlertThumb({ look }: { look: AlertLook }) {
  const alert = { words: "Car 21", look: { ...look, size: 220 }, passMs: null, start: 0 }
  return (
    <span
      aria-hidden
      className="pointer-events-none relative block aspect-[11/6] w-24 shrink-0 overflow-hidden rounded-md border border-hairline bg-[#050508]"
    >
      <AlertBand alert={alert} />
    </span>
  )
}
