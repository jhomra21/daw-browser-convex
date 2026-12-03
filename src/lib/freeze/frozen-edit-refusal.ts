import { frozenEditRefusalMessages } from '@daw-browser/control-core'

// A refused write reaches the UI as the local store's error or as the server's rejection text. Both carry one of the shared messages.
export const frozenRefusalOf = (error: unknown) => (
  error instanceof Error ? Object.values(frozenEditRefusalMessages).find((message) => error.message.includes(message)) : undefined
)
