import { useSaid } from "@/desks/said"

/** A hidden status line for desk changes. */
export function Said() {
  return (
    <p role="status" className="sr-only">
      {useSaid()}
    </p>
  )
}
