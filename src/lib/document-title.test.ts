import { expect, test } from 'bun:test'

import { productName } from '../../apps/desktop/product'
import { createDocumentTitle } from './document-title'

test('the window title is the project name then the product name', () => {
  expect(createDocumentTitle('Night Drive')).toBe(`Night Drive - ${productName}`)
})

test('the window title is the product name alone without a project', () => {
  expect(createDocumentTitle(undefined)).toBe(productName)
  expect(createDocumentTitle('  ')).toBe(productName)
})
