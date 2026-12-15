/**
 * The series kits and the lookups the Builder and the editor use.
 */
import { withArtFixes } from "./art-fixes"
import { collection } from "./collection"
import { collage } from "./collage"
import { engraving } from "./engraving"
import { linocut } from "./linocut"
import { luminist } from "./luminist"
import type { Frame, FrameRole, Kit, KitId } from "./types"

export type * from "./types"

const kits: Record<KitId, Kit> = { linocut, collage, luminist, engraving, ...collection }

export const KITS = Object.fromEntries(
  Object.entries(kits).map(([id, kit]) => [id, withArtFixes(kit)]),
) as Record<KitId, Kit>

export const KIT_IDS: readonly KitId[] = Object.keys(KITS) as KitId[]

export const isKitId = (v: unknown): v is KitId => typeof v === "string" && Object.hasOwn(KITS, v)

export const getKit = (id: KitId): Kit => KITS[id]

/** Every frame of a role, the plain one first. */
export const framesOf = (kit: Kit, role: FrameRole): Frame[] =>
  kit.frames.filter((f) => f.role === role)

export const frameById = (kit: Kit, id: string): Frame | undefined =>
  kit.frames.find((f) => f.id === id)

/**
 * Roles a deck may use. The lower and side thirds are for a camera feed and
 * are not offered to the Builder.
 */
export const DECK_ROLES: readonly FrameRole[] = [
  "title",
  "title-2",
  "notes-bg",
  "blank-bg",
  "point",
  "point-sub",
  "scripture",
  "scripture-long",
  "statement",
  "lyrics",
  "announcement",
  "closing",
]
