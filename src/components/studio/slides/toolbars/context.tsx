/** The toolbar for what is selected. */
import { useSelected, useThemeMode } from "../hooks"
import { useStudioUi, studioUi } from "../studio-ui"
import type { ReactNode } from "react"
import type { SlideElement } from "@/types/presentation"
import type { MenuSpec } from "../../shell"
import { alignItems } from "../menus"
import { act } from "../actions"
import { KEY } from "../../keys"
import { FloatingBar, BarDivider, StudioMenu, ToolButton } from "../../shell"
import {
  ChevronDownIcon,
  UngroupIcon,
  GroupIcon,
  LockOpenIcon,
  LockIcon,
  PaintBucketIcon,
  ImageIcon,
  TypeIcon,
  BlendIcon,
} from "lucide-react"
import { usePresentationStore } from "@/stores/presentation-store"
import { screenShape, SCREEN_SHAPES } from "@/lib/screen-geometry"
import { CropBar, ImageBar } from "./image-bar"
import { TextBar } from "./text-bar"
import { ShapeBar, VideoBar } from "./shape-bar"
import { ICON_WHEN_NARROW, Words, Folds, PanelButton, MoreButton } from "./parts"
import { ANIMATE, ps } from "./panels-behind"

export function ContextToolbar() {
  const sel = useSelected()
  const crop = useStudioUi((s) => s.crop)
  const editing = useStudioUi((s) => s.editingTextId)

  const first = sel[0]
  let bar: ReactNode
  if (crop) bar = <CropBar />
  else if (!first) bar = <SlideBar />
  else if (sel.length > 1) bar = <MultiBar sel={sel} />
  else if (first.locked) bar = <LockedBar />
  else if (first.type === "text") bar = <TextBar el={first} editing={editing === first.id} />
  else if (first.type === "image") bar = <ImageBar el={first} />
  else if (first.type === "shape") bar = <ShapeBar el={first} />
  else if (first.type === "video") bar = <VideoBar el={first} />
  else bar = <SlideBar />

  return (
    <div
      className="pointer-events-none flex justify-center"
      // While typing, toolbar clicks must not take the caret out of the text.
      onMouseDownCapture={(e) => {
        const t = e.target as HTMLElement
        if (studioUi.get().editingTextId && t.tagName !== "INPUT") e.preventDefault()
      }}
    >
      {bar}
    </div>
  )
}

// Several items

function MultiBar({ sel }: { sel: SlideElement[] }) {
  const grouped = sel.some((e) => e.groupId)
  const allLocked = sel.every((e) => e.locked)
  const alignSpec: MenuSpec = [
    ...alignItems(false),
    "separator",
    { label: "Align to slide", items: alignItems(true) },
  ]
  const distSpec: MenuSpec = [
    { label: "Space evenly across", onSelect: () => act.distribute("x"), disabled: sel.length < 3 },
    { label: "Space evenly down", onSelect: () => act.distribute("y"), disabled: sel.length < 3 },
  ]
  const menu = (o: boolean) => studioUi.set({ menuOpen: o })
  return (
    <FloatingBar label="Selection tools">
      <span className="px-3 text-[14px] font-medium text-text-2">{sel.length} selected</span>
      <BarDivider />
      <StudioMenu
        spec={alignSpec}
        title="Line up with each other"
        onOpenChange={menu}
        trigger={
          <ToolButton label="Align">
            Align <ChevronDownIcon className="size-4 text-text-3" aria-hidden />
          </ToolButton>
        }
      />
      <StudioMenu
        spec={distSpec}
        title={sel.length < 3 ? "Pick three or more items" : undefined}
        onOpenChange={menu}
        trigger={
          <ToolButton label="Distribute">
            Distribute <ChevronDownIcon className="size-4 text-text-3" aria-hidden />
          </ToolButton>
        }
      />
      {grouped ? (
        <ToolButton
          label="Ungroup"
          tip={`Ungroup  ${KEY.ungroup}`}
          icon={UngroupIcon}
          className={ICON_WHEN_NARROW}
          onClick={act.ungroup}
        >
          <Words>Ungroup</Words>
        </ToolButton>
      ) : (
        <ToolButton
          label="Group"
          tip={`Group  ${KEY.group}`}
          icon={GroupIcon}
          className={ICON_WHEN_NARROW}
          onClick={act.group}
        >
          <Words>Group</Words>
        </ToolButton>
      )}
      <ToolButton
        label={allLocked ? "Unlock" : "Lock"}
        tip={`${allLocked ? "Unlock" : "Lock"}  ${KEY.lock}`}
        icon={allLocked ? LockOpenIcon : LockIcon}
        className={ICON_WHEN_NARROW}
        onClick={act.lock}
      >
        <Words>{allLocked ? "Unlock" : "Lock"}</Words>
      </ToolButton>
      <Folds>
        <PanelButton {...ANIMATE} />
      </Folds>
      <MoreButton fold={[ANIMATE]} />
    </FloatingBar>
  )
}

