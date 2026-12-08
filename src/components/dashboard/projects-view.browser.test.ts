import tailwindcss from '@tailwindcss/vite'
import { expect, test } from 'bun:test'
import { mkdir } from 'node:fs/promises'
import { build } from 'vite'
import solidPlugin from '@solidjs/vite-plugin'
import { z } from 'zod'
import { agentBrowser } from '~/test-support/agent-browser'

const repositoryRoot = new URL('../../../', import.meta.url).pathname
const evidenceDirectory = `/tmp/daw-project-dashboard-${crypto.randomUUID()}`
const fixtureId = 'virtual:project-dashboard-fixture'

const buildFixture = async () => {
  const source = `
import '~/index.css'
import { render } from '@solidjs/web'
import { createSignal } from 'solid-js'
import { DashboardProjectsView } from '~/components/dashboard/projects-view'

let rootDispose
const pending = new Map()
const localPending = []
const calls = { create: 0, createOptions: null, rename: 0, delete: 0, move: 0, opened: [], shareRoles: [] }
let members = []
const [sessionState, setSessionState] = createSignal('signed-out')
const [cloudProjects, setCloudProjects] = createSignal([])
const deferred = (key) => new Promise((resolve, reject) => pending.set(key, { resolve, reject }))
window.projectFixture = {
  mount: () => {
    rootDispose?.()
    document.body.replaceChildren()
    calls.create = 0
    calls.createOptions = null
    calls.rename = 0
    calls.delete = 0
    calls.move = 0
    calls.opened = []
    calls.shareRoles = []
    members = []
    setSessionState('signed-in')
    pending.clear()
    localPending.length = 0
    const [projects, setProjects] = createSignal([{ projectId: 'shared-other', name: 'Other project' }])
    const outcome = (key, update) => deferred(key).then((result) => {
      if (result.status === 'success') update()
      return result
    })
    const model = {
      projectMenu: {
        currentProjectId: 'shared-current',
        get currentUserId() { return window.projectFixture.sessionState() === 'signed-in' ? 'user' : undefined },
        canManageSharing: false,
        get projects() { return projects() },
        onOpenProject: () => {},
        onCreateProject: (options) => {
          calls.create += 1
          calls.createOptions = options
          return outcome('create', () => setProjects((current) => [...current, { projectId: 'shared-created', name: 'Created project' }]))
        },
        onRenameProject: (_projectId, name) => {
          calls.rename += 1
          return outcome('rename', () => setProjects((current) => current.map((project) => (
            project.projectId === _projectId ? { ...project, name } : project
          ))))
        },
        onDeleteProject: (projectId) => {
          calls.delete += 1
          return outcome('delete', () => setProjects((current) => current.filter((project) => project.projectId !== projectId)))
        },
        onOpenExport: () => {},
        onOpenDashboard: () => {},
        onSignIn: () => {},
        onLogout: () => {},
        onAbout: () => {},
        onExportArchive: () => {},
        onImportArchive: () => {},
      },
    }
    const host = document.createElement('div')
    document.body.append(host)
    rootDispose = render(() => DashboardProjectsView({ model }), host)
    return true
  },
  resolve: (key, status) => {
    const operation = pending.get(key)
    if (status === 'rejected') operation?.reject(new Error('Injected project mutation failure.'))
    else operation?.resolve({ status })
  },
  mountCurrent: (config) => {
    rootDispose?.()
    document.body.replaceChildren()
    calls.shareRoles = []
    members = config.members ?? []
    const idle = { status: 'idle', dialogOpen: false, phase: 0, canStart: { enabled: true }, onStart: () => {}, onCancel: () => {}, onClose: () => {}, onOpenCloudProject: () => calls.opened.push(config.cloudMove?.cloudProjectId) }
    const model = {
      projectMenu: {
        currentProjectId: config.currentProjectId ?? 'project:current',
        currentUserId: config.signedIn ? 'user' : undefined,
        canManageSharing: config.canManageSharing ?? false,
        projects: config.projects,
        onOpenProject: (projectId) => calls.opened.push(projectId),
        onRestoreCloudBackup: () => calls.opened.push('restore'),
        onCreateProject: () => {},
        onDeleteProject: () => {},
        onRenameProject: () => {},
        onBackUpNow: () => {},
        onShare: () => {},
        cloudMove: { ...idle, ...config.cloudMove, canMove: config.signedIn ? { enabled: true } : { enabled: false, reason: 'Sign in to move this project to the cloud' }, onMoveToCloud: () => { calls.move += 1 } },
        onOpenExport: () => {}, onOpenDashboard: () => {}, onSignIn: () => {}, onLogout: () => {}, onAbout: () => {}, onExportArchive: () => {}, onImportArchive: () => {},
      },
    }
    const host = document.createElement('div')
    document.body.append(host)
    rootDispose = render(() => DashboardProjectsView({ model }), host)
  },
  mountLocal: () => {
    rootDispose?.()
    document.body.replaceChildren()
    localPending.length = 0
    calls.opened = []
    const host = document.createElement('div')
    document.body.append(host)
    rootDispose = render(() => DashboardProjectsView({ onOpenProject: (projectId) => calls.opened.push(projectId) }), host)
  },
  cloudProjects,
  setCloudProjects,
  sessionState,
  setSessionState,
  listLocalProjects: () => new Promise((resolve, reject) => localPending.push({ resolve, reject })),
  resolveLocal: (index, result) => localPending[index]?.resolve(result),
  rejectLocal: (index) => localPending[index]?.reject(new Error('IndexedDB unavailable')),
  localListCount: () => localPending.length,
  counts: () => calls,
  members: () => members,
  state: () => ({
    renameDialog: Boolean(document.querySelector('[role=dialog]')?.textContent?.includes('Rename project')),
    deleteDialog: Boolean(document.querySelector('[role=dialog]')?.textContent?.includes('Delete project?')),
    busy: [...document.querySelectorAll('button')].some((button) => button.disabled),
    errorInDialog: Boolean(document.querySelector('[role=dialog] [role=alert]')),
    errorText: document.querySelector('[role=dialog] [role=alert]')?.textContent ?? '',
  }),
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
        name: 'project-dashboard-fixture',
        enforce: 'pre',
        resolveId: (id) => {
          if (id.endsWith(fixtureId)) return `\0${fixtureId}.ts`

          if (id.endsWith('hooks/useShareMenuController')) return '\0stub:share.ts'

          if (id.endsWith('hooks/useProjectSaveStatus')) return '\0stub:status.ts'

          if (id.endsWith('lib/shared-outbox')) return '\0stub:outbox.ts'

          if (id.endsWith('lib/local-project-changes')) return '\0stub:changes.ts'

          if (id.endsWith('lib/local-project-db')) return '\0stub:local-db.ts'

          if (id.endsWith('lib/local-project-pending-writes')) return '\0stub:pending-writes.ts'

          if (id.endsWith('lib/session')) return '\0stub:session.ts'

          if (id.endsWith('lib/convex')) return '\0stub:convex.ts'

          if (id.endsWith('lib/cloud-projects-api')) return '\0stub:cloud-projects.ts'

          return undefined
        },
        load: (id) => {
          if (id === `\0${fixtureId}.ts`) return source

          if (id === '\0stub:share.ts') return `export const useShareMenuController = () => ({
            members: () => window.projectFixture.members(), membersLoading: () => false, membersError: () => null,
            shareError: () => null, revokingMemberId: () => null, reset: () => {},
            loadMembers: async () => {}, createShareUrl: async (role) => { window.projectFixture.counts().shareRoles.push(role) }, copy: async () => true,
            revokeMember: async () => false,
          })`

          if (id === '\0stub:status.ts') return `export const useProjectSaveStatus = (input) => () => ({
            label: 'Saved locally', shortLabel: 'Saved', compactLabel: 'Local', class: '',
          })`

          if (id === '\0stub:outbox.ts') return `export const readSharedOutboxRetryState = async () => ({})
            export const flushSharedOutbox = async () => ({})`

          if (id === '\0stub:changes.ts') return `export const notifyLocalProjectChanged = () => {}
            export const subscribeToLocalProjectChanges = () => () => {}`

          if (id === '\0stub:local-db.ts') return `export const createLocalProject = async () => ({ id: 'project:local' })
            export const deleteLocalProject = async () => {}
            export const isLocalProjectCatalogOpenError = () => false
            export const listLocalProjects = () => window.projectFixture.listLocalProjects()
            export const renameLocalProject = async () => {}`

          if (id === '\0stub:pending-writes.ts') return `export const flushLocalProjectPendingWrites = async () => {}`

          if (id === '\0stub:session.ts') return `export const useSessionQuery = () => ({ get data() { const state = window.projectFixture.sessionState(); return state === 'signed-in' ? { user: { id: 'user' } } : state === 'signed-out' ? null : undefined }, get isPending() { return window.projectFixture.sessionState() === 'pending' }, get isLoadingError() { return window.projectFixture.sessionState() === 'error' } })`

          if (id === '\0stub:convex.ts') return `import { createMemo } from 'solid-js'
            export const convexApi = { projects: { listMineDetailed: {} } }
            export const useConvexQuery = (_query, source) => {
              const data = createMemo(() => source() ? window.projectFixture.cloudProjects() : undefined)
              return { get data() { return data() }, get status() { return data() === undefined ? 'pending' : 'success' } }
            }`

          if (id === '\0stub:cloud-projects.ts') return `export const createCloudProject = async () => ({ projectId: 'cloud-created' })`

          return undefined
        },
      },
    ],
    resolve: { alias: { '~': `${repositoryRoot}src` } },
    build: { write: false, minify: false, lib: { entry: fixtureId, formats: ['iife'], name: 'projectDashboardFixture' } },
  })

  const output = Array.isArray(result) ? result[0] : result

  if (!output || !('output' in output)) throw new Error('Expected one project dashboard bundle.')

  const styles = output.output.flatMap((chunk) => (
    chunk.type === 'asset' && chunk.fileName.endsWith('.css') ? [String(chunk.source)] : []
  ))

  return `<!doctype html><head><style>${styles.join('\n')}</style></head><body style="margin:0"><script>${output.output[0].code}</script>`
}

const stateSchema = z.object({
  renameDialog: z.boolean(),
  deleteDialog: z.boolean(),
  busy: z.boolean(),
  errorInDialog: z.boolean(),
  errorText: z.string(),
})

const localListStateSchema = z.object({
  text: z.string(),
  retryCount: z.number(),
  errorVisible: z.boolean(),
  loadingVisible: z.boolean(),
  projectVisible: z.boolean(),
  emptyVisible: z.boolean(),
})

test('dashboard project mutations stay busy and only close on success', async () => {
  const directory = `${evidenceDirectory}/dashboard`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const session = `project-dashboard-${crypto.randomUUID()}`
  const run = agentBrowser(session)

  const read = async <Schema extends z.ZodType>(schema: Schema, script: string) => (
    schema.parse(JSON.parse(await run('eval', `(async () => JSON.stringify(await ${script}))()`).then((text) => JSON.parse(text))))
  )

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', 'projectFixture.mount()')
    await run('eval', `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'New project')?.click()`)
    expect(await run('eval', `document.querySelector('[role=dialog]')?.textContent?.includes('This device only')`)).toContain('true')
    expect(JSON.parse(JSON.parse(await run('eval', `JSON.stringify(document.querySelector('[role=dialog] input')?.value)`)))).toBe('Untitled')
    await run('eval', `document.querySelector('[role=dialog] input').value = 'Named project'; document.querySelector('[role=dialog] input').dispatchEvent(new InputEvent('input', { bubbles: true }))`)
    await run('eval', `Array.from(document.querySelectorAll('[role=dialog] button')).find((button) => button.textContent?.trim() === 'Create project')?.click()`)
    await run('eval', `Array.from(document.querySelectorAll('[role=dialog] button')).find((button) => button.textContent?.trim() === 'Create project')?.click()`)
    expect(await read(z.object({ create: z.number() }), 'projectFixture.counts()')).toEqual({ create: 1 })
    expect(await read(z.object({ createOptions: z.object({ kind: z.string(), name: z.string() }) }), 'projectFixture.counts()')).toMatchObject({
      createOptions: { kind: 'local', name: 'Named project' },
    })
    await run('eval', `projectFixture.resolve('create', 'error')`)
    const createError = await run('eval', `document.body.innerText.includes('could not be created')`)
    expect(createError).toContain('true')
    await run('eval', `Array.from(document.querySelectorAll('[role=dialog] button')).find((button) => button.textContent?.trim() === 'Create project')?.click()`)
    await run('eval', `projectFixture.resolve('create', 'success')`)
    expect(await run('eval', `document.body.innerText.includes('Created project')`)).toContain('true')

    await run('eval', `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Rename')?.click()`)
    expect(JSON.parse(JSON.parse(await run('eval', `JSON.stringify(document.querySelector('[role=dialog] input')?.value)`)))).toBe('Other project')
    await run('eval', `document.querySelector('input')?.focus(); document.querySelector('input').value = 'Renamed'; document.querySelector('input').dispatchEvent(new InputEvent('input', { bubbles: true }))`)
    await run('eval', `document.querySelector('[role=dialog] input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
    await run('eval', `document.querySelector('[role=dialog] button[type=submit]')?.click()`)
    expect(await read(z.object({ rename: z.number() }), 'projectFixture.counts()')).toEqual({ rename: 1 })
    expect(await read(stateSchema, 'projectFixture.state()')).toMatchObject({ renameDialog: true, busy: true })
    await run('eval', `projectFixture.resolve('rename', 'error')`)
    expect(await read(stateSchema, 'projectFixture.state()')).toMatchObject({
      renameDialog: true,
      errorInDialog: true,
      errorText: 'This project could not be renamed.',
    })

    await run('eval', `document.querySelector('[role=dialog] input')?.focus(); document.querySelector('[role=dialog] input').value = 'Renamed'; document.querySelector('[role=dialog] input').dispatchEvent(new InputEvent('input', { bubbles: true }))`)
    await run('eval', `document.querySelector('[role=dialog] button[type=submit]')?.click()`)
    await run('eval', `projectFixture.resolve('rename', 'success')`)
    expect(await read(stateSchema, 'projectFixture.state()')).toMatchObject({ renameDialog: false })
    expect(await run('eval', `document.body.innerText.includes('Renamed')`)).toContain('true')

    await run('eval', `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Delete')?.click()`)
    await run('eval', `document.querySelector('[role=dialog] input')?.focus(); document.querySelector('[role=dialog] input').value = 'Renamed'; document.querySelector('[role=dialog] input').dispatchEvent(new InputEvent('input', { bubbles: true }))`)
    await run('eval', `document.querySelector('[role=dialog] button[type=submit]')?.click()`)
    await run('eval', `document.querySelector('[role=dialog] button[type=submit]')?.click()`)
    expect(await read(z.object({ delete: z.number() }), 'projectFixture.counts()')).toEqual({ delete: 1 })
    await run('eval', `projectFixture.resolve('delete', 'error')`)
    expect(await read(stateSchema, 'projectFixture.state()')).toMatchObject({
      deleteDialog: true,
      errorInDialog: true,
      errorText: 'This project could not be deleted.',
    })
    await run('eval', `document.querySelector('[role=dialog] button[type=submit]')?.click()`)
    await run('eval', `projectFixture.resolve('delete', 'success')`)
    expect(await read(stateSchema, 'projectFixture.state()')).toMatchObject({ deleteDialog: false })
    expect(await run('eval', `document.body.innerText.includes('Other project')`)).toContain('false')
    await Bun.write(`${directory}/result.json`, JSON.stringify({ callbacks: 'resolved status:error and status:success', create: 'passed', rename: 'passed', delete: 'passed' }))
    console.log(`Dashboard mutations Chromium evidence: ${directory}`)
  } finally {
    await run('close').catch(() => '')
  }
})

