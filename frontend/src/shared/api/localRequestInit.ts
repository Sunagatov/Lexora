export type LocalRequestInit = RequestInit & {
  /** The word as shown when the editor opened, used only by the saved-library adapter. */
  wordEditBaseline?: Record<string, unknown>
}
