/**
 * The three text roles of a sermon summary theme: the point, the sermon
 * title and the point number. A role set to Off is left out of the slide.
 */
import { RadioGroup } from "radix-ui"
import { cn } from "@/lib/utils"
import {
  roleElement,
  rolesOf,
  withNumberMode,
  withTitleMode,
  type SummaryRole,
} from "@/lib/summary-theme"
import { usePresentationStore } from "@/stores/presentation-store"
import type { SlideMaster, SummaryRoles } from "@/types"
import { Helper, Section } from "../shell"

const TITLE_TIP = "Turn the sermon title on first"

function Choice<T extends string>({
  label,
  value,
  options,
  onPick,
}: {
  label: string
  value: T
  options: { id: T; label: string; off?: string }[]
  onPick: (id: T) => void
}) {
  return (
    <RadioGroup.Root
      aria-label={label}
      value={value}
      onValueChange={(id) => onPick(id as T)}
      className="flex gap-1 rounded-full bg-control p-1"
    >
      {options.map((o) => (
        // The wrapper carries the tip, because a disabled button takes no pointer events.
        <span key={o.id} title={o.off} className="flex-1">
          <RadioGroup.Item
            value={o.id}
            disabled={!!o.off}
            className={cn(
              "h-8 w-full rounded-full px-2 text-compact font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus disabled:text-text-3 disabled:hover:bg-transparent",
              value === o.id && "bg-chalk text-ink hover:bg-chalk",
            )}
          >
            {o.label}
          </RadioGroup.Item>
        </span>
      ))}
    </RadioGroup.Root>
  )
}

function select(role: SummaryRole) {
  const ps = usePresentationStore.getState()
  const el = ps.draft && roleElement(ps.draft.master, role)
  if (el) ps.setSelection([el.id])
}

export function SummaryRolesSection() {
  const master = usePresentationStore((s) => s.draft?.master)
  if (!master) return null
  const roles: SummaryRoles = rolesOf(master)
  const change = (fn: (m: SlideMaster) => SlideMaster) =>
    usePresentationStore.getState().replaceMaster(fn)
  return (
    <Section title="Sermon summary text">
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-compact text-text-2">Point text</span>
          <button
            type="button"
            onClick={() => select("summaryPoint")}
            className="h-9 rounded-full bg-control px-3.5 text-left text-compact text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
          >
            Select the point to change its font, size and colour
          </button>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-compact text-text-2">Sermon title</span>
          <Choice
            label="Sermon title"
            value={roles.title}
            options={[
              { id: "top", label: "Top" },
              { id: "bottom", label: "Bottom" },
              { id: "off", label: "Off" },
            ]}
            onPick={(to) => change((m) => withTitleMode(m, to))}
          />
          {roles.title !== "off" && (
            <button
              type="button"
              onClick={() => select("summaryTitle")}
              className="h-9 rounded-full bg-control px-3.5 text-left text-compact text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
            >
              Select the title to change its font, size and colour
            </button>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-compact text-text-2">Point number</span>
          <Choice
            label="Point number"
            value={roles.number}
            options={[
              {
                id: "with-title",
                label: "With title",
                off: roles.title === "off" ? TITLE_TIP : undefined,
              },
              { id: "big", label: "Big" },
              { id: "off", label: "Off" },
            ]}
            onPick={(to) => change((m) => withNumberMode(m, to))}
          />
        </div>
      </div>
      <Helper>
        The room sees Point 2, never how many points there are. Big draws the number faintly behind
        the point.
      </Helper>
    </Section>
  )
}
