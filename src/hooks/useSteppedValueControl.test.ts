import { describe, expect, test } from 'bun:test'
import { createRoot } from 'solid-js'
import { knobValueFromDrag } from '~/components/ui/knob'
import { useDrag } from './useDrag'
import { useSteppedValueControl } from './useSteppedValueControl'
import { installGlobals } from '~/test-support/install-globals'

type ListenerEntry = {
  listener: (event: PointerLifecycleEvent) => void
  capture: boolean
}

type PointerLifecycleEvent = PointerEvent

const capturesEvents = (options?: boolean | EventListenerOptions) => (
  options === true || (options !== false && options?.capture === true)
)

class CapturedPointerWindow {
  private readonly listeners = new Map<string, ListenerEntry[]>()

  addEventListener(type: string, listener: (event: PointerLifecycleEvent) => void, options?: boolean | AddEventListenerOptions) {
    const entries = this.listeners.get(type) ?? []
    entries.push({
      listener,
      capture: capturesEvents(options),
    })
    this.listeners.set(type, entries)
  }

  removeEventListener(type: string, listener: (event: PointerLifecycleEvent) => void, options?: boolean | EventListenerOptions) {
    const capture = capturesEvents(options)
    const entries = this.listeners.get(type) ?? []
    this.listeners.set(type, entries.filter((entry) => entry.listener !== listener || entry.capture !== capture))
  }

  dispatch(type: string, event: Event) {
    if (!(event instanceof PointerEvent)) return

    for (const entry of this.listeners.get(type) ?? []) {
      entry.listener(event)
    }
  }

  listenerCount(type: string) {
    return this.listeners.get(type)?.length ?? 0
  }
}

class TestHTMLElement {
  readonly capturedPointerIds = new Set<number>()
  releaseCount = 0
  private readonly listeners = new Map<string, ((event: PointerEvent) => void)[]>()

  setPointerCapture(pointerId: number) {
    this.capturedPointerIds.add(pointerId)
  }

  hasPointerCapture(pointerId: number) {
    return this.capturedPointerIds.has(pointerId)
  }

  releasePointerCapture(pointerId: number) {
    this.releaseCount += 1
    this.capturedPointerIds.delete(pointerId)
  }

  addEventListener(type: string, listener: (event: PointerEvent) => void) {
    const entries = this.listeners.get(type) ?? []
    entries.push(listener)
    this.listeners.set(type, entries)
  }

  removeEventListener(type: string, listener: (event: PointerEvent) => void) {
    const entries = this.listeners.get(type) ?? []
    this.listeners.set(type, entries.filter((entry) => entry !== listener))
  }
}

class TestPointerEvent extends Event {
  readonly pointerId: number
  readonly clientX: number
  readonly clientY: number
  readonly shiftKey: boolean
  readonly key: string

  constructor(type: string, init: PointerEventInit & { key?: string }) {
    super(type)
    this.pointerId = init.pointerId ?? 0
    this.clientX = init.clientX ?? 0
    this.clientY = init.clientY ?? 0
    this.shiftKey = init.shiftKey ?? false
    this.key = init.key ?? ''
    Object.defineProperty(this, 'currentTarget', { value: new TestHTMLElement() })
  }
}

const pointerEvent = (clientY: number, shiftKey = false, pointerId = 1) => ({
  clientY,
  shiftKey,
  pointerId,
})

