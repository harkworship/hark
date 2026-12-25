import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

/**
 * Mono pill and circle buttons (Figma "Pill button" 42:84, "Circle button"
 * 42:52). Glacier is the next action and Dark a quiet one. No button is red:
 * red marks what the room sees. Icon sizes make the circle buttons. The 24 and
 * 32 px sizes press over 36 px, into the empty space around them. The space is
 * measured from inside the 1 px border. Every button is positioned, so a label
 * hidden with sr-only scrolls with it instead of making the desk taller.
 */
const buttonVariants = cva(
  "group/button relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full border border-transparent text-sm font-semibold tracking-[-0.005em] whitespace-nowrap transition-colors outline-none select-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-40 aria-invalid:border-warning [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[18px]",
  {
    variants: {
      variant: {
        default:
          "bg-action text-on-action hover:bg-action-hover active:bg-action-pressed disabled:border-field-edge disabled:bg-transparent disabled:text-off disabled:opacity-100",
        secondary:
          "border-control-line bg-control text-text hover:bg-control-hover active:bg-control-pressed aria-expanded:bg-control-hover",
        // A switch that is on, or the one picked out of a few.
        selected: "border-sel-edge bg-sel text-sel-text",
        outline:
          "border-field-edge text-text hover:bg-control-hover active:bg-control-hover aria-expanded:bg-control-hover",
        ghost:
          "text-text hover:bg-control-hover active:bg-control-hover aria-expanded:bg-control-hover",
        destructive: "text-warning hover:bg-warning/12 active:bg-warning/20",
        link: "rounded-sm text-action underline-offset-4 hover:underline",
      },
      size: {
        default: "h-10 px-[18px] has-[>svg:first-child]:pl-3.5",
        xs: "h-6 gap-1 px-2.5 text-xs after:absolute after:inset-x-0 after:-inset-y-[7px] has-[>svg:first-child]:pl-2 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 px-3.5 text-compact after:absolute after:inset-x-0 after:-inset-y-[3px] has-[>svg:first-child]:pl-2.5 [&_svg:not([class*='size-'])]:size-4",
        lg: "h-12 px-6 has-[>svg:first-child]:pl-[18px] [&_svg:not([class*='size-'])]:size-5",
        icon: "size-10 [&_svg:not([class*='size-'])]:size-5",
        "icon-xs":
          "size-6 after:absolute after:-inset-[7px] [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-8 after:absolute after:-inset-[3px] [&_svg:not([class*='size-'])]:size-4",
        "icon-lg": "size-12 [&_svg:not([class*='size-'])]:size-[22px]",
      },
    },
    compoundVariants: [
      // Outline circles take the 3:1 control edge and a white wash.
      {
        variant: "outline",
        size: ["icon", "icon-xs", "icon-sm", "icon-lg"],
        className: "border-control-line hover:bg-inset active:bg-wash",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  children,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    >
      {asChild || !Array.isArray(children) ? children : wrapText(children as React.ReactNode[])}
    </Comp>
  )
}

/**
 * CSS skips text nodes, so in "Next <svg>" the icon still matches
 * svg:first-child and would get leading-icon padding. Wrapping bare text in a
 * span makes the icon's position visible to the selector.
 */
function wrapText(children: React.ReactNode[]) {
  // Join runs like "Add ", n, " verses" first, so the words keep their spaces
  // instead of sitting a flex gap apart.
  const runs: React.ReactNode[] = []
  for (const child of React.Children.toArray(children)) {
    const last = runs.length - 1
    if (typeof child === "string" || typeof child === "number") {
      if (typeof runs[last] === "string") runs[last] += String(child)
      else runs.push(String(child))
    } else runs.push(child)
  }
  return runs.map((run, i) => (typeof run === "string" ? <span key={i}>{run}</span> : run))
}

export { Button }
