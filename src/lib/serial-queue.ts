// Runs async tasks one at a time in call order. A failed task rejects its own caller and does not block the next.
export const createSerialQueue = () => {
  let tail: Promise<unknown> = Promise.resolve()

  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task)
    tail = result.catch(() => undefined)

    return result
  }
}
