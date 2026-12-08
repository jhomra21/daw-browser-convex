import { createSignal, onCleanup, Show, type Accessor } from 'solid-js'
import type { JSX } from '@solidjs/web'

const NOTICE_DURATION_MS = 5000

type TimelineNoticeState = { text: string; durationMs: number }

// One timer, restarted by each message and cleared on dispose: it is the only way to take a message away without the user
// dismissing it, and the CSS fade (timeline-notice in index.css) runs for the same duration, so the text is gone when it ends.
export function createTimelineNotice(options: { durationMs?: number } = {}) {
  const durationMs = options.durationMs ?? NOTICE_DURATION_MS
  const [state, setState] = createSignal<TimelineNoticeState>()
  let timer: ReturnType<typeof setTimeout> | undefined

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }

  onCleanup(clearTimer)

  return {
    message: state,
    show: (text: string) => {
      clearTimer()
      setState({ text, durationMs })
      timer = setTimeout(() => setState(undefined), durationMs)
    },
  }
}

// The live region stays mounted so a screen reader hears the first message; a new object per message restarts the fade.
export function TimelineNotice(props: { message: Accessor<TimelineNoticeState | undefined> }): JSX.Element {
  return (
    <div role="status" aria-live="polite" class="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2">
      <Show when={props.message()} keyed>
        {(notice) => <span class="timeline-notice block border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md" style={{ "animation-duration": `${notice.durationMs}ms` }}>{notice.text}</span>}
      </Show>
    </div>
  )
}
