import path from 'path'

export const elementPicksDirIn = (userData: string): string => path.join(userData, 'element-picks')

export const pastedPicturesDirIn = (userData: string): string =>
  path.join(userData, 'palette-pictures')

export const pictureFoldersIn = (userData: string): string[] => [
  elementPicksDirIn(userData),
  pastedPicturesDirIn(userData)
]
