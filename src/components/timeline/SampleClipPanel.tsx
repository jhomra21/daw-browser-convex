import { For, type Component, createEffect, createMemo, createSignal, untrack } from 'solid-js'
import { isStretchQualityWarning, type AudioEngine, type AudioStretchRenderState } from '@daw-browser/audio-engine/audio-engine'
import type { AudioWarp, Clip } from '@daw-browser/timeline-core/types'
import { dbToLinearGain, linearGainToDb } from '@daw-browser/shared'
import type { BpmDetectionService, BpmSuggestionState } from '~/lib/bpm-detection-service'
import { buildNextAudioWarp } from '~/lib/audio-warp-patch'

type SampleClipPanelProps = {
  audioEngine: AudioEngine
  sample: {
    clip: Clip
    projectBpm: number
    bpmDetection: BpmDetectionService
    ensureClipBuffer: (clipId: string, sampleUrl?: string) => Promise<void>
    canWrite: boolean
    // Why the panel cannot edit this clip, when its track is frozen.
    lockedReason?: string
    onWarpChange: (clip: Clip, audioWarp: AudioWarp) => Promise<boolean> | boolean | void
    onGainChange: (gain: number) => Promise<boolean> | boolean | void
  }
}

const resolveSourceBpm = (clip: Clip, projectBpm: number) => clip.audioWarp?.sourceBpm ?? projectBpm

