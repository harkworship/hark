/** The toolbars for a shape and a video. */
import type { ShapeElement, VideoElement } from "@/types/presentation"
import { FloatingBar, StudioPopover, ToolButton } from "../../shell"
import {
  PaintBucketIcon,
  SlidersHorizontalIcon,
  RepeatIcon,
  VolumeXIcon,
  Volume2Icon,
} from "lucide-react"
import { gradientCss } from "@/lib/slide-style"
import { studioUi } from "../studio-ui"
import { SliderRow } from "../../fields"
import { patchSelected } from "../actions"
import { ColourButton, StrokeButton, Tail } from "./parts"
import { sliderStart, ps } from "./panels-behind"

// Shape

export function ShapeBar({ el }: { el: ShapeElement }) {
  const line = el.shape === "line"
  return (
    <FloatingBar label="Shape tools">
      {!line && (
        <ColourButton
          label="Fill colour"
          icon={PaintBucketIcon}
          colour={el.fill}
          background={
            el.fillType === "gradient" && el.fillGradient ? gradientCss(el.fillGradient) : undefined
          }
          onClick={() => studioUi.openColour("fill")}
        />
      )}
      <StrokeButton
        label={line ? "Line colour" : "Border colour"}
        line={line}
        colour={el.stroke}
        onClick={() => studioUi.openColour("stroke")}
      />
      <StudioPopover
        label={line ? "Line" : "Border and corners"}
        onOpenChange={(menuOpen) => studioUi.set({ menuOpen })}
        trigger={
          <ToolButton
            label={line ? "Line weight" : "Border and corners"}
            icon={SlidersHorizontalIcon}
          >
            {line ? "Weight" : "Border"}
          </ToolButton>
        }
      >
        <SliderRow
          label={line ? "Weight" : "Border width"}
          value={el.strokeWidth}
          min={0}
          max={60}
          unit="px"
          onStart={sliderStart}
          onChange={(strokeWidth) =>
            patchSelected((e) => (e.type === "shape" ? { strokeWidth } : null), false)
          }
        />
        {el.shape === "rect" && (
          <SliderRow
            label="Corner rounding"
            value={el.radius}
            min={0}
            max={Math.round(Math.min(el.w, el.h) / 2)}
            unit="px"
            onStart={sliderStart}
            onChange={(radius) =>
              patchSelected((e) => (e.type === "shape" ? { radius } : null), false)
            }
          />
        )}
      </StudioPopover>
      <Tail />
    </FloatingBar>
  )
}

// Video

export function VideoBar({ el }: { el: VideoElement }) {
  return (
    <FloatingBar label="Video tools">
      <ToolButton
        label="Loop"
        tip={el.loop ? "Plays on repeat" : "Plays once"}
        icon={RepeatIcon}
        pressed={el.loop}
        onClick={() => ps().updateElement(el.id, { loop: !el.loop })}
      >
        Loop
      </ToolButton>
      <ToolButton
        label="Sound"
        tip={el.mute ? "Sound off" : "Sound on"}
        icon={el.mute ? VolumeXIcon : Volume2Icon}
        pressed={!el.mute}
        onClick={() => ps().updateElement(el.id, { mute: !el.mute })}
      >
        Sound
      </ToolButton>
      <Tail />
    </FloatingBar>
  )
}
