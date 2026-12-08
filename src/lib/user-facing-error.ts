import { readControlErrorV1 } from '@daw-browser/control'

const rawInternalText = /Error invoking remote method|\[CONVEX|Server Error|Uncaught|Request ID/

const messageOf = <Failure>(error: Failure) => error instanceof Error ? error.message : typeof error === 'string' ? error : ''

/**
 * The text a dialog may show for a caught failure. A Convex failure shows the message the server wrote for the user,
 * an unreadable export target gets its own sentence, and any other raw IPC or server text becomes `fallback`.
 * The failure itself goes to the console, so the details stay available for support.
 */
export const userFacingError = <Failure>(error: Failure, fallback: string): string => {
  const control = readControlErrorV1(error)

  if (control) return control.message

  const message = messageOf(error)

  if (/could not be retained securely/.test(message)) return "Couldn't save to that location. Choose another folder."

  if (message === '' || rawInternalText.test(message)) {
    console.error(error)

    return fallback
  }

  return message
}
