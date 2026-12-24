/** Menu contents for the canvas and the toolbar "More" buttons. */
import {
  AlignCenterHorizontalIcon,
  AlignCenterVerticalIcon,
  AlignEndHorizontalIcon,
  AlignEndVerticalIcon,
  AlignStartHorizontalIcon,
  AlignStartVerticalIcon,
  ArrowDownToLineIcon,
  ArrowUpToLineIcon,
  BringToFrontIcon,
  ClipboardPasteIcon,
  CopyIcon,
  CopyPlusIcon,
  EyeIcon,
  EyeOffIcon,
  GroupIcon,
  LockIcon,
  LockOpenIcon,
  PaintbrushIcon,
  PlusIcon,
  SendToBackIcon,
  ArrowLeftToLineIcon,
  ArrowRightToLineIcon,
  BlendIcon,
  SquareDashedMousePointerIcon,
  Trash2Icon,
  UngroupIcon,
  type LucideIcon,
} from "lucide-react"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { MenuEntry, MenuSpec } from "../shell"
import { KEY } from "../keys"
import type { AlignMode } from "../geometry"
import { act, refocusIfLost, selectedElements } from "./actions"
import { studioUi } from "./studio-ui"
import { slideTitle } from "@/lib/slide-title"
import type { TransitionType } from "@/types/transition"
import { TYPE_OPTIONS } from "@/lib/transition"

const ALIGN: { mode: AlignMode; label: string; icon: LucideIcon }[] = [
  { mode: "left", label: "Left", icon: AlignStartVerticalIcon },
  { mode: "center", label: "Centre", icon: AlignCenterVerticalIcon },
  { mode: "right", label: "Right", icon: AlignEndVerticalIcon },
  { mode: "top", label: "Top", icon: AlignStartHorizontalIcon },
  { mode: "middle", label: "Middle", icon: AlignCenterHorizontalIcon },
  { mode: "bottom", label: "Bottom", icon: AlignEndHorizontalIcon },
]

export function alignItems(toSlide: boolean): MenuEntry[] {
  return ALIGN.map((a) => ({
    label: a.label,
    icon: a.icon,
    onSelect: () => act.align(a.mode, toSlide),
  }))
}

/** The menu for the current selection. */
export function elementMenu(): MenuSpec {
  const sel = selectedElements()
  const many = sel.length > 1
  const locked = sel.length > 0 && sel.every((e) => e.locked)
  const grouped = sel.some((e) => e.groupId)
  const ui = studioUi.get()
  const spec: MenuSpec = [
    { label: "Copy", hint: KEY.copy, icon: CopyIcon, onSelect: act.copy },
    {
      label: "Paste",
      hint: KEY.paste,
      icon: ClipboardPasteIcon,
      onSelect: act.paste,
      disabled: !ui.clipboard,
    },
    { label: "Duplicate", hint: KEY.duplicate, icon: CopyPlusIcon, onSelect: act.duplicate },
    { label: "Delete", hint: KEY.delete, icon: Trash2Icon, onSelect: act.remove, disabled: locked },
    "separator",
    {
      label: "Bring forward",
      hint: KEY.forward,
      icon: BringToFrontIcon,
      onSelect: () => act.stack("forward"),
    },
    {
      label: "Send backward",
      hint: KEY.backward,
      icon: SendToBackIcon,
      onSelect: () => act.stack("backward"),
    },
    { label: "Bring to front", icon: ArrowUpToLineIcon, onSelect: () => act.stack("front") },
    { label: "Send to back", icon: ArrowDownToLineIcon, onSelect: () => act.stack("back") },
    { label: "Align to slide", icon: AlignCenterHorizontalIcon, items: alignItems(true) },
    "separator",
  ]
  if (many && !grouped)
    spec.push({ label: "Group", hint: KEY.group, icon: GroupIcon, onSelect: act.group })
  if (grouped)
    spec.push({ label: "Ungroup", hint: KEY.ungroup, icon: UngroupIcon, onSelect: act.ungroup })
  spec.push(
    locked
      ? { label: "Unlock", hint: KEY.lock, icon: LockOpenIcon, onSelect: act.lock }
      : { label: "Lock", hint: KEY.lock, icon: LockIcon, onSelect: act.lock },
    { label: "Hide", icon: EyeOffIcon, onSelect: () => act.hide() },
    "separator",
    { label: "Copy style", icon: PaintbrushIcon, onSelect: act.copyStyle, disabled: many },
    {
      label: "Paste style",
      icon: PaintbrushIcon,
      onSelect: act.pasteStyle,
      disabled: !ui.copiedStyle,
    },
  )
  return spec
}

