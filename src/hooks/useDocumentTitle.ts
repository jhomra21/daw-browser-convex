import { createEffect, type Accessor } from 'solid-js'
import { createDocumentTitle } from '~/lib/document-title'

export const useDocumentTitle = (projectName: Accessor<string | undefined>) => {
  createEffect(
    () => createDocumentTitle(projectName()),
    (title) => { document.title = title },
  )
}