test('clicking the cloud card description selects cloud', async () => {
  const directory = `${evidenceDirectory}/cloud-card`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const session = `project-cloud-card-${crypto.randomUUID()}`
  const run = agentBrowser(session)

  const read = async <Schema extends z.ZodType>(schema: Schema, script: string) => (
    schema.parse(JSON.parse(await run('eval', `(async () => JSON.stringify(await ${script}))()`).then((text) => JSON.parse(text))))
  )

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', 'projectFixture.mount()')
    await run('eval', `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'New project')?.click()`)
    await run('eval', `Array.from(document.querySelectorAll('[role=dialog] span')).find((element) => element.textContent?.trim() === 'Can be shared')?.click()`)
    expect(await read(z.object({ cloudChecked: z.boolean() }), `({ cloudChecked: document.querySelector('[role=dialog] input[value=cloud]')?.checked === true })`)).toEqual({ cloudChecked: true })
    await run('eval', `Array.from(document.querySelectorAll('[role=dialog] button')).find((button) => button.textContent?.trim() === 'Create project')?.click()`)
    expect(await read(z.object({ create: z.number(), createOptions: z.object({ kind: z.string(), name: z.string() }) }), 'projectFixture.counts()')).toEqual({
      create: 1,
      createOptions: { kind: 'cloud', name: 'Untitled' },
    })
  } finally {
    await run('close').catch(() => '')
  }
})

