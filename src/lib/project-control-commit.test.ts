import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from './project-control-commit'

const setup = async () => {
  const project = await createLocalProject(`Commit ${crypto.randomUUID()}`)

  return { project, control: createProjectControlClient({ projectId: project.id, convexClient, convexApi }) }
}

test('an action that changes nothing is previewed and not committed', async () => {
  const { project, control } = await setup()
  const first = await commitProjectAction(control, project.id, () => ({ kind: 'project.rename', name: 'Same' }))
  let commits = 0

  const counting = { ...control, commitV1: (request: Parameters<typeof control.commitV1>[0]) => {
      commits += 1

      return control.commitV1(request)
    },
  }

  const again = await commitProjectAction(counting, project.id, () => ({ kind: 'project.rename', name: 'Same' }))

  expect({ commits, revision: again.project.revision }).toEqual({ commits: 0, revision: first.project.revision })
})

test('no action means no preview and no commit', async () => {
  const { project, control } = await setup()
  let previews = 0

  const counting = { ...control, previewV1: (request: Parameters<typeof control.previewV1>[0]) => {
      previews += 1

      return control.previewV1(request)
    },
  }

  await commitProjectAction(counting, project.id, () => undefined)

  expect(previews).toBe(0)
})

test('a revision conflict found by the preview rebuilds the action from a fresh snapshot', async () => {
  const { project, control } = await setup()
  const before = await control.snapshotV2()
  let raced = false
  const names: string[] = []

  const racing = { ...control, previewV1: async (request: Parameters<typeof control.previewV1>[0]) => {
      if (!raced) {
        raced = true
        await commitProjectAction(control, project.id, () => ({ kind: 'project.rename', name: 'Someone else' }))
      }

      return control.previewV1(request)
    },
  }

  const after = await commitProjectAction(racing, project.id, (snapshot) => {
    names.push(snapshot.project.revision === before.project.revision ? 'stale' : 'fresh')

    return { kind: 'project.rename', name: 'Mine' }
  })

  expect({ names, name: after.project.name }).toEqual({ names: ['stale', 'fresh'], name: 'Mine' })
})
