import { expect, test } from 'bun:test'
import { freezeOutcomeNotice, type FreezeOutcome } from './freeze-controller'

const error = (reason: Extract<FreezeOutcome, { type: 'error' }>['reason'], message: string): FreezeOutcome => ({ type: 'error', reason, message })

test('a freeze the user edited out from under is superseded: nothing is shown and the freeze is not applied', () => {
  expect(freezeOutcomeNotice(error('edited-during-render', 'The track changed while it was being frozen. Freeze it again.'))).toBeUndefined()
})

test('a freeze that finished or was cancelled shows nothing', () => {
  const finished: FreezeOutcome[] = [{ type: 'frozen' }, { type: 'bounced' }, { type: 'canceled' }]

  expect(finished.map(freezeOutcomeNotice)).toEqual([undefined, undefined, undefined])
})

test('a refusal and a real failure keep their sentence', () => {
  expect([
    freezeOutcomeNotice({ type: 'refused', reason: 'no-clips', message: 'This track has no clips to freeze.' }),
    freezeOutcomeNotice(error('quota-exceeded', 'There is not enough disk space to freeze this track.')),
  ]).toEqual(['This track has no clips to freeze.', 'There is not enough disk space to freeze this track.'])
})
