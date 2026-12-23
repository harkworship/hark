/** How the Hark Cloud cards name a church and a person's role in it. */
import type { CloudRole } from "@/stores/cloud-store"

/** What a church is called when its owner has not named it. */
export const UNNAMED = "Your church"

/** The role as the card says it. A role this version doesn't know goes unsaid. */
export function roleWord(role: CloudRole): string | null {
  return role === "other" ? null : role
}
