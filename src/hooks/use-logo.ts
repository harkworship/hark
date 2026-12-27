import { logoItem, type LogoItem } from "@/engine/logo"
import type { Logo } from "@/lib/logo"
import { useMediaStore } from "@/stores/media-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"

/** The logo and its Library item. Null when none is chosen, or its item has left the Library. */
export function useLogo(): { logo: Logo; item: LogoItem } | null {
  const logo = useSettingsStore((s) => s.logo)
  const deck = usePresentationStore(() => logoItem(logo)?.deck)
  const media = useMediaStore(() => logoItem(logo)?.media)
  if (!logo) return null
  if (deck) return { logo, item: { deck } }
  return media ? { logo, item: { media } } : null
}
