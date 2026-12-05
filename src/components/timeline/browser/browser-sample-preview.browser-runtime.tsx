import { render } from '@solidjs/web'
import { createSignal, flush } from 'solid-js'
import '~/index.css'
import { useTimelineKeyboard } from '~/hooks/useTimelineKeyboard'
import { TimelineLeftBrowser } from '~/components/timeline/browser/timeline-left-browser'
import { createBrowserSamplePreview } from '~/lib/timeline-browser/browser-sample-preview'
import type { BrowserItem, BrowserSection, TimelineLeftBrowserModel } from '~/lib/timeline-browser/browser-types'
import type { SampleDragReference } from '~/lib/sample-drag-data'

const audioContext = new AudioContext()
const log: string[] = []
let sourceCount = 0
let inserts = 0
let dragStarts = 0
let transportToggles = 0

// Real nodes, with start/stop recorded so the test can see which source the browser started.
const spyContext = {
  destination: audioContext.destination,
  createGain: () => audioContext.createGain(),
  createBufferSource: () => {
    const source = audioContext.createBufferSource()
    const id = ++sourceCount
    const start = source.start.bind(source)
    const stop = source.stop.bind(source)
    source.start = () => { log.push(`start:${id}`); start() }

    source.stop = () => { log.push(`stop:${id}`); stop() }

    return source
  },
}

const names = ['kick', 'snare']

const items: BrowserItem[] = names.map((name) => ({
  id: `default:${name}`, source: 'default', category: 'sample', label: name, subtitle: name, searchText: name,
}))

const samples = new Map<string, SampleDragReference>(names.map((name) => [
  `default:${name}`, { url: `https://samples.test/${name}.wav`, name, assetKey: `asset:default:${name}`, sourceKind: 'upload' },
]))

const sections: BrowserSection[] = [{ id: 'default-samples', label: 'Default', leafCount: items.length, rows: items.map((item) => ({ kind: 'leaf', item })) }]
const [previewEnabled, setPreviewEnabled] = createSignal(true)

const preview = createBrowserSamplePreview({
  enabled: previewEnabled,
  context: async () => spyContext,
  load: async () => audioContext.createBuffer(1, audioContext.sampleRate * 60, audioContext.sampleRate),
})

const emptyByTab = <Value,>(value: Value) => ({ assets: value, effects: value, 'midi-instruments': value })

const model: TimelineLeftBrowserModel = {
  open: true,
  widthPx: 280,
  activeTab: 'assets',
  searchQueryByTab: emptyByTab(''),
  scrollTopByTab: emptyByTab(0),
  treeExpansionByTab: emptyByTab({}),
  assets: {
    sections: () => sections,
    folderOptions: () => [],
    renameFolderInline: { folderId: () => null, name: () => '', busy: () => false, setName: () => {}, onConfirm: () => {}, onCancel: () => {} },
    onInsert: () => { inserts += 1 },
    onDragStart: () => { dragStarts += 1 },
    onCreateFolder: () => {},
    onRenameFolder: () => {},
    onDeleteFolder: () => {},
    onMoveSampleToFolder: () => {},
    sampleFolderId: () => undefined,
    folderSampleCount: () => 0,
    preview: {
      enabled: previewEnabled,
      onToggle: () => {
        if (previewEnabled()) preview.stop()
        setPreviewEnabled(!previewEnabled())
      },
      onSelect: (itemId, options) => {
        const sample = samples.get(itemId)

        if (sample) void preview.select(itemId, sample, options?.force)
      },
      stop: preview.stop,
    },
  },
  devices: { effectSections: () => [], instrumentSections: () => [], dragSession: () => undefined, onAddEffect: () => {}, onAddInstrument: () => {}, onDevicePointerDown: () => {} },
  onToggle: () => {},
  onSelectTab: () => {},
  onSearchQueryChange: () => {},
  onScrollTopChange: () => {},
  onTreeRowExpandedChange: () => {},
  onResizePointerDown: () => {},
}

const host = document.createElement('main')

host.style.cssText = 'height:400px;display:flex'

document.body.append(host)

const noop = () => {}

// The production window-capture handler, so Space reaches the browser exactly as it does in the app.
const Fixture = () => {
  useTimelineKeyboard({
    enabled: () => true,
    onSpace: () => { transportToggles += 1 },
    onContinuePlayback: noop,
    onDelete: noop,
    onDuplicate: noop,
    onSplit: noop,
    onConsolidate: noop,
    onSelectAllClips: noop,
    onCopy: () => false,
    onPaste: () => false,
    onAddAudioTrack: noop,
    onAddReturnTrack: noop,
    onAddGroupTrack: noop,
    onGroupSelectedTracks: noop,
    onUngroupSelectedTrack: noop,
    onAddInstrumentTrack: noop,
    onOpenExport: noop,
    onFreezeTrack: noop,
    onToggleFollow: noop,
    onToggleLoop: noop,
    onLocateStart: noop,
    onLocateEnd: noop,
    onNudgeClips: () => false,
    onNavigateClips: () => false,
    executeExtensionShortcut: () => false,
    onUndo: noop,
    onRedo: noop,
  })

  return <TimelineLeftBrowser browser={model} />
}

const outside = document.createElement('button')

outside.id = 'outside'

outside.textContent = 'Outside'

document.body.append(outside)

render(() => <Fixture />, host)

flush()

Object.defineProperty(window, '__previewFixture', { value: { log: () => log.join(','), transportToggles: () => transportToggles, inserts: () => inserts, dragStarts: () => dragStarts } })

Object.defineProperty(window, '__browserFixtureReady', { value: true })
