import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'
import { browserEvidencePath } from '~/test-support/browser-evidence-path'

// One page session drives the whole story in order: learn, edit and undo, delete a target. Each test asserts its own part.
const evidenceDirectory = browserEvidencePath('midi-mappings-ui')

const session = runServedBrowserFixture(new URL('./midi-map-mode.browser-runtime.tsx', import.meta.url), {
  styled: true,
  shots: { selector: '#fixture-root', directory: evidenceDirectory, sections: ['map-mode'] },
})

const expectPassed = async (names: readonly string[]) => {
  const { results } = await session

  expect(Object.fromEntries(names.map((name) => [name, results[name]]))).toEqual(Object.fromEntries(names.map((name) => [name, true])))
}

test('midi-map-mode-learns-cc-bend-pressure-note', () => expectPassed([
    'controls-act-normally-while-map-mode-is-off',
    'the-midi-switch-turns-map-mode-on',
    'the-mapping-browser-appears-with-map-mode',
    'assignable-controls-are-highlighted',
    'a-click-picks-the-control-without-moving-it-or-selecting-automation',
    'only-the-picked-control-shows-it-is-waiting',
    'escape-leaves-map-mode-and-drops-the-pick',
    'a-message-after-escape-maps-nothing',
    'ctrl-m-turns-map-mode-on',
    'cmd-m-turns-map-mode-off',
    'learns-a-cc-from-the-next-message',
    'a-burst-of-messages-makes-one-mapping',
    'a-new-mapping-spans-the-full-parameter-range',
    'the-new-mapping-is-listed-in-the-mapping-browser',
    'a-message-with-nothing-picked-maps-nothing',
    'learns-pitch-bend-and-ignores-note-off-while-waiting',
    'learns-channel-pressure-for-track-volume',
    'learns-a-note-from-a-note-on',
    'learns-poly-pressure-with-its-key',
    'fan-out-and-fan-in-are-both-listed',
]), 240_000)

test('mapping-browser-edit-range-inverts-and-undoes', () => expectPassed([
    'min-above-max-is-stored-as-an-inverted-range',
    'the-edited-range-shows-in-the-browser',
    'the-edit-is-undoable',
    'undo-restores-the-previous-max',
    'undo-restores-the-full-range',
    'the-browser-follows-undo',
    'redo-reapplies-the-edit',
    'remove-deletes-the-mapping',
    'undo-brings-a-removed-mapping-back',
]), 240_000)

test('deleted-target-stays-unresolved-not-retargeted', () => expectPassed([
    'deleting-the-target-keeps-the-mapping-record',
    'the-deleted-target-is-never-retargeted',
    'the-browser-lists-it-as-unresolved',
    'an-unresolved-mapping-cannot-be-edited',
    'mappings-on-live-targets-stay-resolved',
]), 240_000)

test('removing-an-unresolved-mapping-undoes-and-redoes', () => expectPassed([
    'removing-an-unresolved-mapping-deletes-it',
    'undo-restores-the-unresolved-record-as-it-was',
    'the-restored-row-is-unresolved',
    'redo-removes-the-unresolved-mapping-again',
]), 240_000)

test('the-fixture-publishes-no-unexpected-scenarios', async () => {
  const { results } = await session

  expect(Object.keys(results).length).toBe(38)
}, 240_000)
