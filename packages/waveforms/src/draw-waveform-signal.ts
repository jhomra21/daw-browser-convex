import { decodePeakByte } from './extract-peaks'
import type {
  WaveformPaintSegment,
  WaveformPainterContext,
  WaveformSourceData,
} from './types'

const DEFAULT_MAX_HEIGHT = 0.9
const DEFAULT_FILL_STYLE = 'rgba(255,255,255,0.55)'
const MINIMUM_WAVEFORM_BACKING_THICKNESS_PX = 2

export const minimumWaveformThicknessCssPx = (backingScaleY: number) => (
  MINIMUM_WAVEFORM_BACKING_THICKNESS_PX
    / (Number.isFinite(backingScaleY) && backingScaleY > 0 ? backingScaleY : 1)
)

const waveformSampleY = (input: {
  readonly sample: number
  readonly topY: number
  readonly contentH: number
  readonly maxHeightFraction?: number
  readonly amplitudeScale?: number
}) => {
  const maxHeight = Number.isFinite(input.maxHeightFraction)
    ? Math.max(0, Math.min(1, input.maxHeightFraction ?? DEFAULT_MAX_HEIGHT))
    : DEFAULT_MAX_HEIGHT

  const scale = Number.isFinite(input.amplitudeScale)
    ? Math.max(0, Math.min(1, input.amplitudeScale ?? 1))
    : 1

  return input.topY + input.contentH / 2
    - Math.max(-1, Math.min(1, input.sample))
      * input.contentH / 2 * maxHeight * scale
}

export type WaveformRibbonGeometry = {
  readonly upperY: number
  readonly lowerY: number
  readonly centerY: number
  readonly thickness: number
}

type CanonicalWaveformAnchor = {
  readonly sourceFrame: number
  readonly min: number
  readonly max: number
  readonly exact: boolean
}

export const waveformRibbonGeometry = (input: {
  readonly upperY: number
  readonly lowerY: number
  readonly minimumThicknessCssPx: number
}): WaveformRibbonGeometry => {
  const rawUpperY = Math.min(input.upperY, input.lowerY)
  const rawLowerY = Math.max(input.upperY, input.lowerY)
  const rawThickness = rawLowerY - rawUpperY
  const rawCenterY = (rawUpperY + rawLowerY) / 2
  const minimumThicknessCssPx = Math.max(0, input.minimumThicknessCssPx)
  const thickness = Math.max(rawThickness, minimumThicknessCssPx)

  return {
    upperY: rawCenterY - thickness / 2,
    lowerY: rawCenterY + thickness / 2,
    centerY: rawCenterY,
    thickness,
  }
}

const intervalValues = (data: WaveformSourceData, channel: number, index: number) => {
  if (data.kind === 'samples') {
    const value = data.channels[channel]?.[index] ?? 0

    return { min: value, max: value }
  }

  const values = data.channels[channel]

  if (!values) return { min: 0, max: 0 }

  if (data.encoding === 'signed-u8') {
    return {
      min: decodePeakByte(values[index * 2] ?? 128),
      max: decodePeakByte(values[index * 2 + 1] ?? 128),
    }
  }

  return {
    min: values[index * 2] ?? 0,
    max: values[index * 2 + 1] ?? 0,
  }
}

const sourceFrameFor = (data: WaveformSourceData, index: number) => (
  data.kind === 'samples'
    ? data.firstFrame + index
    : data.firstFrame + index * data.framesPerInterval
)

const sourceSpanFor = (data: WaveformSourceData) => (
  data.kind === 'samples' ? 1 : data.framesPerInterval
)

// Below this anchor spacing several peak intervals share a pixel, so the raw per-interval outline is spiky.
const SMOOTHING_MAX_ANCHOR_SPACING_PX = 2
const SMOOTHING_PASSES = 2

// Smoothing may lower a peak by at most this much of full scale, so transients keep their height.
const SMOOTHING_MAX_PEAK_DROP = 0.06

const blurEdge = (edge: Float64Array) => {
  let previous = edge[0] ?? 0

  for (let index = 1; index < edge.length - 1; index += 1) {
    const current = edge[index] ?? 0
    edge[index] = (previous + 2 * current + (edge[index + 1] ?? current)) / 4
    previous = current
  }
}

