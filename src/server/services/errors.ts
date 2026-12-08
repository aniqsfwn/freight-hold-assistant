/** A rule of the workflow was broken (wrong state, wrong role, not found). The API turns it into the HTTP status. */
export class WorkflowError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}
