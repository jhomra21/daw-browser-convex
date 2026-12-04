import tailwindcss from '@tailwindcss/vite'
import { expect, test } from 'bun:test'
import { mkdir } from 'node:fs/promises'
import { build } from 'vite'
import solidPlugin from '@solidjs/vite-plugin'
import { z } from 'zod'
import { agentBrowser } from '~/test-support/agent-browser'

const repositoryRoot = new URL('../../../', import.meta.url).pathname
const evidenceDirectory = `/tmp/daw-cloud-move-dialog-${crypto.randomUUID()}`
const fixtureId = 'virtual:cloud-move-dialog-fixture'

// The dialog and the banner run against the real move hook with an injected executor: the page decides when each phase
// is reported and how the move ends, so every state of the flow can be shown without a backend.
const buildFixture = async () => {
  const source = `
import { render } from '@solidjs/web'
import { createComponent } from 'solid-js'
import { useCloudMoveActions } from '~/hooks/useCloudMoveActions'
import { CloudMoveRunError } from '~/lib/cloud-move/view'
import CloudMoveDialog from '~/components/dashboard/cloud-move-dialog'
import CloudMoveBanner from '~/components/dashboard/cloud-move-banner'

let dispose
let actions
let journal = []
let pending
let reportPhase = () => {}
const calls = { run: 0, cancel: 0, opened: [] }

window.moveFixture = {
  mount: ({ signedIn, blockers, journal: initial }) => {
    dispose?.()
    document.body.replaceChildren()
    journal = initial
    calls.run = 0
    calls.cancel = 0
    calls.opened = []
    const ports = {
      readJournal: async () => journal,
      summarize: async () => ({ blockers, uploadBytes: 2500000, assetCount: 2 }),
      run: (_projectId, onPhase) => {
        calls.run += 1
        reportPhase = onPhase
        journal = [{ key: 'cloud-move:state', value: { cloudProjectId: 'cloud-1', phase: 2, startedAt: 1, name: 'Song' }, updatedAt: 1 }]
        return new Promise((resolve, reject) => { pending = { resolve, reject } })
      },
      cancel: async () => { calls.cancel += 1; journal = [] },
    }
    const host = document.createElement('div')
    document.body.append(host)
    dispose = render(() => {
      actions = useCloudMoveActions({ projectId: () => 'project:local-1', userId: () => (signedIn ? 'user' : undefined), navigateToRoom: (id) => calls.opened.push(id), ports })
      return [
        createComponent(CloudMoveBanner, { get cloudMove() { return actions.cloudMove() } }),
        createComponent(CloudMoveDialog, { get cloudMove() { return actions.cloudMove() } }),
      ]
    }, host)
  },
  open: () => actions.moveToCloud(),
  phase: (phase) => reportPhase(phase),
  finish: (how) => {
    if (how === 'ok') {
      journal = [{ key: 'cloud-move:done', value: { cloudProjectId: 'cloud-1', movedAt: 2 }, updatedAt: 2 }]
      pending.resolve({ cloudProjectId: 'cloud-1' })
    } else if (how === 'verify') pending.reject(new CloudMoveRunError('The cloud project differs from the local project in: tracks, automation.', ['tracks', 'automation']))
    else pending.reject(new Error('Network down'))
  },
  calls: () => ({ ...calls }),
  text: () => document.querySelector('[role=dialog]')?.textContent ?? '',
  page: () => document.body.innerText,
}
`

  const result = await build({
    root: repositoryRoot,
    configFile: false,
    logLevel: 'silent',
    plugins: [
      solidPlugin(),
      tailwindcss(),
      {
        name: 'cloud-move-dialog-fixture',
        enforce: 'pre',
        resolveId: (id) => (id.endsWith(fixtureId) ? `\0${fixtureId}.tsx` : undefined),
        load: (id) => (id === `\0${fixtureId}.tsx` ? source : undefined),
      },
    ],
    resolve: { alias: { '~': `${repositoryRoot}src` } },
    build: { write: false, minify: false, lib: { entry: fixtureId, formats: ['iife'], name: 'cloudMoveDialogFixture' } },
  })

  const output = Array.isArray(result) ? result[0] : result

  if (!output || !('output' in output)) throw new Error('Expected one cloud move bundle.')

  const styles = output.output.flatMap((chunk) => (chunk.type === 'asset' && chunk.fileName.endsWith('.css') ? [String(chunk.source)] : []))

  return `<!doctype html><head><style>${styles.join('\n')}</style></head><body style="margin:0"><script>${output.output[0].code}</script>`
}

const buttonNamed = (name: string) => `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === ${JSON.stringify(name)})`