// Collapses anchors to one peak-preserving pair per pixel column, then rounds the outline with a 1-2-1 blur.
// The blur never takes an edge below its raw peak minus SMOOTHING_MAX_PEAK_DROP.
const smoothDenseAnchors = (
  anchors: CanonicalWaveformAnchor[],
  pxPerFrame: number,
): CanonicalWaveformAnchor[] => {
  const first = anchors[0]
  const last = anchors[anchors.length - 1]

  if (!first || !last || anchors.length < 3) return anchors
  const spacingPx = ((last.sourceFrame - first.sourceFrame) / (anchors.length - 1)) * pxPerFrame

  if (!(spacingPx < SMOOTHING_MAX_ANCHOR_SPACING_PX)) return anchors
  const columnCount = Math.floor((last.sourceFrame - first.sourceFrame) * pxPerFrame) + 1
  const frames = new Float64Array(columnCount)
  const counts = new Uint32Array(columnCount)
  const maxima = new Float64Array(columnCount).fill(-Infinity)
  const minima = new Float64Array(columnCount).fill(Infinity)

  for (const anchor of anchors) {
    const column = Math.min(columnCount - 1, Math.floor((anchor.sourceFrame - first.sourceFrame) * pxPerFrame))
    frames[column] = (frames[column] ?? 0) + anchor.sourceFrame
    counts[column] = (counts[column] ?? 0) + 1
    maxima[column] = Math.max(maxima[column] ?? -Infinity, anchor.max)
    minima[column] = Math.min(minima[column] ?? Infinity, anchor.min)
  }

  const columns: number[] = []

  for (let column = 0; column < columnCount; column += 1) {
    if ((counts[column] ?? 0) > 0) columns.push(column)
  }

  const rawUpper = Float64Array.from(columns, (column) => maxima[column] ?? 0)
  const rawLower = Float64Array.from(columns, (column) => minima[column] ?? 0)
  const upper = Float64Array.from(rawUpper)
  const lower = Float64Array.from(rawLower)

  for (let pass = 0; pass < SMOOTHING_PASSES; pass += 1) {
    blurEdge(upper)
    blurEdge(lower)
  }

  return columns.map((column, index) => ({
    sourceFrame: index === 0
      ? first.sourceFrame
      : index === columns.length - 1
        ? last.sourceFrame
        : (frames[column] ?? 0) / (counts[column] ?? 1),
    max: Math.max(upper[index] ?? 0, (rawUpper[index] ?? 0) - SMOOTHING_MAX_PEAK_DROP),
    min: Math.min(lower[index] ?? 0, (rawLower[index] ?? 0) + SMOOTHING_MAX_PEAK_DROP),
    exact: false,
  }))
}

const normalizeWaveformChannel = (
  data: WaveformSourceData,
  channel: number,
  sourceStartFrame: number,
  sourceEndFrame: number,
  pxPerFrame: number,
): CanonicalWaveformAnchor[] => {
  const valueCount = data.kind === 'samples'
    ? data.channels[0]?.length ?? 0
    : data.intervalCount

  const sourceSpan = sourceSpanFor(data)
  const firstSourceFrame = sourceFrameFor(data, 0)

  const firstIndex = Math.max(
    0,
    Math.floor((sourceStartFrame - firstSourceFrame) / sourceSpan),
  )

  const lastIndex = Math.min(
    valueCount,
    Math.ceil((sourceEndFrame - firstSourceFrame) / sourceSpan),
  )

  const values: CanonicalWaveformAnchor[] = []

  for (let index = firstIndex; index < lastIndex; index += 1) {
    const sourceFrame = sourceFrameFor(data, index)
    const sourceEnd = sourceFrame + sourceSpan

    if (
      data.kind === 'samples'
      && (sourceFrame < sourceStartFrame || sourceFrame >= sourceEndFrame)
    ) continue
    const clippedStart = Math.max(sourceFrame, sourceStartFrame)
    const clippedEnd = Math.min(sourceEnd, sourceEndFrame)

    if (clippedEnd <= clippedStart) continue
    const range = intervalValues(data, channel, index)
    values.push({
      sourceFrame: data.kind === 'samples'
        ? sourceFrame
        : (clippedStart + clippedEnd) / 2,
      min: range.min,
      max: range.max,
      exact: data.kind === 'samples',
    })
  }

  if (values.length === 0) return values
  const first = values[0]
  const last = values[values.length - 1]

  if (!first || !last) return values

  // Aggregate intervals use their clipped center as the stable source anchor.
  // Boundary anchors preserve clip edges without introducing interval-width
  // geometry into the painter.
  const anchors = [
    ...(first.sourceFrame > sourceStartFrame
      ? [{ ...first, sourceFrame: sourceStartFrame, exact: false }]
      : []),
    ...values,
    ...(last.sourceFrame < sourceEndFrame
      ? [{ ...last, sourceFrame: sourceEndFrame, exact: false }]
      : []),
  ]

  // Sample-level data is exact and stays untouched.
  return data.kind === 'samples' ? anchors : smoothDenseAnchors(anchors, pxPerFrame)
}

