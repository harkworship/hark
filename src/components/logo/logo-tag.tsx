import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

/** Marks the item used as the logo. Dark, so it reads over a picture and on a selected row. */
export function LogoTag({ className }: { className?: string }) {
  return <Badge className={cn("h-5 px-2 text-2xs", className)}>Logo</Badge>
}
