import { productName } from '../../apps/desktop/product'

export const createDocumentTitle = (projectName: string | undefined) => {
  const name = projectName?.trim()

  return name ? `${name} - ${productName}` : productName
}
