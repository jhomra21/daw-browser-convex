import { createEffect, createSignal, untrack, type Accessor } from 'solid-js'
import type { TimeSignature } from '@daw-browser/timeline-core/types'

type UseTransportTimeSignatureControllerOptions = {
  timeSignature: Accessor<TimeSignature>
  editable: Accessor<boolean>
  onChange: (next: TimeSignature) => void
}

export type TransportTimeSignatureController = {
  numeratorDraft: Accessor<string>
  setNumeratorDraft: (value: string) => void
  denominatorDraft: Accessor<string>
  setDenominatorDraft: (value: string) => void
  editable: Accessor<boolean>
  setEditing: (value: boolean) => void
  editing: Accessor<boolean>
  commit: () => void
  revert: () => void
}

const MAX_NUMERATOR = 32

// The denominators the bar math understands (Live's 1, 2, 4, 8, 16).
const DENOMINATORS = new Set([1, 2, 4, 8, 16])

const digits = /^\s*(\d+)\s*$/
const pair = /^\s*(\d+)\s*[/\s]\s*(\d+)\s*$/

// "7/8" or "7 8" typed into the numerator field carries both parts; otherwise the two fields do.
const parseDraft = (numeratorText: string, denominatorText: string): TimeSignature | undefined => {
  const both = pair.exec(numeratorText)
  const numerator = Number(both?.[1] ?? digits.exec(numeratorText)?.[1])
  const denominator = Number(both?.[2] ?? digits.exec(denominatorText)?.[1])

  if (!Number.isInteger(numerator) || numerator < 1 || numerator > MAX_NUMERATOR) return undefined

  return DENOMINATORS.has(denominator) ? { numerator, denominator } : undefined
}

export function useTransportTimeSignatureController(
  options: UseTransportTimeSignatureControllerOptions,
): TransportTimeSignatureController {
  const [numeratorDraft, setNumeratorDraft] = createSignal(String(options.timeSignature().numerator))
  const [denominatorDraft, setDenominatorDraft] = createSignal(String(options.timeSignature().denominator))
  const [editing, setEditing] = createSignal(false)

  const showSignature = (signature: TimeSignature) => {
    setNumeratorDraft(String(signature.numerator))
    setDenominatorDraft(String(signature.denominator))
  }

  createEffect(
    options.timeSignature,
    (signature) => {
      if (!untrack(editing)) showSignature(signature)
    },
  )

  const revert = () => showSignature(options.timeSignature())

  const commit = () => {
    const current = options.timeSignature()
    const next = options.editable() ? parseDraft(numeratorDraft(), denominatorDraft()) : undefined

    if (!next) {
      revert()

      return
    }

    showSignature(next)

    if (next.numerator !== current.numerator || next.denominator !== current.denominator) options.onChange(next)
  }

  return {
    numeratorDraft,
    setNumeratorDraft,
    denominatorDraft,
    setDenominatorDraft,
    editable: options.editable,
    setEditing,
    editing,
    commit,
    revert,
  }
}
