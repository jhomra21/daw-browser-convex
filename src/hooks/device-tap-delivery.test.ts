import { expect, test } from 'bun:test'
import { createDeviceTapDelivery } from './device-tap-delivery'

const engines = () => {
  const state = { nativePrepared: false, nativeListeners: new Set<(value: string | null) => void>(), browserListeners: new Set<(value: string | null) => void>() }

  const delivery = createDeviceTapDelivery<string>({
    isNativePrepared: () => state.nativePrepared,
    subscribeNative: (listener) => {
      state.nativeListeners.add(listener)

      return () => state.nativeListeners.delete(listener)
    },
    subscribeBrowser: (listener) => {
      state.browserListeners.add(listener)

      return () => state.browserListeners.delete(listener)
    },
  })

  return { state, delivery }
}

test('the browser engine answers until a native session is prepared, then the native one does', () => {
  const { state, delivery } = engines()
  const heard: (string | null)[] = []
  delivery((value) => heard.push(value))

  state.browserListeners.forEach((listener) => listener('browser-1'))
  state.nativeListeners.forEach((listener) => listener('native-ignored'))
  state.nativePrepared = true
  state.browserListeners.forEach((listener) => listener('browser-ignored'))
  state.nativeListeners.forEach((listener) => listener('native-1'))

  expect(heard).toEqual(['browser-1', 'native-1'])
})

test('unsubscribing leaves both engines', () => {
  const { state, delivery } = engines()
  const stop = delivery(() => undefined)

  expect(state.nativeListeners.size + state.browserListeners.size).toBe(2)
  stop()
  expect(state.nativeListeners.size + state.browserListeners.size).toBe(0)
})
