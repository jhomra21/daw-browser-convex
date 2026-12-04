import { expect, test } from 'bun:test'
import { flush } from 'solid-js'
import type { LocalProjectSyncStateRow } from '~/lib/local-project-db'
import { cloudMoveDoneRow, cloudMoveStateRow } from '~/lib/cloud-move/journal'
import { CloudMoveRunError, type CloudMovePorts } from '~/lib/cloud-move/view'
import { createFlushedRoot } from '~/test-support/create-flushed-root'
import { useCloudMoveActions } from './useCloudMoveActions'

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    flush()
  }
}

const interrupted = cloudMoveStateRow({ cloudProjectId: 'cloud-1', phase: 4, startedAt: 1, name: 'Song' }, 1)
const done = cloudMoveDoneRow({ cloudProjectId: 'cloud-1', movedAt: 2 }, 2)

// The fake keeps a journal the way the local database would: run and cancel change what readJournal answers next.
const setup = async (options: { journal?: LocalProjectSyncStateRow[]; signedIn?: boolean; blockers?: CloudMovePorts extends never ? never : Awaited<ReturnType<CloudMovePorts['summarize']>>['blockers']; run?: CloudMovePorts['run'] } = {}) => {
  let journal = options.journal ?? []
  const calls = { run: 0, cancel: 0, summarize: 0 }
  const opened: string[] = []
  const phasesSeen: number[] = []

  const ports: CloudMovePorts = {
    readJournal: async () => journal,
    summarize: async () => {
      calls.summarize += 1

      return { blockers: options.blockers ?? [], uploadBytes: 2_500_000, assetCount: 2 }
    },
    run: options.run ?? (async (_projectId, onPhase) => {
      calls.run += 1

      for (const phase of [0, 5, 10]) {
        onPhase(phase)
        phasesSeen.push(phase)
      }

      journal = [done]

      return { cloudProjectId: 'cloud-1' }
    }),
    cancel: async () => {
      calls.cancel += 1
      journal = []
    },
  }

  let actions!: ReturnType<typeof useCloudMoveActions>

  createFlushedRoot(() => {
    actions = useCloudMoveActions({
      projectId: () => 'project:local-1',
      userId: () => (options.signedIn === false ? undefined : 'user'),
      navigateToRoom: (id) => opened.push(id),
      ports,
    })
  })
  await settle()

  return { actions, calls, opened, phasesSeen, setJournal: (rows: LocalProjectSyncStateRow[]) => { journal = rows } }
}

test('an unfinished journal makes the local project read-only until the move is cancelled', async () => {
  const { actions, calls } = await setup({ journal: [interrupted] })

  expect(actions.cloudMove().status).toBe('interrupted')
  expect(actions.active()).toBe(true)

  actions.cloudMove().onCancel()
  await settle()

  expect(calls.cancel).toBe(1)
  expect(actions.cloudMove().status).toBe('idle')
  expect(actions.active()).toBe(false)
})

test('a project with no journal is editable', async () => {
  const { actions } = await setup()

  expect(actions.cloudMove().status).toBe('idle')
  expect(actions.active()).toBe(false)
})

test('Move is disabled signed out and does not open the dialog or read the project', async () => {
  const { actions, calls } = await setup({ signedIn: false })

  await actions.moveToCloud()
  await settle()

  expect(actions.cloudMove().canMove).toEqual({ enabled: false, reason: 'Sign in to move this project to the cloud' })
  expect(actions.cloudMove().dialogOpen).toBe(false)
  expect(calls.summarize).toBe(0)
})

test('blockers are listed by name and starting the move is refused while any is listed', async () => {
  const { actions, calls } = await setup({ blockers: [{ reason: 'vst3', trackId: 'track:1', trackName: 'Lead' }] })

  await actions.moveToCloud()
  await settle()

  expect(actions.cloudMove().dialogOpen).toBe(true)
  expect(actions.cloudMove().summary?.blockers).toEqual([{ reason: 'vst3', trackId: 'track:1', trackName: 'Lead' }])
  expect(actions.cloudMove().canStart.enabled).toBe(false)
  expect(actions.cloudMove().canMove.enabled).toBe(true)

  actions.cloudMove().onStart()
  await settle()

  expect(calls.run).toBe(0)
})

test('a running move shows its phase and keeps the project read-only until it finishes', async () => {
  let reportPhase: (phase: number) => void = () => undefined
  let finish: () => void = () => undefined
  let writeJournal: (rows: LocalProjectSyncStateRow[]) => void = () => undefined

  const { actions, setJournal } = await setup({
    run: (_projectId, onPhase) => {
      reportPhase = onPhase

      return new Promise((resolve) => { finish = () => { writeJournal([done]); resolve({ cloudProjectId: 'cloud-1' }) } })
    },
  })

  writeJournal = setJournal

  await actions.moveToCloud()
  await settle()
  expect(actions.cloudMove().summary?.uploadBytes).toBe(2_500_000)

  actions.cloudMove().onStart()
  await settle()
  reportPhase(2)
  await settle()

  expect(actions.cloudMove().status).toBe('running')
  expect(actions.cloudMove().phase).toBe(2)
  expect(actions.active()).toBe(true)

  finish()
  await settle()

  expect(actions.cloudMove().status).toBe('moved')
  expect(actions.active()).toBe(false)
})

test('a finished move shows Moved and opens the cloud project', async () => {
  const { actions, calls, opened, phasesSeen } = await setup()

  await actions.moveToCloud()
  await settle()
  actions.cloudMove().onStart()
  await settle()

  expect(calls.run).toBe(1)
  expect(phasesSeen).toEqual([0, 5, 10])
  expect(actions.cloudMove().status).toBe('moved')
  expect(actions.cloudMove().cloudProjectId).toBe('cloud-1')
  expect(actions.active()).toBe(false)

  actions.cloudMove().onOpenCloudProject()

  expect(opened).toEqual(['cloud-1'])
})

test('a verify failure names the sections that differ, leaves the move resumable, and Retry finishes it', async () => {
  let attempt = 0
  let setJournalRef: (rows: LocalProjectSyncStateRow[]) => void = () => undefined

  const { actions, setJournal } = await setup({
    run: async () => {
      attempt += 1

      if (attempt === 1) {
        setJournalRef([interrupted])
        throw new CloudMoveRunError('The cloud project differs.', ['tracks', 'automation'])
      }

      setJournalRef([done])

      return { cloudProjectId: 'cloud-1' }
    },
  })

  setJournalRef = setJournal
  await actions.moveToCloud()
  await settle()
  actions.cloudMove().onStart()
  await settle()

  expect(actions.cloudMove().failure).toEqual({ message: 'The cloud project differs.', sections: ['tracks', 'automation'] })
  expect(actions.cloudMove().status).toBe('interrupted')
  expect(actions.active()).toBe(true)

  actions.cloudMove().onStart()
  await settle()

  expect(actions.cloudMove().failure).toBeUndefined()
  expect(actions.cloudMove().status).toBe('moved')
})