const SampleClipPanel: Component<SampleClipPanelProps> = (props) => {
  const sourceBpm = createMemo(() => resolveSourceBpm(props.sample.clip, props.sample.projectBpm))
  const sourceBeatOffset = createMemo(() => props.sample.clip.audioWarp?.sourceBeatOffset ?? 0)
  const markerWarpActive = createMemo(() => (props.sample.clip.audioWarp?.markers?.length ?? 0) >= 2)
  const ratio = createMemo(() => props.sample.projectBpm / sourceBpm())
  const [renderState, setRenderState] = createSignal<AudioStretchRenderState>({ status: 'idle' })
  const [bpmState, setBpmState] = createSignal<BpmSuggestionState>({ status: 'idle' })

  const bpmFailureMessage = createMemo(() => {
    const state = bpmState()

    return state.status === 'failed' ? state.message : ''
  })

  const bpmSuggestion = createMemo(() => {
    const state = bpmState()

    return state.status === 'suggested' || state.status === 'applied' ? state : null
  })

  const stretchWarning = createMemo(() => (
    props.sample.clip.audioWarp?.enabled === true
    && props.sample.clip.audioWarp.mode === 'stretch'
    && isStretchQualityWarning(ratio())
  ))

  const stretchEnabled = createMemo(() => props.sample.clip.audioWarp?.enabled === true && props.sample.clip.audioWarp.mode === 'stretch')
  const gainDb = createMemo(() => linearGainToDb(props.sample.clip.gain ?? 1))
  const gainLabel = createMemo(() => Number.isFinite(gainDb()) ? `${gainDb().toFixed(1)} dB` : '-inf dB')

  const stretchStatusText = createMemo(() => {
    if (!stretchEnabled()) return ''
    const state = renderState()

    if (state.status === 'ready') return 'Stretch render ready.'

    if (state.status === 'rendering') return 'Rendering Stretch. Re-Pitch fallback is playing until ready.'

    if (state.status === 'failed') return `Stretch render failed. Re-Pitch fallback is playing.${state.error ? ` ${state.error.message}` : ''}`

    return 'Stretch render will start on playback or export.'
  })

  const syncBpmState = () => setBpmState(props.sample.bpmDetection.getState(props.sample.clip.id))

  createEffect(
    () => stretchEnabled() ? { audioEngine: props.audioEngine, clip: props.sample.clip } : undefined,
    (stretch) => {
      if (!stretch) {
        setRenderState({ status: 'idle' })

        return
      }

      stretch.audioEngine.ensureStretchRender(stretch.clip)
      setRenderState(stretch.audioEngine.getStretchRenderState(stretch.clip))
    },
  )

  createEffect(
    () => props.audioEngine,
    (audioEngine) => {
      const unsubscribe = audioEngine.subscribeStretchRenderState(() => {
        untrack(() => setRenderState(props.audioEngine.getStretchRenderState(props.sample.clip)))
      })

      return unsubscribe
    },
  )

  createEffect(
    () => props.sample.bpmDetection.getState(props.sample.clip.id),
    (bpmState) => {
      setBpmState(bpmState)
    },
  )

  createEffect(
    () => props.sample.bpmDetection,
    (bpmDetection) => untrack(() => bpmDetection.subscribe(syncBpmState)),
  )

  const commit = (patch: Partial<AudioWarp>) => {
    const sample = props.sample
    const clip = sample.clip
    const audioWarp = buildNextAudioWarp(sample.projectBpm, clip.audioWarp, { sourceBpm: sourceBpm(), ...patch })

    if (audioWarp) return sample.onWarpChange(clip, audioWarp)

    return false
  }

  return (
    <section class={["flex h-full min-w-72 flex-col gap-1.5 bg-background px-3 py-2 text-foreground", props.sample.lockedReason && "opacity-60"]}>
      {props.sample.lockedReason && (
        <div data-frozen-clip-lock class="text-xs text-muted-foreground">{props.sample.lockedReason}</div>
      )}
      <div class="flex items-center justify-between gap-3">
        <div>
          <div class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Sample</div>
          <div class="max-w-48 truncate text-sm text-foreground">{props.sample.clip.name}</div>
        </div>
        <label class="flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={props.sample.clip.audioWarp?.enabled ?? false}
            disabled={!props.sample.canWrite}
            onChange={(event) => commit({ enabled: event.currentTarget.checked })}
          />
          Warp
        </label>
      </div>
      <div class="grid grid-cols-4 items-end gap-1.5 text-xs">
        <label class="flex flex-col gap-1 text-muted-foreground">
          Source BPM
          <input
            class="h-6 w-20 border border-border bg-app-surface px-2 text-foreground disabled:opacity-50"
            type="number"
            min="1"
            step="0.01"
            value={sourceBpm()}
            disabled={!props.sample.canWrite}
            onChange={(event) => {
              const value = event.currentTarget.valueAsNumber

              if (Number.isFinite(value) && value > 0) commit({ sourceBpm: value })
            }}
          />
        </label>
        <div class="flex flex-col gap-1 text-muted-foreground">
          Project BPM
          <div class="flex h-6 w-20 items-center border border-border bg-app-surface px-2 text-foreground">
            {props.sample.projectBpm.toFixed(2)}
          </div>
        </div>
        <div class="flex flex-col gap-1 text-muted-foreground">
          Ratio
          <div class="flex h-6 w-20 items-center border border-border bg-app-surface px-2 text-foreground">
            {ratio().toFixed(3)}x
          </div>
        </div>
        <div class="flex flex-col gap-1 text-muted-foreground">
          Mode
          <select
            class="h-6 w-24 border border-border bg-app-surface px-2 text-foreground disabled:opacity-50"
            value={props.sample.clip.audioWarp?.mode ?? 'repitch'}
            disabled={!props.sample.canWrite}
            onChange={(event) => commit({ mode: event.currentTarget.value === 'stretch' ? 'stretch' : 'repitch' })}
          >
            <option value="repitch">Re-Pitch</option>
            <option value="stretch">Stretch</option>
          </select>
        </div>
      </div>
      {stretchWarning() && (
        <div class="text-xs text-amber-300">
          Stretch quality is best between 0.75x and 1.33x. Playback falls back to Re-Pitch until rendering is ready.
        </div>
      )}
      {stretchEnabled() && (
        <div class={renderState().status === 'failed' ? 'text-xs text-red-300' : 'text-xs text-muted-foreground'}>
          {stretchStatusText()}
        </div>
      )}
      {props.sample.clip.audioWarp?.enabled === true && (
        <div class="flex items-end gap-2 border-t border-border pt-1.5 text-xs">
          <label class="flex flex-col gap-1 text-muted-foreground">
            Beat Offset
            <input
              class="h-6 w-24 border border-border bg-app-surface px-2 text-foreground disabled:opacity-50"
              type="number"
              min="-16"
              max="16"
              step="0.001"
              value={sourceBeatOffset()}
              disabled={!props.sample.canWrite || markerWarpActive()}
              onChange={(event) => {
                const value = event.currentTarget.valueAsNumber

                if (Number.isFinite(value)) commit({ sourceBeatOffset: value })
              }}
            />
            {markerWarpActive() && <span class="text-[10px] text-muted-foreground">Using warp markers</span>}
          </label>
          {sourceBeatOffset() !== 0 && (
            <button
              class="h-6 border border-border px-2 text-foreground disabled:opacity-50"
              type="button"
              disabled={!props.sample.canWrite || markerWarpActive()}
              onClick={() => commit({ sourceBeatOffset: 0 })}
            >
              Reset
            </button>
          )}
        </div>
      )}
      <div class="flex flex-col gap-1 border-t border-border pt-1.5 text-xs text-muted-foreground">
        <div class="flex items-center justify-between gap-2">
          <span>Auto BPM</span>
          <button
            class="h-6 border border-border px-2 text-foreground disabled:opacity-50"
            type="button"
            disabled={bpmState().status === 'analyzing'}
            onClick={() => {
              const sample = props.sample
              const clip = sample.clip
              const bpmDetection = sample.bpmDetection
              void sample.ensureClipBuffer(clip.id, clip.sampleUrl).then(() => bpmDetection.analyzeClip({
                clip,
                canWrite: sample.canWrite,
                autoApply: (audioWarp) => Promise.resolve(sample.onWarpChange(clip, audioWarp)).then((value) => value !== false),
              }))
            }}
          >
            Analyze
          </button>
        </div>
        {bpmState().status === 'analyzing' && <div>Analyzing loop tempo…</div>}
        {bpmState().status === 'failed' && <div class="text-red-300">{bpmFailureMessage()}</div>}
        {bpmSuggestion() && (
          <div class="flex flex-col gap-1">
            <div>
              Suggested {bpmSuggestion()?.result.bpm.toFixed(2)} BPM, confidence {((bpmSuggestion()?.result.confidence ?? 0) * 100).toFixed(0)}%.
              {bpmState().status === 'applied' ? ' Applied.' : ''}
            </div>
            <div>
              Alternatives: <For each={bpmSuggestion()?.result.alternatives}>{(item, index) => (
                <span>{index() > 0 ? ', ' : ''}{item.bpm.toFixed(2)}</span>
              )}</For>
            </div>
            {bpmState().status === 'suggested' && (
              <button
                class="h-6 w-fit border border-border px-2 text-foreground disabled:opacity-50"
                type="button"
                disabled={!props.sample.canWrite}
                onClick={() => {
                  const state = bpmState()

                  if (state.status !== 'suggested') return
                  const sample = props.sample
                  const clip = sample.clip
                  const bpmDetection = sample.bpmDetection

                  const audioWarp = buildNextAudioWarp(sample.projectBpm, clip.audioWarp, {
                    enabled: true,
                    sourceBpm: state.result.bpm,
                    mode: 'stretch',
                  })

                  if (!audioWarp) return
                  void Promise.resolve(sample.onWarpChange(clip, audioWarp)).then((value) => {
                    if (value !== false) bpmDetection.markApplied(clip.id)
                  })
                }}
              >
                Apply Source BPM
              </button>
            )}
          </div>
        )}
      </div>
      <div class="flex flex-col gap-1 border-t border-border pt-1.5 text-xs text-muted-foreground">
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold uppercase tracking-wide text-muted-foreground">Clip Gain</span>
          <span>{gainLabel()}</span>
        </div>
        <input
          type="range"
          min="-60"
          max="6.02"
          step="0.1"
          value={Number.isFinite(gainDb()) ? gainDb() : -60}
          disabled={!props.sample.canWrite}
          onChange={(event) => {
            const db = Number(event.currentTarget.value)
            props.sample.onGainChange(db <= -60 ? 0 : dbToLinearGain(db))
          }}
        />
      </div>
    </section>
  )
}

export default SampleClipPanel
