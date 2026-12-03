/** A plug-in that cannot be attached for an offline render: its catalog identity is stale, or its state cannot be captured. */
export class NativeExternalAttachmentError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'NativeExternalAttachmentError'
  }
}
