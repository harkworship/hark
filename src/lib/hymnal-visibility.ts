import type { HymnalInfo } from "@/types"

/**
 * Hymnals that get their own picker entry. Within a family only the FIRST
 * hymnal survives — the list arrives in the backend's canonical order
 * (`builtin DESC, sortOrder, name`, the same ordering `get_family_sibling`
 * uses), so "first in list" IS the family primary. The hidden members
 * (language versions like sda-twi) stay reachable through the TW/EN/Both
 * switcher of the primary's hymns.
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
 * Resolve a possibly-shadow slug to its family primary. Identity for
 * primaries, family-less hymnals, and slugs not in the list — callers can
 * feed any persisted/stale selection through this safely.
 */
export function primaryOfFamily(hymnals: HymnalInfo[], slug: string): string {
  const own = hymnals.find((x) => x.slug === slug)
  if (own?.family == null) return slug
  return (
    visibleHymnals(hymnals).find((v) => v.family === own.family)?.slug ?? slug
  )
}