/** The menu on an empty part of the slide. */
export function emptyMenu(): MenuSpec {
  const s = usePresentationStore.getState()
  return [
    {
      label: "Paste",
      hint: KEY.paste,
      icon: ClipboardPasteIcon,
      onSelect: act.paste,
      disabled: !studioUi.get().clipboard,
    },
    {
      label: "Select all",
      hint: KEY.selectAll,
      icon: SquareDashedMousePointerIcon,
      onSelect: act.selectAll,
    },
    "separator",
    {
      label: "Add slide after this",
      icon: PlusIcon,
      onSelect: () => s.insertSlide(s.activeSlideId),
      disabled: s.masterMode,
    },
    {
      label: "Background colour",
      icon: PaintbrushIcon,
      onSelect: () => studioUi.openColour("background"),
    },
  ]
}

/** Transitions the live output can play, in the order the menus show them. */
export const TRANSITION_PRESETS: { label: string; type: TransitionType }[] = [
  { label: "None", type: "none" },
  { label: "Fade", type: "fade" },
  { label: "Slide", type: "cover" },
  { label: "Push", type: "slide" },
  { label: "Zoom", type: "zoom" },
  { label: "Dissolve", type: "dissolve" },
]

/**
 * A transition's name as the Studio says it. The default set in Screens can be
 * one the Studio doesn't offer, such as Flip, so fall back to the Screens name.
 */
export function transitionName(type: TransitionType): string {
  return (
    TRANSITION_PRESETS.find((t) => t.type === type)?.label ??
    TYPE_OPTIONS.find((o) => o.value === type)?.label ??
    type
  )
}

/** The slides a slide menu acts on: the whole selection when it includes this one. */
export function slideTargets(slideId: string): string[] {
  const sel = studioUi.get().slideSel
  return sel.includes(slideId) ? sel : [slideId]
}

/** "Slide N · Title", the heading of every slide menu. */
export function slideMenuTitle(slideId: string): string {
  const slides = usePresentationStore.getState().draft?.slides ?? []
  const i = slides.findIndex((x) => x.id === slideId)
  return i === -1 ? "Slide" : `Slide ${i + 1} · ${slideTitle(slides[i]!.elements)}`
}

/**
 * One menu for a slide, shared by the grid and the page strip. With `hints`
 * it names the grid's keys. In the strip Ctrl+D copies the picked item, not
 * the slide, and Del does nothing.
 */
export function slideMenu(slideId: string, hints = false): MenuSpec {
  const s = usePresentationStore.getState()
  const draft = s.draft
  const slide = draft?.slides.find((x) => x.id === slideId)
  if (!draft || !slide) return []
  const targets = slideTargets(slideId)
  const allHidden = draft.slides.filter((x) => targets.includes(x.id)).every((x) => x.hidden)
  const spec =
    slide.transition ?? draft.master.transition ?? useSettingsStore.getState().defaultTransition
  const current = transitionName(spec.type)
  const many = targets.length > 1
  return [
    { label: "Add slide after", icon: PlusIcon, onSelect: () => s.insertSlide(slideId) },
    {
      label: many ? `Duplicate ${targets.length} slides` : "Duplicate",
      hint: hints ? KEY.duplicate : undefined,
      icon: CopyPlusIcon,
      onSelect: () => s.duplicateSlides(targets),
    },
    { label: "Move to start", icon: ArrowLeftToLineIcon, onSelect: () => s.moveSlides(targets, 0) },
    {
      label: "Move to end",
      icon: ArrowRightToLineIcon,
      onSelect: () => s.moveSlides(targets, draft.slides.length),
    },
    {
      label: `Transition · ${current}`,
      icon: BlendIcon,
      items: [
        ...TRANSITION_PRESETS.map((t) => ({
          label: t.label,
          checked: t.type === spec.type,
          onSelect: () => s.setSlidesTransition(targets, { ...spec, type: t.type }),
        })),
        { label: "Use on all slides", onSelect: () => s.setSlidesTransition(null, spec) },
      ],
    },
    allHidden
      ? {
          label: many ? "Show slides" : "Show slide",
          icon: EyeIcon,
          onSelect: () => s.setSlidesHidden(targets, false),
        }
      : {
          label: many ? "Hide slides" : "Hide slide",
          icon: EyeOffIcon,
          onSelect: () => s.setSlidesHidden(targets, true),
        },
    "separator",
    {
      label: many ? `Delete ${targets.length} slides` : "Delete",
      hint: hints ? KEY.delete : undefined,
      icon: Trash2Icon,
      onSelect: () => {
        s.deleteSlides(targets)
        refocusIfLost()
      },
      disabled: targets.length >= draft.slides.length,
    },
  ]
}
