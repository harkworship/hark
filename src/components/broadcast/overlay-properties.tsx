import { useRef } from "react"
import {
  ChevronsUpIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  ChevronsDownIcon,
  Trash2Icon,
  ImageIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Slider } from "@/components/ui/slider"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ColorPickerWithOpacity } from "@/components/ui/color-picker"
import { Field, ShadowControls, GradientEditor } from "@/components/ui/style-controls"
import { defaultGradient } from "@/lib/slide-style"
import { useBroadcastStore, selectedOverlayId } from "@/stores/broadcast-store"
import type { ThemeShapeOverlay, ThemeImageOverlay } from "@/types/broadcast"

function num(v: string, fallback: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

/** Properties for the selected shape or image overlay. */
export function OverlayProperties() {
  const draftTheme = useBroadcastStore((s) => s.draftTheme)
  const selectedElement = useBroadcastStore((s) => s.selectedElement)
  const id = selectedOverlayId(selectedElement)
  const overlay = draftTheme?.overlays?.find((o) => o.id === id)
  if (!overlay) return null

  const store = useBroadcastStore.getState()
  const set = (patch: Partial<ThemeShapeOverlay> | Partial<ThemeImageOverlay>) =>
    store.updateOverlay(overlay.id, patch)

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-1">
        <Button
          variant="outline"
          size="icon-xs"
          title="To front"
          onClick={() => store.reorderOverlay(overlay.id, "front")}
        >
          <ChevronsUpIcon className="size-3.5" />
        </Button>
        <Button
          variant="outline"
          size="icon-xs"
          title="Forward"
          onClick={() => store.reorderOverlay(overlay.id, "forward")}
        >
          <ChevronUpIcon className="size-3.5" />
        </Button>
        <Button
          variant="outline"
          size="icon-xs"
          title="Backward"
          onClick={() => store.reorderOverlay(overlay.id, "backward")}
        >
          <ChevronDownIcon className="size-3.5" />
        </Button>
        <Button
          variant="outline"
          size="icon-xs"
          title="To back"
          onClick={() => store.reorderOverlay(overlay.id, "back")}
        >
          <ChevronsDownIcon className="size-3.5" />
        </Button>
        <div className="flex-1" />
        <Button
          variant="outline"
          size="icon-xs"
          title="Delete"
          onClick={() => store.deleteOverlay(overlay.id)}
        >
          <Trash2Icon className="size-3.5" />
        </Button>
      </div>

      <Field label="Layer (vs. the verse text)">
        <div className="flex gap-1">
          <Button
            variant={overlay.layer === "behind" ? "secondary" : "outline"}
            size="sm"
            className="h-7 flex-1 text-xs"
            onClick={() => set({ layer: "behind" })}
          >
            Behind text
          </Button>
          <Button
            variant={overlay.layer === "front" ? "secondary" : "outline"}
            size="sm"
            className="h-7 flex-1 text-xs"
            onClick={() => set({ layer: "front" })}
          >
            In front
          </Button>
        </div>
      </Field>

      <div className="grid grid-cols-2 gap-2">
        <Field label="X">
          <Input
            type="number"
            className="h-7 text-xs"
            value={Math.round(overlay.x)}
            onChange={(e) => set({ x: num(e.target.value, overlay.x) })}
          />
        </Field>
        <Field label="Y">
          <Input
            type="number"
            className="h-7 text-xs"
            value={Math.round(overlay.y)}
            onChange={(e) => set({ y: num(e.target.value, overlay.y) })}
          />
        </Field>
        {/* An ellipse with a negative size throws and blacks the frame. */}
        <Field label="W">
          <Input
            type="number"
            min={0}
            className="h-7 text-xs"
            value={Math.round(overlay.w)}
            onChange={(e) => set({ w: Math.max(0, num(e.target.value, overlay.w)) })}
          />
        </Field>
        <Field label="H">
          <Input
            type="number"
            min={0}
            className="h-7 text-xs"
            value={Math.round(overlay.h)}
            onChange={(e) => set({ h: Math.max(0, num(e.target.value, overlay.h)) })}
          />
        </Field>
      </div>
      <Field label={`Rotation ${Math.round(overlay.rotation)}°`}>
        <Slider
          min={0}
          max={360}
          step={1}
          value={[overlay.rotation]}
          onValueChange={([v]) => set({ rotation: v })}
        />
      </Field>
      <Field label={`Opacity ${Math.round(overlay.opacity * 100)}%`}>
        <Slider
          min={0}
          max={100}
          step={1}
          value={[overlay.opacity * 100]}
          onValueChange={([v]) => set({ opacity: v / 100 })}
        />
      </Field>

      {overlay.type === "shape" ? (
        <ShapeOverlayProps o={overlay} />
      ) : (
        <ImageOverlayProps o={overlay} />
      )}
    </div>
  )
}

