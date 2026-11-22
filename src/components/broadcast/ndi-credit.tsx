import { invoke } from "@tauri-apps/api/core"

/** NDI's license lets us name NDI only with its trademark notice beside it. */
export const NDI_TRADEMARK = "NDI® is a registered trademark of Vizrt NDI AB."

/** Opens ndi.video in the browser. The URL lives in the Rust command. */
export function NdiSiteLink() {
  return (
    <button
      type="button"
      onClick={() => void invoke("open_ndi_site")}
      className="cursor-pointer rounded-sm font-semibold text-action outline-none hover:underline focus-visible:shadow-focus"
    >
      ndi.video
    </button>
  )
}

/** One small line for the places where people turn NDI on. */
export function NdiCredit({ className }: { className?: string }) {
  return (
    <p className={className}>
      {NDI_TRADEMARK} Learn more at <NdiSiteLink />.
    </p>
  )
}
