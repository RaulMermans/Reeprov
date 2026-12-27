/** Kept apart from `errors.ts`: storage code throws it, and that module depends on storage. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public error: string,
    message: string,
    public recoverable: boolean,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
