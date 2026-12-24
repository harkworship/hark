/** Layers: what the theme draws, top first. */
import type { BroadcastTheme } from "@/types/broadcast"
import { logoOf, draft, updateOverlay, setLayer, removeOverlay, step } from "../actions"
import { useBroadcastStore } from "@/stores"
import { useThemeUi, themeUi } from "../studio-ui"
import { useMemo } from "react"
import { cn } from "@/lib/utils"
import {
  LockIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  EyeOffIcon,
  EyeIcon,
  LockOpenIcon,
  Trash2Icon,
} from "lucide-react"
import { Tip, Section, Helper } from "../../shell"
import { Button } from "@/components/ui/button"
import { SliderRow } from "../../fields"

// Layers

interface LayerRow {
  id: string
  /** The key in theme.layers. */
  layer: string
  /** What a click on the row picks, or null for a row that can't be picked. */
  sel: string | null
  name: string
  fixed?: boolean
  /** Set on the logo row: true when it sits in front of the words. */
  front?: boolean
  /** A shape or a second picture from an older theme. It can be hidden or removed. */
  extra?: boolean
}

const SHAPE_NAMES = { rect: "Rectangle", ellipse: "Ellipse", line: "Line" } as const

/** Rows for the overlays that are not the logo, top first, numbered when names repeat. */
function extraRows(t: BroadcastTheme, logoId: string | null): { row: LayerRow; front: boolean }[] {
  const others = (t.overlays ?? []).filter((o) => o.id !== logoId)
  const seen = new Map<string, number>()
  return [...others]
    .sort((a, b) => b.zIndex - a.zIndex)
    .map((o) => {
      const base = o.type === "shape" ? SHAPE_NAMES[o.shape] : "Picture"
      const n = (seen.get(base) ?? 0) + 1
      seen.set(base, n)
      const count = others.filter((x) =>
        x.type === "shape" ? SHAPE_NAMES[x.shape] === base : base === "Picture",
      ).length
      return {
        row: {
          id: o.id,
          layer: o.id,
          sel: null,
          name: count > 1 ? `${base} ${n}` : base,
          extra: true,
        },
        front: o.layer === "front",
      }
    })
}

function layerRows(t: BroadcastTheme, song: boolean): LayerRow[] {
  const logo = logoOf(t)
  const front = logo?.layer !== "behind"
  const logoRow: LayerRow[] = logo
    ? [{ id: "logo", layer: logo.id, sel: "logo", name: "Logo", front }]
    : []
  const extras = extraRows(t, logo?.id ?? null)
  const words: LayerRow[] = [
    ...(t.label
      ? [{ id: "label", layer: "label", sel: "label", name: t.label.text || "Label", fixed: true }]
      : []),
    {
      id: "reference",
      layer: "reference",
      sel: "reference",
      name: song ? "Title" : "Reference",
      fixed: true,
    },
    {
      id: "verse",
      layer: "verse",
      sel: "verse",
      name: song ? "Lyrics" : "Verse text",
      fixed: true,
    },
  ]
  const under: LayerRow[] = [
    { id: "shade", layer: "shade", sel: "shade", name: "Shade" },
    { id: "background", layer: "background", sel: "background", name: "Background" },
  ]
  // Overlays behind the words still sit over the shade, as the output draws them.
  return [
    ...(front ? logoRow : []),
    ...extras.filter((e) => e.front).map((e) => e.row),
    ...words,
    ...(front ? [] : logoRow),
    ...extras.filter((e) => !e.front).map((e) => e.row),
    ...under,
  ]
}

/**
 * What the layer rows show, as a string. A drag moves an overlay or the label
 * without changing it, so the drawer does not render on each pointer move.
 */
function rowsSignature(t: BroadcastTheme): string {
  return JSON.stringify([
    (t.overlays ?? []).map((o) => [
      o.id,
      o.type,
      o.type === "shape" ? o.shape : (o.role ?? ""),
      o.layer,
      o.zIndex,
    ]),
    t.label ? t.label.text : null,
  ])
}

const ROW_BUTTON = "size-9 text-text-2"

/** The pressed button goes with its row or its hidden layer, so focus moves to the row at `i`. */
function refocusRow(i: number): void {
  requestAnimationFrame(() => {
    const row = document.querySelectorAll('ul[aria-label="Layers"] > li')[i]
    // WebKit draws no ring for a move from code after a click, unless asked to.
    row?.querySelector("button")?.focus({ focusVisible: true })
  })
}

