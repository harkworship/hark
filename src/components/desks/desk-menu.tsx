import { useId, useRef, useState } from "react"
import { RadioGroup as RadioGroupPrimitive } from "radix-ui"
import {
  CheckIcon,
  ChevronDownIcon,
  GripVerticalIcon,
  LayoutGridIcon,
  ListIcon,
  PlusIcon,
} from "lucide-react"
import { Overlay } from "@/components/overlay"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { altKey, shortcutFor, TEMPLATE_NAME, templateLayout } from "@/desks/model"
import { activeDesk, type DeskStart, desks, NAME_MAX, useDesks } from "@/desks/store"
import { useHeldSaid } from "@/desks/use-held-said"
import { cn } from "@/lib/utils"
import { DeskKey, DeskThumb } from "./thumb"
import { ManageDesksDialog } from "./manage-desks"

/**
 * The desk button after the service name, and its menu: pick a desk, edit
 * the one you are on, make a new one or manage them all. ⌥1 to ⌥9 switch
 * without opening it.
 */
export function DeskButton() {
  const all = useDesks((s) => s.desks)
  const current = useDesks(activeDesk)
  const editing = useDesks((s) => s.edit !== null)
  const [dialog, setDialog] = useState<"new" | "manage" | null>(null)
  const key = shortcutFor(all.indexOf(current))
  const buttonRef = useRef<HTMLButtonElement>(null)
  // While the menu is open the rest of the window is hidden from screen
  // readers, so what a desk change says would go unheard. The change runs on
  // select, and what it says waits until the menu has let go of the window.
  const { hold, release } = useHeldSaid()
  // The dialogs open from a menu item that is gone by the time they close, so
  // focus would land on the page, where Enter takes. Put it on the desk button
  // instead, unless the next dialog already has it.
  const backToButton = (e: Event) => {
    e.preventDefault()
    const at = document.activeElement
    if (!at || at === document.body) buttonRef.current?.focus()
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={buttonRef}
            variant="secondary"
            className="max-w-48 min-w-0 shrink"
            data-desk-button
            aria-label={`Desk: ${current.name}${key ? `, ${key}` : ""}`}
          >
            {/* In a small window the name needs the room more. With the icon,
                even "Worship" is cut short below 1440 px. */}
            <LayoutGridIcon className="bar-tight:hidden" />
            <span className="truncate">{current.name}</span>
            <ChevronDownIcon className="size-4! text-text-2 transition-transform in-aria-expanded:rotate-180" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-72 bg-popup p-1.5" onCloseAutoFocus={release}>
          <div className="max-h-[min(22rem,50vh)] overflow-y-auto">
            {all.map((desk, i) => (
              <DropdownMenuItem
                key={desk.id}
                disabled={editing && desk.id !== current.id}
                onSelect={() => hold(() => desks.switchTo(desk.id))}
                className="gap-3 py-1.5"
              >
                <DeskThumb layout={desk.pieces} />
                <span className="min-w-0 flex-1 truncate font-semibold">{desk.name}</span>
                <DeskKey shortcut={shortcutFor(i)} />
                <CheckIcon
                  aria-hidden={desk.id !== current.id}
                  aria-label="Current desk"
                  className={cn("size-4", desk.id !== current.id && "invisible")}
                />
              </DropdownMenuItem>
            ))}
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => hold(desks.toggleEdit)} className="gap-3 py-2">
            <span className="grid w-11 place-items-center">
              {editing ? <CheckIcon /> : <GripVerticalIcon />}
            </span>
            <span className="flex-1 font-semibold">{editing ? "Done editing" : "Edit layout"}</span>
            <DeskKey shortcut={altKey("E")} />
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={editing}
            onSelect={() => setDialog("new")}
            className="gap-3 py-2"
          >
            <span className="grid w-11 place-items-center">
              <PlusIcon />
            </span>
            <span className="font-semibold">New desk…</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={editing}
            onSelect={() => setDialog("manage")}
            className="gap-3 py-2"
          >
            <span className="grid w-11 place-items-center">
              <ListIcon />
            </span>
            <span className="font-semibold">Manage desks…</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Overlay
        name="Desk settings"
        useOpen={() => dialog !== null}
        close={() => setDialog(null)}
        onCloseAutoFocus={backToButton}
      >
        <NewDeskDialog
          open={dialog === "new"}
          onOpenChange={(o) => setDialog(o ? "new" : null)}
          onCloseAutoFocus={backToButton}
        />
        <ManageDesksDialog
          open={dialog === "manage"}
          onOpenChange={(o) => setDialog(o ? "manage" : null)}
          onNew={() => setDialog("new")}
          onCloseAutoFocus={backToButton}
        />
      </Overlay>
    </>
  )
}

