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
