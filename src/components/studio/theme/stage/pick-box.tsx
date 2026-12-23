/** The boxes over the words, the reference or title, the label and the logo. */
import { useCallback } from "react"
import { cn } from "@/lib/utils"
import { StudioContextMenu, type MenuSpec } from "../../shell"
import type { Handle } from "../../geometry"
import { chorusOnShow, themeUi, useThemeUi, type ThemeTarget } from "../studio-ui"
import { draft, logoOf, removeLabel, removeOverlay, setLayer, updateOverlay } from "../actions"
import { hits, placeHits } from "./draw"
import { startMove, startLogoResize, onHitKey } from "./pick-box-moves"

const ROLE_NAMES: Record<string, string> = {
  verse: "Verse text",
  reference: "Reference",
  label: "Label",
  logo: "Logo",
}

/** The name of a pick box: the Song designer has verse and chorus text and a title. */
function roleName(id: string, s: ReturnType<typeof themeUi.get>): string {
  if (s.mode === "song" && id === "verse") return chorusOnShow(s) ? "Chorus text" : "Verse text"
  if (s.mode === "song" && id === "reference") return "Title"
  return ROLE_NAMES[id]!
}

type HitId = "verse" | "reference" | "label" | "logo"

function menuFor(id: ThemeTarget): MenuSpec {
  const t = draft()
  if (!t) return []
  const layer = id === "logo" ? (logoOf(t)?.id ?? "logo") : String(id)
  const state = t.layers?.[layer] ?? {}
  const common: MenuSpec = [
    { label: "Hide", onSelect: () => setLayer(layer, { hidden: true }) },
    {
      label: state.locked ? "Unlock" : "Lock",
      onSelect: () => setLayer(layer, { locked: !state.locked }),
    },
  ]
  if (id === "verse" || id === "reference") {
    return [
      { label: "Fonts", onSelect: () => themeUi.set({ sel: id, panel: "fonts" }) },
      { label: "Effects", onSelect: () => themeUi.set({ sel: id, panel: "effects" }) },
      "separator",
      ...common,
    ]
  }
  if (id === "label")
    return [...common, { label: "Remove label", hint: "Del", onSelect: removeLabel }]
  const logo = logoOf(t)
  if (!logo) return common
  return [
    {
      label: "Flip",
      checked: !!logo.flip,
      onSelect: () => updateOverlay(logo.id, { flip: !logo.flip }),
    },
    "separator",
    ...common,
    { label: "Remove logo", hint: "Del", onSelect: () => removeOverlay(logo.id) },
  ]
}

const CORNER_HANDLES: { id: Handle; cls: string }[] = [
  { id: "nw", cls: "-top-1.5 -left-1.5 cursor-nwse-resize" },
  { id: "ne", cls: "-top-1.5 -right-1.5 cursor-nesw-resize" },
  { id: "sw", cls: "-bottom-1.5 -left-1.5 cursor-nesw-resize" },
  { id: "se", cls: "-right-1.5 -bottom-1.5 cursor-nwse-resize" },
]

export function HitBox({ id, k }: { id: HitId; k: number }) {
  const on = useThemeUi((s) => s.sel === id)
  const name = useThemeUi((s) => roleName(id, s))
  const fixed = useThemeUi((s) => s.mode === "song" && id === "reference")
  const previewing = useThemeUi((s) => !!s.trial)
  const ref = useCallback(
    (node: HTMLButtonElement | null) => {
      if (!node) return
      hits.set(id, node)
      placeHits()
      return () => {
        if (hits.get(id) === node) hits.delete(id)
      }
    },
    [id],
  )
  return (
    <StudioContextMenu
      spec={() => menuFor(id)}
      title={name}
      onOpenChange={(o) => themeUi.set({ menuOpen: o })}
    >
      <button
        ref={ref}
        type="button"
        aria-label={name}
        aria-pressed={on}
        disabled={previewing}
        onPointerDown={(e) => startMove(e, id, k)}
        onClick={() => themeUi.set({ sel: id })}
        onKeyDown={(e) => onHitKey(e, id)}
        className={cn(
          "absolute rounded outline-none hover:ring-1 hover:ring-white/50 focus-visible:shadow-focus disabled:pointer-events-none",
          fixed ? "cursor-pointer" : "cursor-move",
          on && "ring-2 ring-chalk hover:ring-chalk",
        )}
        style={{ display: "none" }}
      >
        {on && (
          <span className="absolute -top-8 left-0 rounded-chip bg-chalk px-2 py-0.5 text-compact font-medium whitespace-nowrap text-ink">
            {name}
          </span>
        )}
        {on &&
          id === "logo" &&
          CORNER_HANDLES.map((h) => (
            <span
              key={h.id}
              aria-hidden
              data-handle={h.id}
              onPointerDown={(e) => startLogoResize(e, h.id, k)}
              className={cn("absolute size-3 rounded-full border border-ink bg-chalk", h.cls)}
            />
          ))}
      </button>
    </StudioContextMenu>
  )
}
