import type { PastedPicture } from '@shared/pastedPictures'
import { useStore } from './store'

export function tellPicturesNotSent(pictures: readonly PastedPicture[]): void {
  if (!pictures.length) return
  useStore
    .getState()
    .showToast(
      pictures.length === 1
        ? 'The picture you pasted was not sent'
        : 'The pictures you pasted were not sent'
    )
}