const open = async (name: string) => {
  const directory = `${evidenceDirectory}/${name}`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`cloud-move-${name}-${crypto.randomUUID()}`)
  await run('open', `file://${directory}/index.html`)

  const text = async (script: string) => z.string().parse(JSON.parse(JSON.parse(await run('eval', `JSON.stringify(${script})`))))
  const calls = async () => z.object({ run: z.number(), cancel: z.number(), opened: z.array(z.string()) }).parse(JSON.parse(JSON.parse(await run('eval', 'JSON.stringify(moveFixture.calls())'))))

  return { run, text, calls }
}

test('a project with blockers lists them by name and Move stays disabled', async () => {
  const { run, text, calls } = await open('blockers')

  try {
    await run('eval', `moveFixture.mount({ signedIn: true, journal: [], blockers: [
      { reason: 'vst3', trackId: 't1', trackName: 'Lead' },
      { reason: 'missing-audio', clipId: 'c1', clipName: 'Take 2', trackId: 't2', trackName: 'Vocals' },
    ] })`)
    await run('eval', 'moveFixture.open()')

    const dialog = await text('moveFixture.text()')

    expect(dialog).toContain('Lead')
    expect(dialog).toContain('VST3')
    expect(dialog).toContain('Take 2')
    expect(dialog).toContain('Vocals')
    expect(await run('eval', `${buttonNamed('Move to cloud')}?.disabled`)).toContain('true')
    await run('eval', `${buttonNamed('Move to cloud')}?.click()`)
    expect((await calls()).run).toBe(0)
  } finally {
    await run('close').catch(() => '')
  }
})

test('confirm, progress by phase, a verify error with Retry, then Moved with Open cloud project', async () => {
  const { run, text, calls } = await open('flow')

  try {
    await run('eval', `moveFixture.mount({ signedIn: true, journal: [], blockers: [] })`)
    await run('eval', 'moveFixture.open()')

    const confirm = await text('moveFixture.text()')

    expect(confirm).toContain('your local project stays')
    expect(confirm).toContain('2.5 MB')
    expect(confirm).toContain('Undo history and desktop plug-ins do not move')
    expect(await run('eval', `${buttonNamed('Move to cloud')}?.disabled`)).toContain('false')

    await run('eval', `${buttonNamed('Move to cloud')}?.click()`)
    await run('eval', 'moveFixture.phase(2)')
    expect(await text('moveFixture.text()')).toContain('Uploading audio files')
    await run('eval', 'moveFixture.phase(4)')
    expect(await text('moveFixture.text()')).toContain('Creating clips')

    await run('eval', `moveFixture.finish('verify')`)

    const failed = await text('moveFixture.text()')

    expect(failed).toContain('tracks')
    expect(failed).toContain('automation')
    expect(await run('eval', `${buttonNamed('Retry')} !== undefined`)).toContain('true')

    await run('eval', `${buttonNamed('Retry')}?.click()`)
    expect((await calls()).run).toBe(2)
    await run('eval', `moveFixture.finish('ok')`)
    expect(await text('moveFixture.text()')).toContain('Moved to cloud')
    await run('eval', `${buttonNamed('Open cloud project')}?.click()`)
    expect((await calls()).opened).toEqual(['cloud-1'])
  } finally {
    await run('close').catch(() => '')
  }
})

test('an unexpected error shows its message and Cancel move clears the interrupted move', async () => {
  const { run, text, calls } = await open('error')

  try {
    await run('eval', `moveFixture.mount({ signedIn: true, journal: [], blockers: [] })`)
    await run('eval', 'moveFixture.open()')
    await run('eval', `${buttonNamed('Move to cloud')}?.click()`)
    await run('eval', `moveFixture.finish('error')`)
    expect(await text('moveFixture.text()')).toContain('Network down')

    await run('eval', `${buttonNamed('Cancel move')}?.click()`)
    expect((await calls()).cancel).toBe(1)
  } finally {
    await run('close').catch(() => '')
  }
})

test('an interrupted move shows the banner with Resume and Cancel when the project is opened', async () => {
  const { run, text, calls } = await open('banner')

  try {
    await run('eval', `moveFixture.mount({ signedIn: true, blockers: [], journal: [{ key: 'cloud-move:state', value: { cloudProjectId: 'cloud-1', phase: 4, startedAt: 1, name: 'Song' }, updatedAt: 1 }] })`)
    await run('eval', 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')

    expect(await text('moveFixture.page()')).toContain('Move to cloud was interrupted')
    expect(await run('eval', `${buttonNamed('Cancel')} !== undefined`)).toContain('true')

    await run('eval', `${buttonNamed('Resume')}?.click()`)
    expect((await calls()).run).toBe(1)
    await run('eval', `moveFixture.phase(6)`)
    expect(await text('moveFixture.page()')).toContain('Copying mixer and routing')
    await run('eval', `moveFixture.finish('ok')`)
    expect(await text('moveFixture.page()')).not.toContain('interrupted')
  } finally {
    await run('close').catch(() => '')
  }
})
