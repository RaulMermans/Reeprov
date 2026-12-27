/** Kept apart from `errors.ts`: storage code throws it, and that module depends on storage. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public error: string,
    message: string,
    public recoverable: boolean,
    /** More fields for the answer. They must not hold recorded content. */
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
