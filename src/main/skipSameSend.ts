export function skipSameSend<T>(send: (payload: T) => void): (payload: T) => void {
  let lastSent: string | undefined
  return (payload) => {
    const json = JSON.stringify(payload)
    if (json === lastSent) return
    lastSent = json
    send(payload)
  }
}