function ShapeOverlayProps({ o }: { o: ThemeShapeOverlay }) {
  const set = (patch: Partial<ThemeShapeOverlay>) =>
    useBroadcastStore.getState().updateOverlay(o.id, patch)
  const isLine = o.shape === "line"
  return (
    <>
      {!isLine && (
        <>
          <Field label="Fill">
            <Select
              value={o.fillType ?? "solid"}
              onValueChange={(v) =>
                v === "gradient"
                  ? set({ fillType: "gradient", fillGradient: o.fillGradient ?? defaultGradient() })
                  : set({ fillType: "solid" })
              }
            >
              <SelectTrigger className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="solid" className="text-xs">
                  Solid
                </SelectItem>
                <SelectItem value="gradient" className="text-xs">
                  Gradient
                </SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {(o.fillType ?? "solid") === "gradient" ? (
            <GradientEditor
              value={o.fillGradient ?? defaultGradient()}
              onChange={(g) => set({ fillGradient: g })}
            />
          ) : (
            <ColorPickerWithOpacity value={o.fill} onChange={(v) => set({ fill: v })} />
          )}
        </>
      )}
      <Field label={isLine ? "Line color" : "Stroke"}>
        <ColorPickerWithOpacity value={o.stroke} onChange={(v) => set({ stroke: v })} />
      </Field>
      <Field label={`${isLine ? "Thickness" : "Stroke width"} ${o.strokeWidth}`}>
        <Slider
          min={0}
          max={80}
          step={1}
          value={[o.strokeWidth]}
          onValueChange={([v]) => set({ strokeWidth: v })}
        />
      </Field>
      {o.shape === "rect" && (
        <Field label={`Corner radius ${o.radius}`}>
          <Slider
            min={0}
            max={400}
            step={1}
            value={[o.radius]}
            onValueChange={([v]) => set({ radius: v })}
          />
        </Field>
      )}
      {isLine && (
        <Field label="Line cap">
          <Select
            value={o.lineCap ?? "round"}
            onValueChange={(v) => set({ lineCap: v as ThemeShapeOverlay["lineCap"] })}
          >
            <SelectTrigger className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="round" className="text-xs">
                Round
              </SelectItem>
              <SelectItem value="butt" className="text-xs">
                Flat
              </SelectItem>
              <SelectItem value="square" className="text-xs">
                Square
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
      )}
      <ShadowControls shadow={o.shadow ?? null} onChange={(s) => set({ shadow: s })} />
    </>
  )
}

function ImageOverlayProps({ o }: { o: ThemeImageOverlay }) {
  const set = (patch: Partial<ThemeImageOverlay>) =>
    useBroadcastStore.getState().updateOverlay(o.id, patch)
  const fileRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <Field label="Fit">
        <Select value={o.fit} onValueChange={(v) => set({ fit: v as ThemeImageOverlay["fit"] })}>
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="contain" className="text-xs">
              Contain
            </SelectItem>
            <SelectItem value="cover" className="text-xs">
              Cover
            </SelectItem>
            <SelectItem value="stretch" className="text-xs">
              Stretch
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Button
        variant="outline"
        size="sm"
        className="h-7 gap-1.5 text-xs"
        onClick={() => fileRef.current?.click()}
      >
        <ImageIcon className="size-3.5" /> Replace image
      </Button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (!file) return
          const reader = new FileReader()
          reader.onload = () => set({ src: String(reader.result) })
          reader.readAsDataURL(file)
          e.target.value = ""
        }}
      />
    </>
  )
}
