import { cn } from "@/lib/utils"

/** "I Timothy 5:9-10" as the book, then the chapter and verses. */
const PLACE = /^(.+?)( \d[\d:,\s–-]*)$/

/**
 * A verse's name where room is short. The end of the book gives way and the
 * chapter and verse stay whole, since a cut verse number reads as another
 * verse. With `flex-wrap` they go to a second line before the book is cut.
 */
export function Reference({ name, className }: { name: string; className?: string }) {
  const [, book = name, place] = PLACE.exec(name) ?? []
  return (
    <span className={cn("flex min-w-0 gap-x-[0.25em]", className)}>
      <span className="min-w-0 truncate">{book}</span>
      {place && <span className="max-w-full shrink-0 truncate">{place}</span>}
    </span>
  )
}
