function readFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject))
}

function readBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject))
}

async function walk(entry: FileSystemEntry, out: File[]): Promise<void> {
  if (entry.isFile) {
    out.push(await readFile(entry as FileSystemFileEntry))
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    // readEntries は一度に全部返すとは限らないので、空になるまで繰り返す
    for (;;) {
      const batch = await readBatch(reader)
      if (batch.length === 0) break
      for (const child of batch) await walk(child, out)
    }
  }
}

/** ドロップされたファイルとフォルダ（中身を再帰的に）から File の一覧を作る。 */
export async function filesFromDataTransfer(dt: DataTransfer): Promise<File[]> {
  // entry は await の前にまとめて取り出す（await の後では DataTransfer が無効になる）
  const entries = Array.from(dt.items)
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((e): e is FileSystemEntry => e !== null)
  if (entries.length === 0) return Array.from(dt.files)
  const out: File[] = []
  for (const entry of entries) await walk(entry, out)
  return out
}
