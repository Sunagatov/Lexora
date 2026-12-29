export class ApiError extends Error {
  constructor(public readonly status: number, message: string, public readonly detail?: unknown) {
    super(message)
    this.name = 'ApiError'
  }
}

// Locally generated guidance is safe to show in the editor. A server 409
// on the same endpoint instead means the word already exists.
export class SavedLibraryConflict extends ApiError {
  constructor(message: string) { super(409, message) }
}

export function isUncertainWriteError(error: unknown): boolean {
  return error instanceof TypeError
    || error instanceof DOMException && error.name === 'TimeoutError'
    || error instanceof ApiError && (error.status === 408 || error.status >= 500)
}
