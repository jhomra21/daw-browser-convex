import { portableWasmProtocolVersion, type PortableWasmStatusMessage } from '../portable-wasm-protocol'

export type PortableWireValue =
  | null
  | boolean
  | number
  | string
  | PortableWireValue[]
  | { [key: string]: PortableWireValue }
  | Float32Array
  | Uint8Array

export type PortableRequestStatus = Extract<PortableWasmStatusMessage, { requestId: number }>

export const isWireObject = (value: PortableWireValue): value is { [key: string]: PortableWireValue } =>
  typeof value === 'object'
  && value !== null
  && !Array.isArray(value)
  && !(value instanceof Float32Array)
  && !(value instanceof Uint8Array)

const isFiniteNumber = (value: PortableWireValue | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const isString = (value: PortableWireValue | undefined): value is string =>
  typeof value === 'string'

export const isPositiveInteger = (value: PortableWireValue | undefined): value is number =>
  isFiniteNumber(value) && Number.isSafeInteger(value) && value > 0

export const isNonNegativeInteger = (value: PortableWireValue | undefined): value is number =>
  isFiniteNumber(value) && Number.isSafeInteger(value) && value >= 0

const isRegisteredAssetHandle = (
  value: PortableWireValue | undefined,
): value is { slot: number; generation: number } =>
  value !== undefined
  && isWireObject(value)
  && isNonNegativeInteger(value.slot)
  && isPositiveInteger(value.generation)

export const readPortableRequestStatus = (value: PortableWireValue): PortableRequestStatus | null => {
  if (!isWireObject(value)
    || value.version !== portableWasmProtocolVersion
    || !isPositiveInteger(value.requestId)) return null

  if (value.type === 'graph-prepared'
    && isPositiveInteger(value.revision)
    && (value.result === 'prepared' || value.result === 'rejected')) {
    return {
      version: portableWasmProtocolVersion,
      type: value.type,
      requestId: value.requestId,
      revision: value.revision,
      result: value.result,
    }
  }

  if (value.type === 'graph-published' && isPositiveInteger(value.revision)) {
    if (value.result === 'published' || value.result === 'rejected' || value.result === 'late') {
      return {
        version: portableWasmProtocolVersion,
        type: value.type,
        requestId: value.requestId,
        revision: value.revision,
        result: value.result,
      }
    }
  }

  if (value.type === 'asset-registered'
    && isPositiveInteger(value.generation)
    && isString(value.assetId)) {
    if (value.result === 'registered' && isRegisteredAssetHandle(value.handle)) {
      return {
        version: portableWasmProtocolVersion,
        type: value.type,
        requestId: value.requestId,
        generation: value.generation,
        assetId: value.assetId,
        result: value.result,
        handle: value.handle,
      }
    }

    if (value.result === 'capacity-exceeded'
      || value.result === 'stale-generation'
      || value.result === 'invalid-pcm') {
      return {
        version: portableWasmProtocolVersion,
        type: value.type,
        requestId: value.requestId,
        generation: value.generation,
        assetId: value.assetId,
        result: value.result,
      }
    }
  }

  if (value.type === 'asset-released'
    && isPositiveInteger(value.generation)
    && isString(value.assetId)
    && (value.result === 'released' || value.result === 'stale-generation' || value.result === 'asset-in-use')) {
    return {
      version: portableWasmProtocolVersion,
      type: value.type,
      requestId: value.requestId,
      generation: value.generation,
      assetId: value.assetId,
      result: value.result,
    }
  }

  if (value.type === 'paged-asset-registered'
    && isPositiveInteger(value.generation)
    && isString(value.assetId)) {
    if (value.result === 'registered' && isRegisteredAssetHandle(value.handle)) {
      return { version: portableWasmProtocolVersion, type: value.type, requestId: value.requestId, generation: value.generation, assetId: value.assetId, result: value.result, handle: value.handle }
    }

    if (value.result === 'capacity-exceeded' || value.result === 'stale-generation' || value.result === 'invalid-asset') {
      return { version: portableWasmProtocolVersion, type: value.type, requestId: value.requestId, generation: value.generation, assetId: value.assetId, result: value.result }
    }
  }

  if (value.type === 'asset-page-written'
    && isPositiveInteger(value.generation)
    && isString(value.assetId)
    && isNonNegativeInteger(value.pageIndex)
    && (value.result === 'written' || value.result === 'capacity-exceeded' || value.result === 'asset-in-use'
      || value.result === 'invalid-page' || value.result === 'stale-generation')) {
    return { version: portableWasmProtocolVersion, type: value.type, requestId: value.requestId, generation: value.generation, assetId: value.assetId, pageIndex: value.pageIndex, result: value.result }
  }

  if (value.type === 'asset-range-prepared'
    && isPositiveInteger(value.generation)
    && isString(value.assetId)) {
    if (value.result === 'prepared' && isPositiveInteger(value.preparationId)) {
      return { version: portableWasmProtocolVersion, type: value.type, requestId: value.requestId, generation: value.generation, assetId: value.assetId, result: value.result, preparationId: value.preparationId }
    }

    if (value.result === 'missing-page' && isNonNegativeInteger(value.firstMissingPage)
      || value.result === 'capacity-exceeded' || value.result === 'invalid-range' || value.result === 'stale-generation') {
      return { version: portableWasmProtocolVersion, type: value.type, requestId: value.requestId, generation: value.generation, assetId: value.assetId, result: value.result, firstMissingPage: isNonNegativeInteger(value.firstMissingPage) ? value.firstMissingPage : undefined }
    }
  }

  if (value.type === 'prepared-sources-scheduled'
    && isPositiveInteger(value.revision)
    && isPositiveInteger(value.epoch)
    && (value.result === 'scheduled' || value.result === 'rejected')) {
    return { version: portableWasmProtocolVersion, type: value.type, requestId: value.requestId, revision: value.revision, epoch: value.epoch, result: value.result }
  }

  if (value.type === 'asset-preparation-released'
    && isPositiveInteger(value.generation)
    && isPositiveInteger(value.preparationId)
    && (value.result === 'released' || value.result === 'asset-in-use' || value.result === 'stale-preparation')) {
    return { version: portableWasmProtocolVersion, type: value.type, requestId: value.requestId, generation: value.generation, preparationId: value.preparationId, result: value.result }
  }

  if (value.type === 'asset-pages-trimmed'
    && isPositiveInteger(value.generation)
    && isString(value.assetId)
    && isNonNegativeInteger(value.firstPage)
    && isPositiveInteger(value.pageCount)
    && (value.result === 'trimmed' || value.result === 'asset-in-use' || value.result === 'stale-generation')) {
    return { version: portableWasmProtocolVersion, type: value.type, requestId: value.requestId, generation: value.generation, assetId: value.assetId, firstPage: value.firstPage, pageCount: value.pageCount, result: value.result }
  }

  if (value.type === 'transport-applied'
    && isPositiveInteger(value.epoch)
    && (value.result === 'applied' || value.result === 'rejected')) {
    return {
      version: portableWasmProtocolVersion,
      type: value.type,
      requestId: value.requestId,
      epoch: value.epoch,
      result: value.result,
    }
  }

  if (value.type === 'schedule-installed'
    && isPositiveInteger(value.revision)
    && isPositiveInteger(value.epoch)
    && (value.result === 'installed' || value.result === 'rejected')) {
    return {
      version: portableWasmProtocolVersion,
      type: value.type,
      requestId: value.requestId,
      revision: value.revision,
      epoch: value.epoch,
      result: value.result,
    }
  }

  if (value.type === 'sources-scheduled'
    && isPositiveInteger(value.revision)
    && isPositiveInteger(value.epoch)
    && (value.result === 'scheduled' || value.result === 'rejected')) {
    return {
      version: portableWasmProtocolVersion,
      type: value.type,
      requestId: value.requestId,
      revision: value.revision,
      epoch: value.epoch,
      result: value.result,
    }
  }

  if (value.type === 'sources-replaced'
    && isPositiveInteger(value.revision)
    && isPositiveInteger(value.epoch)
    && (value.result === 'replaced' || value.result === 'rejected')) {
    return {
      version: portableWasmProtocolVersion,
      type: value.type,
      requestId: value.requestId,
      revision: value.revision,
      epoch: value.epoch,
      result: value.result,
    }
  }

  if (value.type === 'sources-reset'
    && isPositiveInteger(value.revision)
    && isPositiveInteger(value.epoch)
    && (value.result === 'reset' || value.result === 'rejected')) {
    return {
      version: portableWasmProtocolVersion,
      type: 'sources-reset',
      requestId: value.requestId,
      revision: value.revision,
      epoch: value.epoch,
      result: value.result,
    }
  }

  if ((value.type === 'processor-events-applied' || value.type === 'instrument-events-applied')
    && isPositiveInteger(value.revision)
    && isPositiveInteger(value.epoch)
    && isPositiveInteger(value.sequence)
    && (value.result === 'applied' || value.result === 'rejected')) {
    return {
      version: portableWasmProtocolVersion,
      type: value.type,
      requestId: value.requestId,
      revision: value.revision,
      epoch: value.epoch,
      sequence: value.sequence,
      result: value.result,
    }
  }

  if (value.type === 'processor-automation-reenabled'
    && isPositiveInteger(value.revision)
    && isPositiveInteger(value.epoch)
    && (value.result === 'applied' || value.result === 'rejected')) {
    return {
      version: portableWasmProtocolVersion,
      type: value.type,
      requestId: value.requestId,
      revision: value.revision,
      epoch: value.epoch,
      result: value.result,
    }
  }

  return null
}