export function drawWaveformSignal(
  ctx: WaveformPainterContext,
  segment: WaveformPaintSegment,
) {
  const data = segment.data
  const pointRadius = segment.style?.pointRadius ?? 0

  const backingScaleY = Number.isFinite(segment.style?.backingScaleY)
    ? segment.style?.backingScaleY ?? 1
    : 1

  const minimumThicknessCssPx = Number.isFinite(segment.style?.minimumThicknessCssPx)
    ? Math.max(0, segment.style?.minimumThicknessCssPx ?? 0)
    : minimumWaveformThicknessCssPx(backingScaleY)

  const channelCount = Math.min(segment.channelCount, data.channels.length)

  if (channelCount <= 0 || segment.endPx <= segment.startPx) return
  const style = segment.style
  const maxHeightFraction = style?.maxHeightFraction ?? DEFAULT_MAX_HEIGHT
  const width = Math.max(1e-9, segment.endPx - segment.startPx)
  const sourceSpan = Math.max(1, segment.sourceEndFrame - segment.sourceStartFrame)
  const laneH = segment.contentH / channelCount
  const fadeScaleCache = new Map<number, number>()

  const amplitudeScaleAt = (frame: number) => {
    const cached = fadeScaleCache.get(frame)

    if (cached !== undefined) return cached
    const scale = segment.fadeScaleAtSourceFrame?.(frame) ?? 1

    const normalized = Number.isFinite(scale)
      ? Math.max(0, Math.min(1, scale))
      : 0

    fadeScaleCache.set(frame, normalized)

    return normalized
  }

  ctx.fillStyle = style?.fillStyle ?? DEFAULT_FILL_STYLE

  for (let channel = 0; channel < channelCount; channel += 1) {
    const values = normalizeWaveformChannel(
      data,
      channel,
      segment.sourceStartFrame,
      segment.sourceEndFrame,
      width / sourceSpan,
    )

    const upper: Array<readonly [number, number]> = []
    const lower: Array<readonly [number, number]> = []

    for (const value of values) {
      const scale = amplitudeScaleAt(value.sourceFrame)
      const topY = segment.topY + laneH * channel

      const upperY = waveformSampleY({
        sample: value.max,
        topY,
        contentH: laneH,
        maxHeightFraction,
        amplitudeScale: scale,
      })

      const lowerY = waveformSampleY({
        sample: value.min,
        topY,
        contentH: laneH,
        maxHeightFraction,
        amplitudeScale: scale,
      })

      const ribbon = waveformRibbonGeometry({
        upperY,
        lowerY,
        minimumThicknessCssPx,
      })

      const x = segment.startPx
        + ((value.sourceFrame - segment.sourceStartFrame) / sourceSpan) * width

      upper.push([x, ribbon.upperY])
      lower.push([x, ribbon.lowerY])
    }

    if (upper.length === 0 || lower.length === 0) continue
    ctx.beginPath()
    const firstUpper = upper[0]

    if (!firstUpper) continue
    ctx.moveTo(firstUpper[0], firstUpper[1])

    for (const point of upper.slice(1)) {
      ctx.lineTo(point[0], point[1])
    }

    for (let index = lower.length - 1; index >= 0; index -= 1) {
      const point = lower[index]

      if (!point) continue
      ctx.lineTo(point[0], point[1])
    }

    ctx.fill()

    if (pointRadius <= 0) continue
    ctx.beginPath()

    for (const value of values) {
      if (!value.exact) continue
      const scale = amplitudeScaleAt(value.sourceFrame)

      const x = segment.startPx
        + ((value.sourceFrame - segment.sourceStartFrame) / sourceSpan) * width

      const y = waveformSampleY({
        sample: value.min,
        topY: segment.topY + laneH * channel,
        contentH: laneH,
        maxHeightFraction,
        amplitudeScale: scale,
      })

      ctx.moveTo(x + pointRadius, y)
      ctx.arc(x, y, pointRadius, 0, Math.PI * 2)
    }

    ctx.fill()
  }
}
