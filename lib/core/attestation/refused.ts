/** The upload is refused. `errors` start with a stable code. */
export class ResultRefused extends Error {
  constructor(readonly status: number, readonly errors: string[]) {
    super(errors.join("; "));
    this.name = "ResultRefused";
  }
}
