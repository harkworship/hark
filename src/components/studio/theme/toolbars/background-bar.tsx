import {
  MoveIcon,
  PaletteIcon,
  RefreshCwIcon,
  WandSparklesIcon,
  SlidersHorizontalIcon,
  SplitIcon,
} from "lucide-react"
import { useBroadcastStore } from "@/stores"
import { FloatingBar, StudioMenu, ToolButton } from "../../shell"
import { themeUi, useThemeUi } from "../studio-ui"
import { edit, editorGradient, pickPhoto, setFocus, setPhoto, themeGradientCss } from "../actions"
import { menuOpen } from "../drawers/menu"
import { ICON_WHEN_NARROW } from "./folds"
import { Words, LayerMenu } from "./parts"

/** What the background colour button shows: the gradient, the colour, or nothing for a photo. */
function useBackgroundFill(): string | null {
  return useBroadcastStore((s) => {
    const bg = s.draftTheme?.background
    if (!bg) return null
    if (bg.type === "gradient" && bg.gradient) return themeGradientCss(editorGradient(bg.gradient))
    return bg.type === "solid" ? bg.color : null
  })
}

export function BackgroundBar() {
  const type = useBroadcastStore((s) => s.draftTheme?.background.type)
  const fill = useBackgroundFill()
  const panel = useThemeUi((s) => s.panel)
  const compare = useThemeUi((s) => s.compare)
  const picture = type === "image" || type === "video"
  return (
    <FloatingBar label="Background tools">
      <ToolButton
        label="Background colour"
        tip="Colour or gradient"
        pressed={panel === "colour"}
        onClick={() => themeUi.togglePanel("colour")}
      >
        {fill ? (
          <span
            aria-hidden
            className="size-5 rounded-full border border-control-line"
            style={{ background: fill }}
          />
        ) : (
          <PaletteIcon className="size-[18px]" aria-hidden />
        )}
      </ToolButton>
      <ToolButton
        label={type === "image" ? "Replace photo" : "Add a photo"}
        icon={RefreshCwIcon}
        className={ICON_WHEN_NARROW}
        onClick={async () => {
          const src = await pickPhoto()
          if (src) setPhoto(src)
        }}
      >
        <Words>{type === "image" ? "Replace" : "Add a photo"}</Words>
      </ToolButton>
      <ToolButton
        label="Filters"
        icon={WandSparklesIcon}
        tip={picture ? "Filters" : "Filters work on a photo or video"}
        disabled={!picture}
        pressed={panel === "filters"}
        onClick={() => themeUi.togglePanel("filters")}
        className={ICON_WHEN_NARROW}
      >
        <Words>Filters</Words>
      </ToolButton>
      <ToolButton
        label="Adjust"
        icon={SlidersHorizontalIcon}
        tip={picture ? "Adjust photo" : "Adjust works on a photo or video"}
        disabled={!picture}
        pressed={panel === "adjust"}
        onClick={() => themeUi.togglePanel("adjust")}
        className={ICON_WHEN_NARROW}
      >
        <Words>Adjust</Words>
      </ToolButton>
      <StudioMenu
        onOpenChange={menuOpen}
        trigger={
          <ToolButton
            label="Position"
            tip={picture ? "Photo position" : "Position works on a photo or video"}
            icon={MoveIcon}
            disabled={!picture}
          />
        }
        spec={[
          {
            label: "Move the photo",
            hint: "Double-click",
            onSelect: () => themeUi.set({ movePhoto: true, panel: null, compare: false }),
          },
          { label: "Centre the photo", onSelect: () => setFocus(null) },
        ]}
      />
      <ToolButton
        label="Compare"
        icon={SplitIcon}
        tip={type === "image" ? "Before and after" : "Compare works on a photo"}
        disabled={type !== "image"}
        pressed={compare}
        onClick={() => themeUi.set({ compare: !compare })}
        className={ICON_WHEN_NARROW}
      >
        <Words>Compare</Words>
        {compare && (
          <span
            aria-hidden
            className="size-1.5 rounded-full bg-action @max-[1200px]/stage:hidden"
          />
        )}
      </ToolButton>
      <LayerMenu
        layer="background"
        extra={
          type === "image"
            ? [
                {
                  label: "Remove photo",
                  hint: "Del",
                  onSelect: () =>
                    edit((t) => ({
                      ...t,
                      background: {
                        ...t.background,
                        type: "solid",
                        image: null,
                        adjust: null,
                        filter: null,
                        focus: null,
                      },
                    })),
                },
              ]
            : []
        }
      />
    </FloatingBar>
  )
}