describe('useSteppedValueControl pointer lifecycle', () => {
  test('uses fine keyboard steps and commits typed values without step quantization', () => {
    const capturedWindow = new CapturedPointerWindow()

    const restoreGlobals = installGlobals({
      window: capturedWindow,
      document: { body: { classList: { add: () => undefined, remove: () => undefined } } },
    })

    try {
      createRoot((dispose) => {
        const values: number[] = []

        const control = useSteppedValueControl({
          value: () => 0.3,
          min: () => 0,
          max: () => 1,
          step: () => 0.1,
          disabled: () => false,
          onValueChange: (value) => values.push(value),
          valueFromDrag: ({ startValue }) => startValue,
        })

        const keyEvent = {
          key: 'ArrowUp',
          shiftKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          repeat: false,
          preventDefault: () => undefined,
          stopPropagation: () => undefined,
        }

        control.handleKeyDown(keyEvent)
        control.handleKeyUp(keyEvent)
        control.commitTypedValue(0.37)
        control.commitTypedValue(2)

        expect(values).toEqual([0.31, 0.37, 1])
        dispose()
      })
    } finally {
      restoreGlobals()
    }
  })

  test('ignores a second pointer-down and keeps the original pointer in control', () => {
    const capturedWindow = new CapturedPointerWindow()
    const bodyClasses = new Set<string>()

    const restoreGlobals = installGlobals({
      window: capturedWindow,
      HTMLElement: TestHTMLElement,
      PointerEvent: TestPointerEvent,
      document: {
        body: { classList: { add: (name: string) => bodyClasses.add(name), remove: (name: string) => bodyClasses.delete(name) } },
      },
    })

    try {
      createRoot((dispose) => {
        const starts: number[] = []
        const moves: number[] = []
        const ends: number[] = []

        const drag = useDrag({
          onDragStart: (_pos, event) => { starts.push(event.pointerId) },
          onDragMove: (_pos, event) => { moves.push(event.pointerId) },
          onDragEnd: (_pos, event) => { ends.push(event.pointerId) },
        })

        drag.onPointerDown(new PointerEvent('pointerdown', pointerEvent(10, false, 1)))
        drag.onPointerDown(new PointerEvent('pointerdown', pointerEvent(20, false, 2)))
        capturedWindow.dispatch('pointermove', new PointerEvent('pointermove', pointerEvent(30, false, 2)))
        capturedWindow.dispatch('pointermove', new PointerEvent('pointermove', pointerEvent(40, false, 1)))
        capturedWindow.dispatch('pointerup', new PointerEvent('pointerup', pointerEvent(50, false, 2)))
        capturedWindow.dispatch('pointerup', new PointerEvent('pointerup', pointerEvent(60, false, 1)))

        expect(starts).toEqual([1])
        expect(moves).toEqual([1])
        expect(ends).toEqual([1])
        expect(bodyClasses.has('select-none')).toBe(false)
        dispose()
      })
    } finally {
      restoreGlobals()
    }
  })

  test.each(['Escape', 'blur'] as const)('%s cancellation releases the owned pointer capture once', (cause) => {
    const capturedWindow = new CapturedPointerWindow()
    const bodyClasses = new Set<string>()

    const restoreGlobals = installGlobals({
      window: capturedWindow,
      HTMLElement: TestHTMLElement,
      PointerEvent: TestPointerEvent,
      document: {
        body: { classList: { add: (name: string) => bodyClasses.add(name), remove: (name: string) => bodyClasses.delete(name) } },
      },
    })

    try {
      createRoot((dispose) => {
        let cancellations = 0
        const drag = useDrag({ onDragCancel: () => { cancellations += 1 } })
        const down = new PointerEvent('pointerdown', pointerEvent(10))
        drag.onPointerDown(down)
        const captureTarget = down.currentTarget

        if (!(captureTarget instanceof TestHTMLElement)) throw new Error('Expected pointer capture target')

        if (cause === 'Escape') {
          capturedWindow.dispatch('keydown', new TestPointerEvent('keydown', { key: 'Escape' }))
        } else {
          capturedWindow.dispatch('blur', new TestPointerEvent('blur', {}))
        }

        expect(captureTarget.releaseCount).toBe(1)
        expect(cancellations).toBe(1)
        expect(drag.isDragging()).toBe(false)
        expect(bodyClasses.has('select-none')).toBe(false)
        dispose()
        expect(captureTarget.releaseCount).toBe(1)
        expect(cancellations).toBe(1)
      })
    } finally {
      restoreGlobals()
    }
  })

  test('normal pointer-up does not release capture as cancellation or cancel twice', () => {
    const capturedWindow = new CapturedPointerWindow()

    const restoreGlobals = installGlobals({
      window: capturedWindow,
      HTMLElement: TestHTMLElement,
      PointerEvent: TestPointerEvent,
      document: { body: { classList: { add: () => undefined, remove: () => undefined } } },
    })

    try {
      createRoot((dispose) => {
        let cancellations = 0
        let ends = 0

        const drag = useDrag({
          onDragCancel: () => { cancellations += 1 },
          onDragEnd: () => { ends += 1 },
        })

        const down = new PointerEvent('pointerdown', pointerEvent(10))
        drag.onPointerDown(down)
        const captureTarget = down.currentTarget

        if (!(captureTarget instanceof TestHTMLElement)) throw new Error('Expected pointer capture target')

        capturedWindow.dispatch('pointerup', new PointerEvent('pointerup', pointerEvent(20)))
        capturedWindow.dispatch('blur', new TestPointerEvent('blur', {}))

        expect(ends).toBe(1)
        expect(cancellations).toBe(0)
        expect(captureTarget.releaseCount).toBe(0)
        dispose()
        expect(cancellations).toBe(0)
      })
    } finally {
      restoreGlobals()
    }
  })

  test('does not start a disabled control interaction', () => {
    const capturedWindow = new CapturedPointerWindow()

    const restoreGlobals = installGlobals({
      window: capturedWindow,
      PointerEvent: TestPointerEvent,
      document: { body: { classList: { add: () => undefined, remove: () => undefined } } },
    })

    try {
      createRoot((dispose) => {
        const control = useSteppedValueControl({
          value: () => 12,
          min: () => 2,
          max: () => 24,
          step: () => 1,
          disabled: () => true,
          onValueChange: () => undefined,
          valueFromDrag: ({ startValue }) => startValue,
        })

        control.onPointerDown(new PointerEvent('pointerdown', pointerEvent(240)))

        expect(capturedWindow.listenerCount('pointermove')).toBe(0)
        expect(capturedWindow.listenerCount('pointerup')).toBe(0)
        dispose()
      })
    } finally {
      restoreGlobals()
    }
  })

  test('continues emitting pointer moves while the parent value updates', () => {
    const capturedWindow = new CapturedPointerWindow()
    const bodyClasses = new Set<string>()

    const restoreGlobals = installGlobals({
      window: capturedWindow,
      HTMLElement: TestHTMLElement,
      PointerEvent: TestPointerEvent,
      document: {
        body: {
          classList: {
            add: (name: string) => bodyClasses.add(name),
            remove: (name: string) => bodyClasses.delete(name),
          },
        },
      },
    })

    try {
      createRoot((disposeParent) => {
        const values: number[] = []
        let bitDepth = 12

        const control: ReturnType<typeof useSteppedValueControl> | undefined = useSteppedValueControl({
          value: () => bitDepth,
              min: () => 2,
              max: () => 24,
              step: () => 1,
              disabled: () => false,
              onValueChange: (value) => {
                values.push(value)
                bitDepth = value
              },
              valueFromDrag: ({ startValue, startPosition, currentPosition, fine }) => knobValueFromDrag(
                startValue,
                startPosition.y - currentPosition.y,
                2,
                24,
                false,
                fine,
              ),
        })

        const initialControl = control

        if (!initialControl) throw new Error('Expected the initial control owner.')

        initialControl.onPointerDown(new PointerEvent('pointerdown', pointerEvent(240)))
        capturedWindow.dispatch('pointermove', new PointerEvent('pointermove', pointerEvent(192)))

        expect(values).toEqual([16])
        expect(capturedWindow.listenerCount('pointermove')).toBe(1)
        expect(capturedWindow.listenerCount('pointerup')).toBe(1)
        expect(capturedWindow.listenerCount('pointercancel')).toBe(1)
        expect(bodyClasses.has('select-none')).toBe(true)

        capturedWindow.dispatch('pointermove', new PointerEvent('pointermove', pointerEvent(144)))
        capturedWindow.dispatch('pointerup', new PointerEvent('pointerup', pointerEvent(144)))

        expect(values).toEqual([16, 21])
        expect(capturedWindow.listenerCount('pointermove')).toBe(0)
        expect(capturedWindow.listenerCount('pointerup')).toBe(0)
        expect(capturedWindow.listenerCount('pointercancel')).toBe(0)
        expect(bodyClasses.has('select-none')).toBe(false)

        capturedWindow.dispatch('pointermove', new PointerEvent('pointermove', pointerEvent(96)))
        expect(values).toEqual([16, 21])

        disposeParent()
      })
    } finally {
      restoreGlobals()
    }
  })
  test('cleans up listeners and body state when disposed during an active drag', () => {
    const capturedWindow = new CapturedPointerWindow()
    const bodyClasses = new Set<string>()

    const restoreGlobals = installGlobals({
      window: capturedWindow,
      HTMLElement: TestHTMLElement,
      PointerEvent: TestPointerEvent,
      document: {
        body: {
          classList: {
            add: (name: string) => bodyClasses.add(name),
            remove: (name: string) => bodyClasses.delete(name),
          },
        },
      },
    })

    try {
      createRoot((disposeParent) => {
        const values: number[] = []
        let bitDepth = 12

        const control: ReturnType<typeof useSteppedValueControl> | undefined = useSteppedValueControl({
          value: () => bitDepth,
              min: () => 2,
              max: () => 24,
              step: () => 1,
              disabled: () => false,
              onValueChange: (value) => {
                values.push(value)
                bitDepth = value
              },
              valueFromDrag: ({ startValue, startPosition, currentPosition, fine }) => knobValueFromDrag(
                startValue,
                startPosition.y - currentPosition.y,
                2,
                24,
                false,
                fine,
              ),
        })

        const initialControl = control

        if (!initialControl) throw new Error('Expected the initial control owner.')

        initialControl.onPointerDown(new PointerEvent('pointerdown', pointerEvent(240)))
        capturedWindow.dispatch('pointermove', new PointerEvent('pointermove', pointerEvent(192)))
        disposeParent()

        expect(values).toEqual([16])
        expect(capturedWindow.listenerCount('pointermove')).toBe(0)
        expect(capturedWindow.listenerCount('pointerup')).toBe(0)
        expect(capturedWindow.listenerCount('pointercancel')).toBe(0)
        expect(bodyClasses.has('select-none')).toBe(false)
      })
    } finally {
      restoreGlobals()
    }
  })

  test('ignores unrelated pointer completion events during an active drag', () => {
    const capturedWindow = new CapturedPointerWindow()
    const bodyClasses = new Set<string>()

    const restoreGlobals = installGlobals({
      window: capturedWindow,
      HTMLElement: TestHTMLElement,
      PointerEvent: TestPointerEvent,
      document: {
        body: {
          classList: {
            add: (name: string) => bodyClasses.add(name),
            remove: (name: string) => bodyClasses.delete(name),
          },
        },
      },
    })

    try {
      createRoot((dispose) => {
        const control = useSteppedValueControl({
          value: () => 12,
          min: () => 2,
          max: () => 24,
          step: () => 1,
          disabled: () => false,
          onValueChange: () => undefined,
          valueFromDrag: ({ startValue }) => startValue,
        })

        control.onPointerDown(new PointerEvent('pointerdown', pointerEvent(240)))
        capturedWindow.dispatch('pointerup', new PointerEvent('pointerup', pointerEvent(240, false, 2)))
        capturedWindow.dispatch('pointercancel', new PointerEvent('pointercancel', pointerEvent(240, false, 3)))

        expect(capturedWindow.listenerCount('pointermove')).toBe(1)
        expect(bodyClasses.has('select-none')).toBe(true)

        capturedWindow.dispatch('pointerup', new PointerEvent('pointerup', pointerEvent(240)))
        expect(capturedWindow.listenerCount('pointermove')).toBe(0)
        expect(bodyClasses.has('select-none')).toBe(false)
        dispose()
      })
    } finally {
      restoreGlobals()
    }
  })
})