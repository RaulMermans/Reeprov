/** Kept apart from `accessControl.ts`, which depends on storage. */
export class AccessControlError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AccessControlError";
    this.status = status;
    this.code = code;
  }
}
