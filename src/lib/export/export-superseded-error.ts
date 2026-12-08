// The project changed while an export was prepared: the preparation is superseded, and nothing failed.
export class ExportSupersededError extends Error {
  constructor() {
    super('Project changed while preparing export.')
    this.name = 'ExportSupersededError'
  }
}
