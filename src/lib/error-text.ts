/** The words of an error, without a type name in front. The backend sends plain text. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
