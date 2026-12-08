import { readControlErrorV1 } from '@daw-browser/control'
import { LOCKED_INPUTS_CHANGED_MESSAGE } from '@daw-browser/control-core'

type Mode = 'undo' | 'redo'

const networkFailure = /failed to fetch|load failed|networkerror|network request failed/i

// Error messages only choose a sentence here; they are never shown, so private details cannot reach the dialog.
const classify = <Failure>(error: Failure): 'changed' | 'missing' | 'permission' | 'network' | undefined => {
  if (error instanceof AggregateError) return classify(error.errors[0])

  const control = readControlErrorV1(error)

  if (control) {
    switch (control.code) {
      case 'revision-conflict':
      case 'validation':
      case 'approval-required':
        return 'changed'
      case 'not-found':
        return 'missing'
      case 'forbidden':
      case 'authorization':
        return 'permission'
      default:
        return undefined
    }
  }

  if (!(error instanceof Error)) return undefined

  if (error instanceof TypeError && networkFailure.test(error.message)) return 'network'

  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'network'

  if (error.message === LOCKED_INPUTS_CHANGED_MESSAGE || error.message === 'Range deletion redo did not change the project.') return 'changed'

  if (/ not found for /.test(error.message)) return 'missing'

  return undefined
}

/** The user-safe body for an "Undo failed" / "Redo failed" dialog. */
export const undoFailureReason = <Failure>(error: Failure, mode: Mode): string => {
  const verb = mode === 'undo' ? 'undone' : 'redone'

  switch (classify(error)) {
    case 'changed': return `The project changed after this step, so it can't be ${verb}.`
    case 'missing': return 'Something this step needs was deleted.'
    case 'permission': return 'You no longer have permission to edit this project.'
    case 'network': return "Couldn't reach the server. Check your connection and try again."
    default: return mode === 'undo' ? 'Undo could not be completed.' : 'Redo could not be completed.'
  }
}
