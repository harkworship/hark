export type Platform = "windows" | "macos" | "linux"
export function scenes(
  art: { mark: string; photo: string },
  platform: Platform,
): [name: string, html: string][]
export function said(html: string): string
