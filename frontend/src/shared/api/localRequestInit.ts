export type LocalRequestInit = RequestInit & {
  /** Topic navigation can read the whole saved list in one snapshot. */
  allWordPages?: boolean
  /** The word as shown when the editor opened, used only by the saved-library adapter. */
  wordEditBaseline?: Record<string, unknown>
}
