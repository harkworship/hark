import { useState } from "react"
import { SearchIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useBroadcastStore } from "@/stores"
import { useBrandStore } from "@/stores/brand-store"
import { useFonts } from "@/hooks/use-fonts"
import { Chip, Helper, Section, SidePanel } from "../../shell"
import { themeUi, useThemeUi } from "../studio-ui"
import { BUNDLED_FONTS, fontKind, type FontInfo } from "../fonts"
import { setRole, type TextRole } from "../actions"
import { useListKeys } from "../../use-list-keys"
import { useSongMode, useVerseName, useVerseText } from "../words"

/** The text role the panel works on: the picked one, or the verse. */
function useRole(): TextRole {
  return useThemeUi((s) => (s.sel === "reference" ? "reference" : "verse"))
}

function RoleSwitch({ role }: { role: TextRole }) {
  const song = useSongMode()
  const verseName = useVerseName()
  return (
    <div className="mb-3 flex gap-2" role="group" aria-label="Text role">
      <Chip on={role === "verse"} onClick={() => themeUi.set({ sel: "verse" })}>
        {verseName}
      </Chip>
      <Chip on={role === "reference"} onClick={() => themeUi.set({ sel: "reference" })}>
        {song ? "Title" : "Reference"}
      </Chip>
    </div>
  )
}

type FontFilter = "all" | "serif" | "sans"

function FontRow({
  family,
  on,
  onPick,
  ...stop
}: {
  family: string
  on: boolean
  onPick: () => void
  tabIndex: number
  onFocus: () => void
}) {
  return (
    <button
      {...stop}
      type="button"
      role="option"
      aria-selected={on}
      onClick={onPick}
      className={cn(
        "flex h-11 w-full items-center rounded-sm px-3 text-left text-[17px] text-text outline-none hover:bg-control-hover focus-visible:shadow-focus",
        on && "bg-chalk text-ink hover:bg-chalk",
      )}
      style={{ fontFamily: `"${family}"` }}
    >
      <span className="truncate">{family}</span>
    </button>
  )
}

/** The most system fonts listed before a search narrows them. */
const SYSTEM_LIMIT = 150

export function FontsPanel() {
  const role = useRole()
  const verseFont = useVerseText()?.fontFamily
  const referenceFont = useBroadcastStore((s) => s.draftTheme?.reference.fontFamily)
  const current = role === "verse" ? verseFont : referenceFont
  const recent = useThemeUi((s) => s.recentFonts)
  const brand = useBrandStore((s) => s.fonts)
  const listed = useFonts()
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<FontFilter>("all")
  const bundledNames = BUNDLED_FONTS.map((f) => f.family)
  // Curated entries with CSS fallbacks can't be drawn by the canvas, so only bare families count.
  const system: FontInfo[] = listed
    .filter((f) => !f.includes(",") && !bundledNames.includes(f))
    .map((family) => ({ family, kind: fontKind(family) }))
  const q = query.trim().toLowerCase()
  const keep = (f: FontInfo) =>
    (!q || f.family.toLowerCase().includes(q)) && (filter === "all" || f.kind === filter)
  const pick = (family: string) => {
    setRole(role, { fontFamily: family })
    const prev = themeUi.get().recentFonts.filter((f) => f !== family)
    themeUi.set({ recentFonts: [family, ...prev].slice(0, 5) })
  }
  const brandFonts = [brand.verse, brand.reference].filter(
    (f, i, all): f is string => !!f && all.indexOf(f) === i,
  )
  const onComputer = system.filter(keep)
  const sections: { title: string; fonts: FontInfo[]; more?: number; action?: React.ReactNode }[] =
    [
      {
        title: "Brand fonts",
        fonts: brandFonts.map((family) => ({ family, kind: fontKind(family) })).filter(keep),
        action: (
          <Button variant="link" size="sm" onClick={() => themeUi.openTab("brand")}>
            Edit
          </Button>
        ),
      },
      {
        title: "Recently used",
        fonts: recent.map((family) => ({ family, kind: fontKind(family) })).filter(keep),
      },
      { title: "In Hark", fonts: BUNDLED_FONTS.filter(keep) },
      {
        title: "On this computer",
        fonts: onComputer.slice(0, SYSTEM_LIMIT),
        more: onComputer.length - SYSTEM_LIMIT,
      },
    ].filter((s) => s.fonts.length > 0)
  // A font can be in two sections, so each row goes by its section too.
  const rows = sections.flatMap((s) => s.fonts.map((f) => ({ ...f, key: s.title + f.family })))
  const keys = useListKeys(
    rows.map((r) => r.key),
    rows.find((r) => r.family === current)?.key,
  )
  return (
    <SidePanel title="Fonts" onClose={themeUi.closePanel}>
      <RoleSwitch role={role} />
      <label className="flex h-10 items-center gap-2 rounded-full bg-inset px-3 focus-within:shadow-focus">
        <SearchIcon className="size-4 text-text-3" aria-hidden />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          {...keys.search}
          // Esc goes on, to close the panel.
          onKeyDown={(e) => {
            keys.search.onKeyDown(e)
            if (e.key !== "Escape") e.stopPropagation()
          }}
          placeholder="Search fonts"
          aria-label="Search fonts"
          className="min-w-0 flex-1 bg-transparent text-[14px] text-text outline-none placeholder:text-text-3"
        />
      </label>
      <div className="mt-3 flex gap-2" role="group" aria-label="Font kind">
        {(
          [
            ["all", "All"],
            ["serif", "Serif"],
            ["sans", "Sans serif"],
          ] as const
        ).map(([id, label]) => (
          <Chip key={id} on={filter === id} onClick={() => setFilter(id)}>
            {label}
          </Chip>
        ))}
      </div>
      <div role="listbox" aria-label="Fonts" {...keys.list}>
        {sections.map((s) => (
          <Section key={s.title} title={s.title} action={s.action}>
            {s.fonts.map((f) => (
              <FontRow
                key={s.title + f.family}
                family={f.family}
                on={f.family === current}
                onPick={() => pick(f.family)}
                {...keys.option(s.title + f.family)}
              />
            ))}
            {!!s.more && s.more > 0 && <Helper>Search to find the other {s.more} fonts.</Helper>}
          </Section>
        ))}
      </div>
      {rows.length === 0 && <Helper>No font matches “{query}”.</Helper>}
    </SidePanel>
  )
}