function LockedBar() {
  return (
    <FloatingBar label="Locked item">
      <span className="flex items-center gap-2 px-3 text-[14px] text-text-2">
        <LockIcon className="size-4" aria-hidden />
        Locked
      </span>
      <ToolButton label="Unlock" tip={`Unlock  ${KEY.lock}`} icon={LockOpenIcon} onClick={act.lock}>
        Unlock
      </ToolButton>
      <MoreButton />
    </FloatingBar>
  )
}

// Nothing selected

const SHAPE_NAMES: Record<string, string> = {
  "16:9": "Widescreen",
  "4:3": "Standard",
  "5:4": "Tall standard",
  "1:1": "Square",
}

function SlideBar() {
  const masterMode = usePresentationStore((s) => s.masterMode)
  const deckSize = usePresentationStore((s) => s.draft?.size)
  const themeMode = useThemeMode()
  const currentShape = deckSize ? screenShape({ width: deckSize.w, height: deckSize.h }) : "16:9"
  const shapeSpec: MenuSpec = SCREEN_SHAPES.map((s) => ({
    label: `${s.label} · ${SHAPE_NAMES[s.label] ?? ""}`,
    hint: s.hint,
    checked: deckSize !== undefined && deckSize.w === s.size.width && deckSize.h === s.size.height,
    onSelect: () => ps().setDeckSize({ w: s.size.width, h: s.size.height }),
  }))

  return (
    <FloatingBar label={masterMode ? "Master tools" : "Slide tools"}>
      <ToolButton
        label="Background colour"
        icon={PaintBucketIcon}
        className={ICON_WHEN_NARROW}
        onClick={() => studioUi.openColour("background")}
      >
        <Words>Background</Words>
      </ToolButton>
      <ToolButton
        label="More backgrounds"
        tip="Colours, gradients, photos and video loops"
        icon={ImageIcon}
        className={ICON_WHEN_NARROW}
        onClick={() => studioUi.openTab("background")}
      >
        <Words>More backgrounds</Words>
      </ToolButton>
      {!themeMode && (
        <>
          <BarDivider />
          <StudioMenu
            spec={shapeSpec}
            title="Slide shape"
            onOpenChange={(menuOpen) => studioUi.set({ menuOpen })}
            trigger={
              <ToolButton label={`Slide shape: ${currentShape}`} tip="Change slide shape">
                <span className="tabular-nums">{currentShape}</span>
                <ChevronDownIcon className="size-4 text-text-3" aria-hidden />
              </ToolButton>
            }
          />
        </>
      )}
      {themeMode && (
        <>
          <BarDivider />
          <PanelButton
            panel="defaults"
            label="Default styles"
            icon={TypeIcon}
            className={ICON_WHEN_NARROW}
          >
            <Words>Default styles</Words>
          </PanelButton>
        </>
      )}
      {(!masterMode || themeMode) && (
        <>
          <BarDivider />
          <PanelButton
            panel="transition"
            label="Transition"
            icon={BlendIcon}
            className={ICON_WHEN_NARROW}
          >
            <Words>Transition</Words>
          </PanelButton>
        </>
      )}
    </FloatingBar>
  )
}