test('local project listing exposes loading, retry, populated, and empty states', async () => {
  const directory = `${evidenceDirectory}/local-list`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const session = `project-local-list-${crypto.randomUUID()}`
  const run = agentBrowser(session)

  const read = async (script: string) => localListStateSchema.parse(
    JSON.parse(await run('eval', `(async () => JSON.stringify(await ${script}))()`).then((text) => JSON.parse(text))),
  )

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', 'projectFixture.mountLocal()')
    await run('eval', `projectFixture.rejectLocal(0)`)

    const failed = await read(`({
      text: document.body.innerText,
      retryCount: Array.from(document.querySelectorAll('button')).filter((button) => button.textContent?.trim() === 'Retry').length,
      errorVisible: document.body.innerText.includes('Local projects could not be loaded.'),
      loadingVisible: document.body.innerText.includes('Loading local projects...'),
      projectVisible: document.body.innerText.includes('Recovered project'),
      emptyVisible: document.body.innerText.includes('No local projects yet.'),
    })`)

    expect(failed).toMatchObject({ retryCount: 1, errorVisible: true, loadingVisible: false, projectVisible: false })
    await run('eval', `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Retry')?.click()`)
    await run('eval', `projectFixture.resolveLocal(1, [{ id: 'project:recovered', name: 'Recovered project', lastOpenedAt: 1 }])`)

    const populated = await read(`({
      text: document.body.innerText,
      retryCount: Array.from(document.querySelectorAll('button')).filter((button) => button.textContent?.trim() === 'Retry').length,
      errorVisible: document.body.innerText.includes('Local projects could not be loaded.'),
      loadingVisible: document.body.innerText.includes('Loading local projects...'),
      projectVisible: document.body.innerText.includes('Recovered project'),
      emptyVisible: document.body.innerText.includes('No local projects yet.'),
    })`)

    expect(populated).toMatchObject({ projectVisible: true, errorVisible: false, loadingVisible: false })
    await run('eval', `projectFixture.mountLocal()`)
    await run('eval', `projectFixture.resolveLocal(0, [])`)

    const empty = await read(`({
      text: document.body.innerText,
      retryCount: Array.from(document.querySelectorAll('button')).filter((button) => button.textContent?.trim() === 'Retry').length,
      errorVisible: document.body.innerText.includes('Local projects could not be loaded.'),
      loadingVisible: document.body.innerText.includes('Loading local projects...'),
      projectVisible: document.body.innerText.includes('Recovered project'),
      emptyVisible: document.body.innerText.includes('No local projects yet.'),
    })`)

    expect(empty).toMatchObject({ emptyVisible: true, projectVisible: false, errorVisible: false, loadingVisible: false })
  } finally {
    await run('close').catch(() => '')
  }
})

