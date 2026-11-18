import type { HymnalInfo } from "@/types"

/**
 * Hymnals that get their own picker entry. Within a family only the first
 * hymnal is kept. The list arrives in the backend's order (`builtin DESC,
 * sortOrder, name`, the same one `get_family_sibling` uses), so the first in
 * the list is the family primary. Hidden members, like the sda-twi language
 * version, stay reachable through the TW/EN/Both switcher on the primary's
 * hymns.
 */
export function visibleHymnals(hymnals: HymnalInfo[]): HymnalInfo[] {
  const seenFamilies = new Set<string>()
  return hymnals.filter((h) => {
    if (h.family == null) return true
    if (seenFamilies.has(h.family)) return false
    seenFamilies.add(h.family)
    return true
  })
}

/**
 * Resolve a slug that may be a hidden family member to its family primary.
 * Primaries, hymnals without a family and unknown slugs come back unchanged,
 * so callers can pass any persisted or stale selection through it.
 */
export function primaryOfFamily(hymnals: HymnalInfo[], slug: string): string {
  const own = hymnals.find((x) => x.slug === slug)
  if (own?.family == null) return slug
  return (
    visibleHymnals(hymnals).find((v) => v.family === own.family)?.slug ?? slug
  )
}
