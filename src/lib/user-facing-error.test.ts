import { expect, test } from 'bun:test'

import { userFacingError } from './user-facing-error'

const fallback = 'Something went wrong.'

// What the Convex client throws: a raw message string, with the typed control error on `data`.
const convexFailure = (message: string) => Object.assign(
  new Error(`[CONVEX M(trackFreezes:begin)] [Request ID: 1a2b3c] Server Error Uncaught ConvexError: {"message":"${message}"} at fail (../../convex/errors.ts:11:8)`),
  { data: { version: 'v1', code: 'validation', message } },
)

test('a Convex failure shows the text the server wrote for the user', () => {
  expect(userFacingError(convexFailure('This track is already frozen.'), fallback)).toBe('This track is already frozen.')
})

test('a file the app could not keep for export asks for another folder', () => {
  const error = new Error("Error invoking remote method 'daw:export:pick-output-file': FileCapabilityError: The selected output could not be retained securely.")

  expect(userFacingError(error, fallback)).toBe("Couldn't save to that location. Choose another folder.")
})

test('raw IPC and server text without a user message becomes the fallback', () => {
  expect(userFacingError(new Error("Error invoking remote method 'daw:x': Error: boom"), fallback)).toBe(fallback)
  expect(userFacingError(new Error('[CONVEX Q(projects:get)] Server Error'), fallback)).toBe(fallback)
  expect(userFacingError(new Error('Uncaught TypeError: x is not a function'), fallback)).toBe(fallback)
  expect(userFacingError('[CONVEX M(a:b)] Server Error', fallback)).toBe(fallback)
})

test('an ordinary message or a non-error value is handled', () => {
  expect(userFacingError(new Error('There is not enough disk space.'), fallback)).toBe('There is not enough disk space.')
  expect(userFacingError(undefined, fallback)).toBe(fallback)
  expect(userFacingError(new Error(''), fallback)).toBe(fallback)
})
