import { useStore } from './store'

export function tellPicturesNotSent(howMany: number): void {
  if (!howMany) return
  useStore
    .getState()
    .showToast(
      howMany === 1
        ? 'The picture you pasted was not sent'
        : 'The pictures you pasted were not sent'
    )
}