const moveButton = `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Move to cloud')`
const buttonNamed = (name: string) => `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === ${JSON.stringify(name)})`

test('a local project offers Move to cloud beside Back up now, disabled with a reason when signed out', async () => {
  const directory = `${evidenceDirectory}/move-signed-out`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-move-out-${crypto.randomUUID()}`)

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.mountCurrent({ signedIn: false, projects: [{ projectId: 'project:current', name: 'Current', mode: 'local-only' }] })`)
    expect(await run('eval', `${moveButton}?.disabled`)).toContain('true')
    expect(await run('eval', `document.body.innerText.includes('Sign in to move this project to the cloud')`)).toContain('true')
    expect(await run('eval', `${buttonNamed('Copy share link')}?.disabled`)).toContain('true')
    expect(await run('eval', `document.body.innerText.includes('Move to cloud to share this project')`)).toContain('true')
    expect(await run('eval', `${buttonNamed('Back up now')}?.nextElementSibling === ${moveButton}`)).toContain('true')
  } finally {
    await run('close').catch(() => '')
  }
})

test('signed in, Move to cloud starts the move; a moved project offers Open cloud project instead', async () => {
  const directory = `${evidenceDirectory}/move-signed-in`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-move-in-${crypto.randomUUID()}`)

  const read = async <Schema extends z.ZodType>(schema: Schema, script: string) => (
    schema.parse(JSON.parse(await run('eval', `(async () => JSON.stringify(await ${script}))()`).then((text) => JSON.parse(text))))
  )

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.mountCurrent({ signedIn: true, projects: [{ projectId: 'project:current', name: 'Current', mode: 'local-only' }] })`)
    expect(await run('eval', `${moveButton}?.disabled`)).toContain('false')
    await run('eval', `${moveButton}?.click()`)
    expect(await read(z.object({ move: z.number() }), 'projectFixture.counts()')).toEqual({ move: 1 })

    await run('eval', `projectFixture.mountCurrent({ signedIn: true, projects: [{ projectId: 'project:current', name: 'Current', mode: 'local-only' }], cloudMove: { status: 'moved', cloudProjectId: 'cloud-9' } })`)
    expect(await run('eval', `${moveButton} === undefined`)).toContain('true')
    await run('eval', `${buttonNamed('Open cloud project')}?.click()`)
    expect(await read(z.object({ opened: z.array(z.string()) }), 'projectFixture.counts()')).toEqual({ opened: ['cloud-9'] })
  } finally {
    await run('close').catch(() => '')
  }
})

