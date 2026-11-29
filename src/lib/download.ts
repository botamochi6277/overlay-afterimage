/** Blob をファイルとしてダウンロードさせる。 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  // すぐ解放するとダウンロードが始まる前に無効になるブラウザがある
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
