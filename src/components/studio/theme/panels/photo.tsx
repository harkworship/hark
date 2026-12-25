/** What changes the background's photo or video: Filters and Adjust. */
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useBroadcastStore } from "@/stores"
import { NO_ADJUST } from "@/lib/background-adjust"
import { FILTER_NAMES, filterCss } from "@/lib/element-look"
import { Helper, Section, SidePanel } from "../../shell"
import { SliderRow, SwitchRow } from "../../fields"
import { themeUi, useThemeUi } from "../studio-ui"
import { edit, pictureWord, setAdjust, setFilter, step } from "../actions"

/**
 * Filter presets for the photo or video. They are CSS filters, worked out by
 * hand where the canvas has none, so the stage and the outputs look the same.
 */
export function FiltersPanel() {
  const filter = useBroadcastStore((s) => s.draftTheme?.background.filter ?? null)
  const bg = useBroadcastStore((s) => s.draftTheme?.background)
  const word = useBroadcastStore((s) => pictureWord(s.draftTheme))
  const picture = bg?.type === "image" || bg?.type === "video"
  const photo = bg?.type === "image" ? (bg.image?.url ?? null) : null
  const type = filter?.type ?? "none"
  return (
    <SidePanel title="Filters" onClose={themeUi.closePanel}>
      {!picture ? (
        <Helper>Add a photo or video to the background to use a filter.</Helper>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3" role="group" aria-label="Filter">
            {FILTER_NAMES.map((n) => (
              <button
                key={n.id}
                type="button"
                aria-pressed={type === n.id}
                onClick={() =>
                  setFilter(
                    n.id === "none" ? null : { type: n.id, strength: filter?.strength ?? 100 },
                  )
                }
                className="flex flex-col gap-1.5 rounded-sm text-left outline-none focus-visible:shadow-focus"
              >
                {/* The filter sits inside, or WebKit filters the ring away. */}
                <span
                  aria-hidden
                  className={cn(
                    "block aspect-video overflow-hidden rounded-sm",
                    type === n.id && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
                  )}
                >
                  <span
                    className="block size-full bg-gradient-to-br from-[#3b4a6b] via-[#a9765a] to-[#e8d3a8]"
                    style={{
                      filter: n.id === "none" ? undefined : filterCss(n.id, 100),
                      backgroundImage: photo ? `url("${photo}")` : undefined,
                      backgroundSize: "cover",
                      backgroundPosition: "center",
                    }}
                  />
                </span>
                <span className="text-compact font-medium text-text">{n.label}</span>
              </button>
            ))}
          </div>
          {filter && (
            <SliderRow
              label="Strength"
              value={filter.strength}
              min={0}
              max={100}
              unit="%"
              onStart={step}
              onChange={(strength) => setFilter({ ...filter, strength }, false)}
            />
          )}
          <Helper>The output shows the same filter. Adjust {word} sits on top of it.</Helper>
        </>
      )}
    </SidePanel>
  )
}

export function AdjustPanel() {
  const adjust = useBroadcastStore((s) => s.draftTheme?.background.adjust) ?? NO_ADJUST
  const type = useBroadcastStore((s) => s.draftTheme?.background.type)
  const word = useBroadcastStore((s) => pictureWord(s.draftTheme))
  const compare = useThemeUi((s) => s.compare)
  const picture = type === "image" || type === "video"
  const row = (
    key: keyof typeof NO_ADJUST,
    label: string,
    range: [number, number],
    centre?: number,
  ) => (
    <SliderRow
      key={key}
      label={label}
      value={adjust[key]}
      min={range[0]}
      max={range[1]}
      unit={centre === undefined ? "%" : ""}
      centre={centre}
      onStart={step}
      onChange={(v) => setAdjust({ [key]: v }, false)}
    />
  )
  return (
    <SidePanel title={`Adjust ${word}`} onClose={themeUi.closePanel}>
      {!picture ? (
        <Helper>Add a photo or video to the background to adjust it.</Helper>
      ) : (
        <>
          <p className="text-[14px] text-text-2">
            Soften and darken the {word} so the words stay easy to read.
          </p>
          <Section title="Keep words readable">
            {row("blur", "Blur", [0, 100])}
            {row("darken", "Darken", [0, 90])}
            {row("vignette", "Vignette", [0, 100])}
          </Section>
          <Section
            title={word === "video" ? "Video" : "Photo"}
            action={
              <Button
                variant="link"
                size="sm"
                onClick={() =>
                  edit((t) => ({ ...t, background: { ...t.background, adjust: null } }))
                }
              >
                Reset {word}
              </Button>
            }
          >
            {row("brightness", "Brightness", [-100, 100], 0)}
            {row("contrast", "Contrast", [-100, 100], 0)}
            {row("warmth", "Warmth", [-100, 100], 0)}
          </Section>
          {type === "image" && (
            <SwitchRow
              label="Compare before and after"
              checked={compare}
              onChange={(v) => themeUi.set({ compare: v })}
              helper="Drag the line on the slide to move the split."
            />
          )}
        </>
      )}
    </SidePanel>
  )
}