test('the project list names each kind of project instead of printing the stored mode', async () => {
  const directory = `${evidenceDirectory}/labels`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-labels-${crypto.randomUUID()}`)

  await run('open', `file://${directory}/index.html`)

  try {
    const labelsFor = async (mode: string, cloudMove: string) => {
      await run('eval', `projectFixture.mountCurrent({ signedIn: true, projects: [
        { projectId: 'project:current', name: 'Current', mode: ${JSON.stringify(mode)} },
        { projectId: 'cloud-1', name: 'Cloud one' },
      ], cloudMove: { status: ${JSON.stringify(cloudMove)}, cloudProjectId: 'cloud-9' } })`)

      return JSON.parse(await run('eval', `JSON.stringify(document.body.innerText)`))
    }

    expect(await labelsFor('local-only', 'idle')).toContain('Local project')
    expect(await labelsFor('backup', 'idle')).toContain('Local · cloud backup')
    expect(await labelsFor('backup', 'moved')).toContain('Local · moved to cloud')
    expect(await labelsFor('backup', 'interrupted')).toContain('Moving to cloud...')
    expect(await labelsFor('backup', 'running')).toContain('Moving to cloud...')

    const text = await labelsFor('local-only', 'idle')

    expect(text).toContain('Cloud project')
    expect(text).not.toContain('local-only')
  } finally {
    await run('close').catch(() => '')
  }
})

