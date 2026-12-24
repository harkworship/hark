import type { SlideGradient } from "@/types/presentation"
import { useBroadcastStore } from "@/stores"
import { Chip, Helper, Section, SidePanel } from "../../shell"
import { ColourPicker } from "../../colour-picker"
import { GradientEditor } from "../../gradient-editor"
import { gradientFrom, withStops } from "../../gradient"
import { themeUi } from "../studio-ui"
import {
  colourEdit,
  draft,
  editorGradient,
  pictureWord,
  setBackground,
  setBackgroundGradient,
  themeColours,
} from "../actions"

/** A plain colour or a gradient you can edit, for the background. */
export function ColourPanel() {
  const bg = useBroadcastStore((s) => s.draftTheme?.background)
  if (!bg) return null
  const gradient =
    bg.type === "gradient" && bg.gradient ? withStops(editorGradient(bg.gradient), bg.color) : null
  const picture = bg.type === "image" || bg.type === "video"
  return (
    <SidePanel title="Background" onClose={themeUi.closePanel}>
      <div className="mb-1 flex gap-2" role="group" aria-label="Fill">
        <Chip
          on={bg.type === "solid"}
          onClick={() => {
            if (bg.type !== "solid")
              setBackground({ type: "solid", color: gradient?.stops[0]!.color ?? bg.color })
          }}
        >
          Solid
        </Chip>
        <Chip
          on={!!gradient}
          onClick={() => {
            if (!gradient) setBackgroundGradient(gradientFrom(bg.color))
          }}
        >
          Gradient
        </Chip>
      </div>
      {(picture || bg.type === "transparent") && (
        <Helper>
          {picture
            ? `A colour or gradient takes the place of the ${pictureWord(draft())}. Undo puts it back.`
            : "A colour or gradient covers the camera. Undo puts it back."}
        </Helper>
      )}
      {gradient ? (
        <GradientEditor
          value={gradient}
          onChange={colourEdit<SlideGradient>((g) => setBackgroundGradient(g, false))}
          documentColours={themeColours(draft())}
        />
      ) : (
        <Section title="Colour">
          <ColourPicker
            value={bg.color}
            onChange={colourEdit((color) => setBackground({ type: "solid", color }, false))}
            documentColours={themeColours(draft())}
          />
        </Section>
      )}
    </SidePanel>
  )
}
