import '~/index.css'
import 'fake-indexeddb/auto'
import { createRoot, createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import type { ProjectLocator } from '@daw-browser/shared'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient, type ProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from '~/lib/project-control-commit'
import { DEFAULT_TIME_SIGNATURE } from '~/lib/musical-time-format'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import { execRedo, execUndo, type Deps } from '~/lib/undo/exec'
import type { HistoryEntry } from '~/lib/undo/types'
import TimelineRuler from './TimelineRuler'
import { LocatorTransportButtons } from './LocatorTransportButtons'
import { createTimelineLocators } from './create-timeline-locators'

type Kind = 'local' | 'cloud'

const verse = { id: 'locator-verse', timeSec: 2, name: 'Verse' } satisfies ProjectLocator
const chorus = { id: 'locator-chorus', timeSec: 6, name: 'Chorus' } satisfies ProjectLocator

let teardown = () => {}
let pushed: HistoryEntry[] = []
let truthOf: () => Promise<readonly ProjectLocator[]> = async () => []
let currentDeps: Deps | undefined
const [playhead, setPlayhead] = createSignal(0)

// A cloud project's writer is faked: its edits land in a hidden local project through the real control service and come back to
// the UI the way a live query delivers them.
const cloudWriter = (stored: ProjectControlClient, hiddenId: string, deliver: (locators: readonly ProjectLocator[]) => void): ProjectControlClient => ({
  snapshotV2: stored.snapshotV2,
  previewV1: (request) => stored.previewV1({ ...request, projectId: hiddenId }),
  requestApprovalV1: (request) => stored.requestApprovalV1({ ...request, projectId: hiddenId }),
  commitV1: async (request) => {
    const result = await stored.commitV1({ ...request, projectId: hiddenId })
    deliver((await stored.snapshotV2()).locators)

    return result
  },
})

const mount = async (kind: Kind, viewer: boolean) => {
  teardown()
  pushed = []
  setPlayhead(0)
  const hidden = await createLocalProject(`Locators ${crypto.randomUUID()}`)
  const real = createProjectControlClient({ projectId: hidden.id, convexClient, convexApi })
  const [cloudLocators, setCloudLocators] = createSignal<readonly ProjectLocator[]>([])
  const projectId = kind === 'local' ? hidden.id : 'cloud-fixture'
  const control = kind === 'local' ? real : cloudWriter(real, hidden.id, setCloudLocators)
  truthOf = async () => (await real.snapshotV2()).locators

  for (const locator of [verse, chorus]) await commitProjectAction(real, hidden.id, () => ({ kind: 'locator.add', locator }))
  setCloudLocators((await real.snapshotV2()).locators)

  currentDeps = {
    convexClient,
    convexApi,
    getTracks: () => [],
    getHistoryEntries: () => [],
    projectId,
    userId: 'user',
    persistLocalMix: () => undefined,
    grantTrackWrite: () => undefined,
    grantClipWrite: () => undefined,
    controlClient: control,
    actions: unusedHistoryActions,
  }

  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:0;top:0;width:1000px;height:200px'
  document.body.append(host)

  // The view renders outside the models' root: render settles its effects at once, and a write from an effect must not run inside an owner.
  const { locators, disposeModel } = createRoot((disposeModel) => ({
    disposeModel,
    locators: createTimelineLocators({
      projectId: () => projectId,
      control: () => control,
      cloudLocators,
      canEdit: () => !viewer,
      pushHistory: (entry) => { pushed.push(entry) },
      playheadSec: playhead,
      endSec: () => 20,
      locate: setPlayhead,
      notify: () => undefined,
    }),
  }))

  const disposeView = render(() => (
    <div>
      <div class="flex gap-1 p-1"><LocatorTransportButtons locators={locators.transport()} /></div>
      <div style={{ position: 'relative', width: '1000px', height: '32px', 'margin-top': '28px' }}>
        <TimelineRuler
          durationSec={20}
          bpm={120}
          denom={4}
          timeSignature={DEFAULT_TIME_SIGNATURE}
          gridEnabled={false}
          pixelsPerSecond={100}
          visibleRange={{ startSec: 0, endSec: 10 }}
          viewportWidthPx={1000}
          timeToX={(seconds) => seconds * 100}
          xToTime={(pixels) => pixels / 100}
          onPointerDown={() => {}}
          playheadSec={playhead()}
          onLocatePlayhead={setPlayhead}
          locators={locators.ruler}
        />
      </div>
    </div>
  ), host)

  flush()
  teardown = () => { disposeView(); disposeModel(); host.remove() }
}

const requireDeps = () => {
  if (!currentDeps) throw new Error('Mount a scenario first.')

  return currentDeps
}

const lastEntry = () => {
  const entry = pushed.at(-1)

  if (!entry) throw new Error('No history entry was pushed.')

  return entry
}

Object.defineProperty(window, '__locatorFixture', {
  value: {
    mount,
    truth: () => truthOf(),
    playhead: () => playhead(),
    history: () => pushed.map((entry) => entry.type),
    undo: async () => { await execUndo(lastEntry(), requireDeps()) },
    redo: async () => { await execRedo(lastEntry(), requireDeps()) },
  },
})

Object.defineProperty(window, '__browserFixtureReady', { value: true })