test('a backup shell with no local entry is listed as a Cloud backup that can be restored; one held locally is listed once under its local label', async () => {
  const directory = `${evidenceDirectory}/backup-shell`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-backup-shell-${crypto.randomUUID()}`)

  const read = async <Schema extends z.ZodType>(schema: Schema, script: string) => (
    schema.parse(JSON.parse(await run('eval', `(async () => JSON.stringify(await ${script}))()`).then((text) => JSON.parse(text))))
  )

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.mountCurrent({ signedIn: true, projects: [
      { projectId: 'project:current', name: 'Held here', mode: 'backup' },
      { projectId: 'project:other-device', name: 'From laptop' },
    ] })`)

    const rows = await read(z.object({ held: z.number(), shell: z.number(), cloudBackup: z.number(), localBackup: z.number() }), `({
      held: document.body.innerText.split('Held here').length - 1,
      shell: document.body.innerText.split('From laptop').length - 1,
      cloudBackup: document.body.innerText.split('Cloud backup').length - 1,
      localBackup: document.body.innerText.split('Local · cloud backup').length - 1,
    })`)

    expect(rows).toEqual({ held: 2, shell: 1, cloudBackup: 1, localBackup: 2 })

    await run('eval', `projectFixture.mountCurrent({ signedIn: true, projects: [{ projectId: 'project:current', name: 'From laptop' }] })`)
    expect(await run('eval', `${buttonNamed('Restore cloud backup')}?.disabled`)).toContain('false')
    await run('eval', `${buttonNamed('Restore cloud backup')}?.click()`)
    expect(await read(z.object({ opened: z.array(z.string()) }), 'projectFixture.counts()')).toEqual({ opened: ['restore'] })
  } finally {
    await run('close').catch(() => '')
  }
})

// The button reads Copied after a copy.
const copyShareButton = `Array.from(document.querySelectorAll('button')).find((button) => ['Copy share link', 'Copied'].includes(button.textContent?.trim() ?? ''))`

test('an owner picks whether the copied share link can edit or only view, and members show their names', async () => {
  const directory = `${evidenceDirectory}/share-role`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-share-role-${crypto.randomUUID()}`)

  const read = async <Schema extends z.ZodType>(schema: Schema, script: string) => (
    schema.parse(JSON.parse(await run('eval', `(async () => JSON.stringify(await ${script}))()`).then((text) => JSON.parse(text))))
  )

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.mountCurrent({ signedIn: true, canManageSharing: true, currentProjectId: 'cloud-current', projects: [{ projectId: 'cloud-current', name: 'Current' }], members: [
      { userId: 'account-id-of-ada-0123456789', role: 'editor', name: 'Ada Guest' },
      { userId: 'account-id-of-unknown-0123456789', role: 'viewer' },
    ] })`)
    await run('eval', `${copyShareButton}?.click()`)
    await run('eval', `Array.from(document.querySelectorAll('label')).find((label) => label.textContent?.trim() === 'Can edit')?.click()`)
    await run('eval', `${copyShareButton}?.click()`)
    await run('eval', `Array.from(document.querySelectorAll('label')).find((label) => label.textContent?.trim() === 'Can view')?.click()`)
    await run('eval', `${copyShareButton}?.click()`)
    expect(await read(z.object({ shareRoles: z.array(z.string()) }), 'projectFixture.counts()')).toEqual({ shareRoles: ['viewer', 'editor', 'viewer'] })

    const text = await read(z.string(), 'document.body.innerText')

    expect(text).toContain('Ada Guest')
    expect(text).toContain('Unknown member')
    expect(text).not.toContain('account-id-of')
  } finally {
    await run('close').catch(() => '')
  }
})

