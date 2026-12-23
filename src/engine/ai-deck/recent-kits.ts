/**
 * The kits the last few Builder decks used, newest first. Auto passes them to
 * the model so a church that builds every week doesn't get the same kit each
 * time. Kept in this computer's browser storage, so losing it only costs variety.
 */
import { isKitId, type KitId } from "@/lib/kits"

const KEY = "hark.builder.recentKits"
const KEEP = 3

export function recentKits(): KitId[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]")
    return Array.isArray(raw) ? raw.filter(isKitId).slice(0, KEEP) : []
  } catch {
    return []
  }
}

export function rememberKit(kit: KitId): void {
  try {
    const next = [kit, ...recentKits()].slice(0, KEEP)
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Without storage Auto still works; it just can't steer away from repeats.
  }
}