export function LayersDrawer() {
  const signature = useBroadcastStore((s) => (s.draftTheme ? rowsSignature(s.draftTheme) : null))
  const states = useBroadcastStore((s) => s.draftTheme?.layers)
  const logoOpacity = useBroadcastStore((s) => logoOf(s.draftTheme)?.opacity ?? null)
  const sel = useThemeUi((s) => s.sel)
  const song = useThemeUi((s) => s.mode === "song")
  const rows = useMemo(() => {
    const t = draft()
    return signature && t ? layerRows(t, song) : []
  }, [signature, song])
  if (!signature) return null
  const logoRow = rows.find((r) => r.id === "logo")
  const hidden = rows.filter((r) => states?.[r.layer]?.hidden)
  return (
    <>
      <p className="text-compact text-text-2">
        Top sits in front. The logo can go in front of the words or behind them.
      </p>
      <ul className="mt-3 flex flex-col gap-1.5" aria-label="Layers">
        {rows.map((r, i) => {
          const state = states?.[r.layer] ?? {}
          const on = r.sel !== null && sel === r.sel
          const moveLabel = r.front ? "Move behind the words" : "Move in front of the words"
          return (
            <li
              key={r.id}
              className={cn(
                "flex h-14 items-center gap-1 rounded-md bg-control pr-1 pl-1",
                on && "ring-2 ring-chalk",
                state.hidden && "opacity-60",
              )}
            >
              {r.sel !== null ? (
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => themeUi.set({ sel: r.sel })}
                  className="flex h-12 min-w-0 flex-1 items-center rounded-sm px-3 text-left text-[14px] text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
                >
                  <span className="truncate">{r.name}</span>
                  {state.locked && (
                    <LockIcon className="ml-2 size-3.5 text-text-3" aria-label="Locked" />
                  )}
                </button>
              ) : (
                <span className="flex h-12 min-w-0 flex-1 items-center px-3 text-[14px] text-text">
                  <span className="truncate">{r.name}</span>
                </span>
              )}
              {r.id === "logo" && (
                <Tip label={moveLabel}>
                  <Button
                    type="button"
                    aria-label={moveLabel}
                    onClick={() => updateOverlay(r.layer, { layer: r.front ? "behind" : "front" })}
                    variant="ghost"
                    size="icon"
                    className={ROW_BUTTON}
                  >
                    {r.front ? (
                      <ArrowDownIcon className="size-4" />
                    ) : (
                      <ArrowUpIcon className="size-4" />
                    )}
                  </Button>
                </Tip>
              )}
              <Tip label={state.hidden ? `Show ${r.name}` : `Hide ${r.name}`}>
                <Button
                  type="button"
                  aria-label={state.hidden ? `Show ${r.name}` : `Hide ${r.name}`}
                  onClick={() => setLayer(r.layer, { hidden: !state.hidden })}
                  variant="ghost"
                  size="icon"
                  className={ROW_BUTTON}
                >
                  {state.hidden ? (
                    <EyeOffIcon className="size-4" />
                  ) : (
                    <EyeIcon className="size-4" />
                  )}
                </Button>
              </Tip>
              {!r.extra && (
                <Tip label={state.locked ? `Unlock ${r.name}` : `Lock ${r.name}`}>
                  <Button
                    type="button"
                    aria-label={state.locked ? `Unlock ${r.name}` : `Lock ${r.name}`}
                    aria-pressed={!!state.locked}
                    onClick={() => setLayer(r.layer, { locked: !state.locked })}
                    variant="ghost"
                    size="icon"
                    className={ROW_BUTTON}
                  >
                    {state.locked ? (
                      <LockIcon className="size-4" />
                    ) : (
                      <LockOpenIcon className="size-4" />
                    )}
                  </Button>
                </Tip>
              )}
              {(r.id === "logo" || r.extra) && (
                <Tip label={`Remove ${r.id === "logo" ? "logo" : r.name}`}>
                  <Button
                    type="button"
                    aria-label={`Remove ${r.id === "logo" ? "logo" : r.name}`}
                    onClick={() => {
                      removeOverlay(r.layer)
                      refocusRow(i)
                    }}
                    variant="ghost"
                    size="icon"
                    className={ROW_BUTTON}
                  >
                    <Trash2Icon className="size-4" />
                  </Button>
                </Tip>
              )}
            </li>
          )
        })}
      </ul>
      <div className="mt-4 rounded-md border border-hairline px-3 py-2.5">
        {song ? (
          <>
            <p className="text-[14px] font-semibold text-text">
              Lyrics and Title come from the hymn
            </p>
            <p className="text-compact text-text-2">
              Each slide fills these from the hymnal. They can be hidden, not removed.
            </p>
          </>
        ) : (
          <>
            <p className="text-[14px] font-semibold text-text">
              Verse text and Reference fill in live
            </p>
            <p className="text-compact text-text-2">
              Hark fills these as it hears. They can be hidden, not removed.
            </p>
          </>
        )}
      </div>
      {logoRow && logoOpacity !== null && (
        <SliderRow
          label="Logo see-through"
          value={Math.round((1 - logoOpacity) * 100)}
          min={0}
          max={90}
          unit="%"
          onStart={step}
          onChange={(v) => updateOverlay(logoRow.layer, { opacity: 1 - v / 100 }, false)}
        />
      )}
      {hidden.length > 0 && (
        <Section title="Hidden layers">
          <div className="flex flex-wrap gap-2">
            {hidden.map((r) => (
              <Button
                key={r.id}
                variant="secondary"
                size="sm"
                onClick={() => {
                  setLayer(r.layer, { hidden: false })
                  refocusRow(rows.indexOf(r))
                }}
              >
                <EyeIcon />
                Show {r.name}
              </Button>
            ))}
          </div>
          <Helper>Hidden layers stay off the screen.</Helper>
        </Section>
      )}
    </>
  )
}