test('local dashboard offers cloud creation only when signed in', async () => {
  const directory = `${evidenceDirectory}/local-auth`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const session = `project-local-auth-${crypto.randomUUID()}`
  const run = agentBrowser(session)

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.setSessionState('signed-in'); projectFixture.mountLocal()`)
    await run('eval', `projectFixture.resolveLocal(0, [{ id: 'project:one', name: 'Untitled', lastOpenedAt: 1 }])`)
    expect(await run('eval', `document.body.innerText.includes('Untitled')`)).toContain('true')
    expect(await run('eval', `document.body.innerText.includes('Sign in to create a cloud project')`)).toContain('false')
    await run('eval', `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'New project')?.click()`)
    expect(await run('eval', `document.querySelector('[role=dialog]')?.textContent?.includes('Cloud')`)).toContain('true')
    expect(JSON.parse(JSON.parse(await run('eval', `JSON.stringify(document.querySelector('[role=dialog] input')?.value)`)))).toBe('Untitled 2')

    await run('eval', `projectFixture.setSessionState('signed-out'); projectFixture.mountLocal()`)
    await run('eval', `projectFixture.resolveLocal(1, [])`)
    expect(await run('eval', `document.body.innerText.includes('Sign in to create a cloud project')`)).toContain('true')
  } finally {
    await run('close').catch(() => '')
  }
})

test('local dashboard disables New project and hides the sign-out hint while the session is pending', async () => {
  const directory = `${evidenceDirectory}/local-session-pending`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-local-pending-${crypto.randomUUID()}`)

  const read = async <Schema extends z.ZodType>(schema: Schema, script: string) => (
    schema.parse(JSON.parse(await run('eval', `(async () => JSON.stringify(await ${script}))()`).then((text) => JSON.parse(text))))
  )

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.setSessionState('pending'); projectFixture.mountLocal()`)
    await run('eval', `projectFixture.resolveLocal(0, [])`)
    expect(await run('eval', `document.body.innerText.includes('Sign in to create a cloud project')`)).toContain('false')
    expect(await run('eval', `${buttonNamed('New project')}?.disabled`)).toContain('true')
    await run('eval', `${buttonNamed('New project')}?.click()`)
    expect(await read(z.object({ opened: z.array(z.string()) }), 'projectFixture.counts()')).toEqual({ opened: [] })

    await run('eval', `projectFixture.setSessionState('signed-in')`)
    expect(await run('eval', `${buttonNamed('New project')}?.disabled`)).toContain('false')
    await run('eval', `${buttonNamed('New project')}?.click()`)
    expect(await run('eval', `document.querySelector('[role=dialog]')?.textContent?.includes('Cloud')`)).toContain('true')
  } finally {
    await run('close').catch(() => '')
  }
})

test('landing dashboard lists signed-in cloud projects and opens the selected project', async () => {
  const directory = `${evidenceDirectory}/landing-cloud-projects`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-landing-cloud-${crypto.randomUUID()}`)

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.setCloudProjects([{ projectId: 'cloud-one', name: 'Cloud one' }]); projectFixture.setSessionState('signed-in'); projectFixture.mountLocal()`)
    await run('eval', `projectFixture.resolveLocal(0, [])`)
    expect(await run('eval', `document.body.innerText.includes('Cloud one')`)).toContain('true')
    await run('eval', `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Open')?.click()`)
    expect(await run('eval', `projectFixture.counts().opened[0]`)).toContain('cloud-one')
  } finally {
    await run('close').catch(() => '')
  }
})

test('landing dashboard hides cloud projects while signed out or session is pending', async () => {
  const directory = `${evidenceDirectory}/landing-cloud-session`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-landing-cloud-session-${crypto.randomUUID()}`)

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.setCloudProjects([{ projectId: 'cloud-one', name: 'Cloud one' }]); projectFixture.setSessionState('signed-out'); projectFixture.mountLocal()`)
    await run('eval', `projectFixture.resolveLocal(0, [])`)
    expect(await run('eval', `document.body.innerText.includes('Projects')`)).toContain('false')
    await run('eval', `projectFixture.setSessionState('signed-in'); projectFixture.mountLocal()`)
    await run('eval', `projectFixture.resolveLocal(1, [])`)
    expect(await run('eval', `document.body.innerText.includes('Cloud one')`)).toContain('true')
    await run('eval', `projectFixture.setSessionState('pending')`)
    expect(await run('eval', `document.body.innerText.includes('Cloud one')`)).toContain('false')
    expect(await run('eval', `document.body.innerText.includes('Sign in to create a cloud project')`)).toContain('false')
  } finally {
    await run('close').catch(() => '')
  }
})

test('model dashboard hides the sign-out hint while the session is pending', async () => {
  const directory = `${evidenceDirectory}/model-session-pending`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-model-pending-${crypto.randomUUID()}`)

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.mount(); projectFixture.setSessionState('pending')`)
    expect(await run('eval', `document.body.innerText.includes('Sign in to create a cloud project')`)).toContain('false')
  } finally {
    await run('close').catch(() => '')
  }
})