/** Name a desk and pick what it starts from. It gets the next free ⌥ key. */
export function NewDeskDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (e: Event) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-5 sm:max-w-2xl" onCloseAutoFocus={onCloseAutoFocus}>
        {/* Mounted only while open, so each new desk starts with a clean form. */}
        {open && <NewDeskForm onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function NewDeskForm({ onDone }: { onDone: () => void }) {
  const count = useDesks((s) => s.desks.length)
  const current = useDesks(activeDesk)
  const [name, setName] = useState("")
  const [taken, setTaken] = useState(false)
  const problemId = useId()
  const [start, setStart] = useState<DeskStart>("copy")
  const key = shortcutFor(count)

  const starts: { value: DeskStart; title: string; detail: string }[] = [
    { value: "copy", title: "This desk", detail: `Copy of ${current.name}` },
    { value: "empty", title: "Empty", detail: "No pieces yet" },
    { value: "main", title: TEMPLATE_NAME.main, detail: "Template" },
    { value: "worship", title: TEMPLATE_NAME.worship, detail: "Template" },
    { value: "sermon", title: TEMPLATE_NAME.sermon, detail: "Template" },
  ]

  return (
    <form
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim()) return
        // The dialog stays open so the typed name is not lost without a word.
        if (desks.create(name, start) === "taken") {
          setTaken(true)
          return
        }
        onDone()
      }}
    >
      <DialogHeader>
        <DialogTitle className="font-display text-2xl font-semibold">New desk</DialogTitle>
        <DialogDescription className="text-text-2">
          {key
            ? `It gets the next free shortcut, ${key}. After nine desks, new ones start without one.`
            : "It starts without a shortcut. Drag it into the first nine in Manage desks to give it one."}
        </DialogDescription>
      </DialogHeader>
      <label className="grid gap-2 text-sm font-semibold">
        Name
        <Input
          autoFocus
          required
          maxLength={NAME_MAX}
          value={name}
          placeholder="Youth night"
          aria-invalid={taken}
          aria-describedby={taken ? problemId : undefined}
          onChange={(e) => {
            setName(e.target.value)
            setTaken(false)
          }}
        />
        {taken && (
          <p id={problemId} role="alert" className="text-xs font-normal text-warning">
            Another desk has that name.
          </p>
        )}
      </label>
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-semibold">Start from</legend>
        <RadioGroupPrimitive.Root
          value={start}
          onValueChange={(v) => setStart(v as DeskStart)}
          className="grid grid-cols-2 gap-2 sm:grid-cols-5"
        >
          {starts.map((s) => (
            <RadioGroupPrimitive.Item
              key={s.value}
              value={s.value}
              className="flex cursor-pointer flex-col gap-1 rounded-2xl border border-control-edge bg-control p-2 text-left outline-none hover:bg-control-hover focus-visible:shadow-focus data-[state=checked]:border-sel-edge data-[state=checked]:bg-sel data-[state=checked]:text-sel-text"
            >
              <DeskThumb
                layout={
                  s.value === "copy"
                    ? current.pieces
                    : s.value === "empty"
                      ? {}
                      : templateLayout(s.value)
                }
                className="mb-1 h-16 w-full"
              />
              <span className="text-sm font-semibold">{s.title}</span>
              <span className="truncate text-compact text-text-2 in-data-[state=checked]:text-sel-muted">
                {s.detail}
              </span>
            </RadioGroupPrimitive.Item>
          ))}
        </RadioGroupPrimitive.Root>
      </fieldset>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!name.trim()}>
          Create desk
        </Button>
      </DialogFooter>
    </form>
  )
}
