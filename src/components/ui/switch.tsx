import * as React from "react"
import { Switch as SwitchPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/** Mono toggle (Figma 42:120): 52 by 32 and pressed over 36, Glacier with an ink knob when on. */
function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer relative inline-flex h-8 w-[52px] shrink-0 cursor-pointer items-center rounded-full p-1 transition-colors outline-none after:absolute after:-inset-0.5 focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-40",
        "data-[state=checked]:bg-action data-[state=checked]:hover:bg-action-hover",
        "data-[state=unchecked]:bg-control data-[state=unchecked]:shadow-[inset_0_0_0_1px_var(--color-control-line)] data-[state=unchecked]:hover:bg-control-hover data-[state=unchecked]:focus-visible:shadow-focus",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-6 rounded-full transition-transform data-[state=checked]:translate-x-5 data-[state=checked]:bg-ink data-[state=unchecked]:translate-x-0 data-[state=unchecked]:bg-text-2"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