test('local dashboard shows the sign-out hint and creates a local project when signed out or when the session errored', async () => {
  const directory = `${evidenceDirectory}/local-session-signed-out`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-local-signed-out-${crypto.randomUUID()}`)

  const read = async <Schema extends z.ZodType>(schema: Schema, script: string) => (
    schema.parse(JSON.parse(await run('eval', `(async () => JSON.stringify(await ${script}))()`).then((text) => JSON.parse(text))))
  )

  await run('open', `file://${directory}/index.html`)

  try {
    for (const state of ['signed-out', 'error']) {
      await run('eval', `projectFixture.setSessionState('${state}'); projectFixture.mountLocal()`)
      await run('eval', `projectFixture.resolveLocal(0, [])`)
      expect(await run('eval', `document.body.innerText.includes('Sign in to create a cloud project')`)).toContain('true')
      expect(await run('eval', `${buttonNamed('New project')}?.disabled`)).toContain('false')
      await run('eval', `${buttonNamed('New project')}?.click()`)
      expect(await read(z.object({ opened: z.array(z.string()) }), 'new Promise((resolve) => setTimeout(resolve)).then(() => projectFixture.counts())')).toEqual({ opened: ['project:local'] })
    }
  } finally {
    await run('close').catch(() => '')
  }
})

const longName = 'Z'.repeat(200)

// Every Rename, Delete and Open button of the list, plus the horizontal overflow of the view's scroll area, as the page lays them out.
const rowActionLayout = `(() => {
  const actions = Array.from(document.querySelectorAll('button')).filter((button) => ['Open', 'Rename', 'Delete'].includes(button.textContent?.trim() ?? ''))
  const scroller = actions[0]?.closest('.overflow-y-auto')

  return {
    actionCount: actions.length,
    actionsInsideWindow: actions.every((button) => button.getBoundingClientRect().right <= (button.closest('article, section')?.getBoundingClientRect().right ?? 0) + 0.5),
    scrollsSideways: scroller ? scroller.scrollWidth > scroller.clientWidth : true,
    namedWithTooltip: Array.from(document.querySelectorAll('[title]')).some((element) => element.getAttribute('title') === ${JSON.stringify(longName)} && getComputedStyle(element).textOverflow === 'ellipsis'),
  }
})()`

const rowActionLayoutSchema = z.object({ actionCount: z.number(), actionsInsideWindow: z.boolean(), scrollsSideways: z.boolean(), namedWithTooltip: z.boolean() })

test('a 200-character project name is truncated with a tooltip and never pushes the row buttons out of view', async () => {
  const directory = `${evidenceDirectory}/long-project-name`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-long-name-${crypto.randomUUID()}`)

  const read = async (script: string) => rowActionLayoutSchema.parse(
    JSON.parse(await run('eval', `JSON.stringify(${script})`).then((text) => JSON.parse(text))),
  )

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.mountCurrent({ signedIn: true, projects: [{ projectId: 'project:current', name: ${JSON.stringify(longName)}, mode: 'local-only' }] })`)
    expect(await read(rowActionLayout)).toEqual({ actionCount: 3, actionsInsideWindow: true, scrollsSideways: false, namedWithTooltip: true })

    await run('eval', `projectFixture.mountLocal(); projectFixture.resolveLocal(0, [{ id: 'project:local', name: ${JSON.stringify(longName)}, lastOpenedAt: 1 }])`)
    expect(await read(rowActionLayout)).toEqual({ actionCount: 2, actionsInsideWindow: true, scrollsSideways: false, namedWithTooltip: true })

    await run('eval', `projectFixture.setCloudProjects([{ projectId: 'cloud-long', name: ${JSON.stringify(longName)} }]); projectFixture.setSessionState('signed-in'); projectFixture.mountLocal(); projectFixture.resolveLocal(0, [])`)
    expect(await read(rowActionLayout)).toEqual({ actionCount: 1, actionsInsideWindow: true, scrollsSideways: false, namedWithTooltip: true })
  } finally {
    await run('close').catch(() => '')
  }
})

test('the delete dialog wraps a 200-character project name inside the dialog', async () => {
  const directory = `${evidenceDirectory}/long-project-name-delete`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`project-long-name-delete-${crypto.randomUUID()}`)

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `projectFixture.mountCurrent({ signedIn: true, projects: [{ projectId: 'project:current', name: ${JSON.stringify(longName)}, mode: 'local-only' }] })`)
    await run('eval', `${buttonNamed('Delete')}?.click()`)
    expect(await run('eval', `(() => { const dialog = document.querySelector('[role=dialog]'); return dialog !== null && dialog.scrollWidth <= dialog.clientWidth && Array.from(dialog.querySelectorAll('*')).every((element) => element.getBoundingClientRect().right <= dialog.getBoundingClientRect().right + 0.5) })()`)).toContain('true')
  } finally {
    await run('close').catch(() => '')
  }
})
