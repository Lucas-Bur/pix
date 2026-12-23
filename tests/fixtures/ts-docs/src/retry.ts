const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds)
  })

/** Repeat a failing request and double the pause after every attempt. */
export const retryWithBackoff = async <T>(
  request: () => Promise<T>,
  attempts: number,
  pauseMs: number,
): Promise<T> => {
  try {
    return await request()
  } catch (error) {
    if (attempts <= 1) throw error
    await wait(pauseMs)
    return retryWithBackoff(request, attempts - 1, pauseMs * 2)
  }
}
