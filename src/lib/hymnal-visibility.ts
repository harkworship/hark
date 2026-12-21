import type { HymnalInfo } from "@/types"

/**
 * Hymnals that get their own picker entry. Hymnals turned off in Manage
 * hymnals (`off`, by slug) are left out first. Within a family only the first
 * hymnal still on is kept. The list arrives in the backend's order (`builtin
 * DESC, sortOrder, name`, the same one `get_family_sibling` uses), so the first
 * in the list is the family primary. Hidden members, like the sda-twi language
 * version, stay reachable through the TW/EN/Both switcher on the primary's
 * hymns.
 */
export function visibleHymnals(hymnals: HymnalInfo[], off: readonly string[] = []): HymnalInfo[] {
  const seenFamilies = new Set<string>()
  return hymnals.filter((h) => {
    if (off.includes(h.slug)) return false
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
export function primaryOfFamily(
  hymnals: HymnalInfo[],
  slug: string,
  off: readonly string[] = [],
): string {
  const own = hymnals.find((x) => x.slug === slug)
  if (own?.family == null) return slug
  return visibleHymnals(hymnals, off).find((v) => v.family === own.family)?.slug ?? slug
}

/**
 * The hymnal plain hymn numbers go to: the preferred one while it is on, else
 * the first one still on in its family (numbers match across a family), else
 * the first hymnal still on in list order, else null when every hymnal is off.
 * Detection makes the same choice in Rust (`number_hymnal_on`).
 */
export function numberHymnalOn(
  hymnals: HymnalInfo[],
  preferred: string,
  off: readonly string[],
): string | null {
  if (!off.includes(preferred)) return preferred
  const on = hymnals.filter((h) => !off.includes(h.slug))
  const family = hymnals.find((h) => h.slug === preferred)?.family
  const sibling = family == null ? undefined : on.find((h) => h.family === family)
  return (sibling ?? on[0])?.slug ?? null
}
