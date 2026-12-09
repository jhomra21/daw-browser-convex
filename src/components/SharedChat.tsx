import { type Component, For, Show, createSignal, createEffect, onCleanup } from 'solid-js'
import { convexApi, convexClient, useConvexQuery } from '~/lib/convex'
import { useSessionQuery } from '~/lib/session'
import { cn } from '~/lib/utils'
import type { FunctionReturnType } from 'convex/server'

export type SharedChatProps = {
  isOpen: boolean
  onClose: () => void
  projectId?: string
  userId?: string
  bottomOffsetPx?: number
}

type MessageRow = FunctionReturnType<typeof convexApi.sharedChat.listLatest>[number]

const BOTTOM_PANEL_GAP_PX = 8

// Room above the panel that stays clear for the transport bar (about 45px tall).
const TRANSPORT_CLEARANCE_PX = 56

const RATE_LIMIT_MAX = 5
const RATE_LIMIT_WINDOW_MS = 10_000

const SharedChat: Component<SharedChatProps> = (props) => {
  const bottomPx = () => (props.bottomOffsetPx ?? 0) + BOTTOM_PANEL_GAP_PX
  const session = useSessionQuery()
  const displayName = () => session.data?.user.name

  // Client-side rate limiter state (timestamps in ms of recent sends)
  let recentSends: number[] = []
  const [rateError, setRateError] = createSignal<string>('')
  let rateErrorTimer: number | null = null

  const [input, setInput] = createSignal('')
  let textareaRef: HTMLTextAreaElement | undefined
  let bottomAnchorRef: HTMLDivElement | undefined

  // Real-time latest messages for the room (bounded)
  const messagesQ = useConvexQuery(
    convexApi.sharedChat.listLatest,
    () => props.projectId && props.userId ? { projectId: props.projectId, limit: 200 } : null,
    () => ['shared-chat', props.projectId, props.userId]
  )

  const messages = (): MessageRow[] => {
    return Array.isArray(messagesQ.data) ? messagesQ.data : []
  }

  createEffect(
    () => props.isOpen,
    (isOpen) => {
      if (isOpen) {
        queueMicrotask(() => { try { textareaRef?.focus() } catch {} })
      }
    },
  )

  function scrollToBottom() {
    const el = bottomAnchorRef

    if (!el) return

    try { el.scrollIntoView({ behavior: 'auto', block: 'end' }) } catch {}
  }

  createEffect(
    () => {
      if (!props.isOpen) return false
      void messages().length

      return true
    },
    (shouldScroll) => {
      if (!shouldScroll) return
      requestAnimationFrame(() => requestAnimationFrame(() => scrollToBottom()))
    },
  )

  onCleanup(() => {
    if (rateErrorTimer) { clearTimeout(rateErrorTimer); rateErrorTimer = null }
  })

  function canSendNow(): { ok: true } | { ok: false; waitMs: number } {
    const now = Date.now()
    recentSends = recentSends.filter(t => now - t < RATE_LIMIT_WINDOW_MS)

    if (recentSends.length >= RATE_LIMIT_MAX) {
      const oldest = recentSends[0]
      const waitMs = RATE_LIMIT_WINDOW_MS - (now - oldest)

      return { ok: false, waitMs: Math.max(0, waitMs) }
    }

    return { ok: true }
  }

  async function send() {
    const rid = props.projectId
    const uid = props.userId

    if (!rid || !uid) return
    const content = input().trim()

    if (!content) return

    const gate = canSendNow()

    if (!gate.ok) {
      const secs = Math.ceil(gate.waitMs / 1000)
      setRateError(`Slow down — try again in ${secs}s`)

      if (rateErrorTimer) { clearTimeout(rateErrorTimer); rateErrorTimer = null }

      rateErrorTimer = window.setTimeout(() => setRateError(''), 1500)

      return
    }

    try {
      await convexClient.mutation(convexApi.sharedChat.send, {
        projectId: rid,
        content,
        senderName: displayName(),
      })
      recentSends.push(Date.now())
      setInput('')
      // Scroll will be driven by subscription update
    } catch {
      setRateError('Failed to send')

      if (rateErrorTimer) { clearTimeout(rateErrorTimer); rateErrorTimer = null }

      rateErrorTimer = window.setTimeout(() => setRateError(''), 1500)
    }
  }

  function onKeyDown(e: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void send()
    }
  }

  return (
    <Show when={props.isOpen}>
      <div
        class="pointer-events-auto fixed left-[25.25rem] z-50 flex h-[28.75rem] w-[23.75rem] max-w-[calc(100vw-25.25rem)] flex-col border-l border-t border-border bg-popover"
        style={{
          bottom: `${bottomPx()}px`,
          "max-height": `calc(100dvh - ${bottomPx() + TRANSPORT_CLEARANCE_PX}px)`,
        }}
      >
        <div class="flex items-center justify-between border-b border-border px-3 py-2">
          <div class="text-sm font-semibold text-popover-foreground">Room Chat</div>
          <div class="flex items-center gap-2">
            <Show when={rateError()}>
              <div class="text-xs text-warning-foreground">{rateError()}</div>
            </Show>
            <button class="text-muted-foreground hover:text-foreground" onClick={() => props.onClose()}>✕</button>
          </div>
        </div>
        <div class="flex-1 overflow-y-auto px-3 py-2" ref={() => { try { if (props.isOpen) requestAnimationFrame(() => requestAnimationFrame(() => scrollToBottom())) } catch {} }}>
          <div class="min-h-full flex flex-col justify-end space-y-2">
            <For each={messages()}>{(m) => (
              <div class="text-left">
                <div class="inline-block max-w-[90%] bg-muted px-2 py-1 text-sm text-foreground">
                  <div class="mb-0.5 text-2xs text-muted-foreground">{m.senderName || m.senderUserId}</div>
                  <div>{m.content}</div>
                </div>
              </div>
            )}</For>
            <div ref={el => (bottomAnchorRef = el)} />
          </div>
        </div>
        <div class="border-t border-border p-2">
          <textarea
            class="h-[4.5rem] w-full resize-none bg-muted p-2 text-sm text-foreground outline-none placeholder:text-muted-foreground"
            placeholder={props.userId ? 'Type a message…' : 'Sign in to chat'}
            disabled={!props.userId}
            value={input()}
            onInput={(e) => setInput(e.currentTarget.value)}
            onKeyDown={onKeyDown}
            ref={el => (textareaRef = el)}
          />
          <div class="flex justify-end pt-2">
            <button
              disabled={!props.userId}
              class={cn(
                'border border-border bg-primary px-3 py-1 text-sm text-primary-foreground hover:bg-primary/90',
                !props.userId && 'opacity-50',
              )}
              onClick={() => void send()}
            >
              Send
            </button>
          </div>
        </div>
      </div>
    </Show>
  )
}

export default SharedChat
