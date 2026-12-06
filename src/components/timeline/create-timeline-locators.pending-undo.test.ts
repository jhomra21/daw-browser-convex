import { expect, test } from 'bun:test'
import { createRoot, flush } from 'solid-js'
import { setupPendingEditHistory } from '~/test-support/pending-edit-history'
import { createTimelineLocators } from './create-timeline-locators'

test('Undo pressed while a locator add is still saving waits for it, then removes it; Redo restores it', async () => {
  const { project, real, control, history, release } = await setupPendingEditHistory()

  const model = createRoot(() => createTimelineLocators({
    projectId: () => project.id,
    control: () => control,
    cloudLocators: () => undefined,
    canEdit: () => true,
    pushHistory: history.pushHistory,
    trackEdit: history.trackEdit,
    playheadSec: () => 0,
    endSec: () => 20,
    locate: () => undefined,
    notify: () => undefined,
  }))

  flush()
  const locatorCount = async () => (await real.snapshotV2()).locators.length
  const saving = model.ruler.add(3)
  const undone = history.handleUndo()
  release()

  expect(await saving).toBe(true)
  await undone
  expect(await locatorCount()).toBe(0)

  await history.handleRedo()
  expect(await locatorCount()).toBe(1)
})
