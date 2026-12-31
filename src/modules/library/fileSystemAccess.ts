import { isSupportedSongFile } from './songImport'
import { deleteRecord, get, put } from '../storage/indexedDb'

export interface PickedSongFolder {
  name: string
  files: File[]
}

interface DesktopFolderFilePayload {
  name: string
  data: Uint8Array | ArrayBuffer | ArrayLike<number>
}

interface DesktopFolderScanResult {
  name: string
  folderPath: string
  files: DesktopFolderFilePayload[]
}

interface DesktopSongFolderBridge {
  pickSongFolder?: () => Promise<DesktopFolderScanResult | null>
  rescanSongFolder?: (folderPath: string) => Promise<DesktopFolderScanResult | null>
  removeApprovedFolder?: (folderPath: string) => Promise<boolean>
}

interface FileSystemEntryLike {
  kind: 'file' | 'directory'
  name: string
  getFile?: () => Promise<File>
  values?: () => AsyncIterable<FileSystemEntryLike>
  queryPermission?: (descriptor?: { mode: string }) => Promise<string>
  requestPermission?: (descriptor?: { mode: string }) => Promise<string>
}

interface DirectoryHandleLike extends FileSystemEntryLike {
  kind: 'directory'
  values: () => AsyncIterable<FileSystemEntryLike>
}

interface DesktopPathHandle {
  kind: 'desktop-path'
  path: string
}

type StoredFolderHandle = DirectoryHandleLike | DesktopPathHandle

function getDesktopBridge(): DesktopSongFolderBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { pianogameDesktop?: DesktopSongFolderBridge }).pianogameDesktop
}

function isDesktopPathHandle(handle: unknown): handle is DesktopPathHandle {
  return Boolean(
    handle
    && typeof handle === 'object'
    && (handle as { kind?: unknown }).kind === 'desktop-path'
    && typeof (handle as { path?: unknown }).path === 'string',
  )
}

function toFileList(entries: DesktopFolderFilePayload[]): File[] {
  const files: File[] = []
  for (const entry of entries) {
    if (!entry?.name || !isSupportedSongFile(entry.name)) continue
    const bytes = entry.data instanceof Uint8Array
      ? entry.data
      : entry.data instanceof ArrayBuffer
        ? new Uint8Array(entry.data)
        : new Uint8Array(Array.from(entry.data))
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    files.push(new File([copy], entry.name))
  }
  return files
}

export function supportsWebkitDirectory(): boolean {
  if (typeof document === 'undefined') return false
  const input = document.createElement('input')
  return 'webkitdirectory' in input
}

export function supportsFileSystemAccess(): boolean {
  if (typeof window === 'undefined') return false
  const desktop = getDesktopBridge()
  return Boolean(desktop?.pickSongFolder) || 'showDirectoryPicker' in window || supportsWebkitDirectory()
}

export async function saveFolderHandle(folderName: string, handle: unknown): Promise<void> {
  try {
    if (!folderName) return
    await put('app-state', { key: `folder-handle:${folderName}`, handle })
  } catch (e) {
    console.warn('[FS Access] Cannot save directory handle in IndexedDB:', e)
  }
}

export async function getFolderHandle(folderName: string): Promise<StoredFolderHandle | null> {
  try {
    const record = await get<{ key: string; handle: StoredFolderHandle }>('app-state', `folder-handle:${folderName}`)
    return record?.handle ?? null
  } catch (e) {
    console.warn('[FS Access] Cannot get directory handle from IndexedDB:', e)
    return null
  }
}

export async function removeSavedFolderHandle(folderName: string): Promise<void> {
  try {
    const handle = await getFolderHandle(folderName)
    if (isDesktopPathHandle(handle)) {
      await getDesktopBridge()?.removeApprovedFolder?.(handle.path)
    }
  } catch (e) {
    console.warn('[FS Access] Could not revoke desktop folder approval:', e)
  }
  try {
    await deleteRecord('app-state', `folder-handle:${folderName}`)
  } catch (e) {
    console.warn('[FS Access] Could not delete folder handle:', e)
  }
}

function pickSongFilesViaInput(targetFolderName?: string): Promise<PickedSongFolder | null> {
  if (typeof document === 'undefined') return Promise.resolve(null)
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.setAttribute('webkitdirectory', '')
    input.style.display = 'none'

    let settled = false
    const finish = (value: PickedSongFolder | null) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(value)
    }

    input.addEventListener('change', () => {
      const selected = input.files ? Array.from(input.files) : []
      if (!selected.length) {
        finish(null)
        return
      }
      const firstRel = (selected[0] as File & { webkitRelativePath?: string }).webkitRelativePath || ''
      const inferredName = firstRel.split('/')[0] || 'Folder'
      const files = selected.filter(file => isSupportedSongFile(file.name))
      finish({ name: targetFolderName || inferredName, files })
    }, { once: true })

    input.addEventListener('cancel', () => finish(null), { once: true })

    document.body.appendChild(input)
    input.click()
  })
}

export async function pickSongFilesFromFolder(targetFolderName?: string): Promise<PickedSongFolder | null> {
  // 1) Native Electron folder picker (reliable on Linux AppImage/.deb & Windows)
  const desktop = getDesktopBridge()
  if (desktop?.pickSongFolder) {
    const picked = await desktop.pickSongFolder()
    if (!picked) return null
    const folderName = targetFolderName || picked.name || 'Folder'
    const stored: DesktopPathHandle = { kind: 'desktop-path', path: picked.folderPath }
    await saveFolderHandle(picked.name, stored)
    if (targetFolderName && targetFolderName !== picked.name) {
      await saveFolderHandle(targetFolderName, stored)
    }
    return { name: folderName, files: toFileList(picked.files) }
  }

  // 2) Chromium File System Access API
  const picker = (window as unknown as { showDirectoryPicker?: () => Promise<DirectoryHandleLike> }).showDirectoryPicker
  if (picker) {
    let handle: DirectoryHandleLike
    try {
      handle = await picker()
    } catch (error) {
      if (error && typeof error === 'object' && 'name' in error) {
        const name = (error as { name?: unknown }).name
        if (name === 'AbortError') return null
        if (name === 'SecurityError' || name === 'NotAllowedError' || name === 'TypeError') {
          if (supportsWebkitDirectory()) {
            return pickSongFilesViaInput(targetFolderName)
          }
        }
      }
      throw error
    }
    const folderName = targetFolderName || handle.name
    await saveFolderHandle(handle.name, handle)
    if (targetFolderName && targetFolderName !== handle.name) {
      await saveFolderHandle(targetFolderName, handle)
    }
    const files = await collectSongFiles(handle)
    return { name: folderName, files }
  }

  // 3) Fallback directory input (Firefox, Safari, restricted WebViews)
  if (supportsWebkitDirectory()) {
    return pickSongFilesViaInput(targetFolderName)
  }
  return null
}

export async function rescanSongFilesFromFolder(folderName: string, allowPickerFallback = true): Promise<PickedSongFolder | null> {
  const handle = await getFolderHandle(folderName)
  if (isDesktopPathHandle(handle)) {
    const rescan = getDesktopBridge()?.rescanSongFolder
    if (rescan) {
      try {
        const result = await rescan(handle.path)
        if (result) {
          return { name: folderName, files: toFileList(result.files) }
        }
      } catch (e) {
        console.warn('[FS Access] Desktop folder rescan failed:', e)
      }
    }
  } else if (handle) {
    try {
      if (handle.queryPermission) {
        let state = await handle.queryPermission({ mode: 'read' })
        if (state !== 'granted' && allowPickerFallback && handle.requestPermission) {
          state = await handle.requestPermission({ mode: 'read' })
        }
        if (state === 'granted') {
          const files = await collectSongFiles(handle)
          return { name: folderName, files }
        }
      } else {
        const files = await collectSongFiles(handle)
        return { name: folderName, files }
      }
    } catch (e) {
      console.warn('[FS Access] Silent rescan with handle failed:', e)
    }
  }

  if (!allowPickerFallback) {
    return null
  }

  // Fallback to picker ONCE to establish handle for future silent rescans
  return pickSongFilesFromFolder(folderName)
}

export async function pickMidiFilesFromFolder(): Promise<PickedSongFolder | null> {
  return pickSongFilesFromFolder()
}

async function collectSongFiles(directory: DirectoryHandleLike): Promise<File[]> {
  const files: File[] = []
  let count = 0
  for await (const entry of directory.values()) {
    if (entry.kind === 'file' && isSupportedSongFile(entry.name) && entry.getFile) {
      try {
        files.push(await entry.getFile())
        count++
        if (count % 25 === 0) {
          await new Promise(resolve => setTimeout(resolve, 20))
        }
      } catch (error) {
        console.warn('[FS Access] Failed to read file:', entry.name, error)
      }
    }
    if (entry.kind === 'directory' && entry.values) {
      try {
        files.push(...await collectSongFiles(entry as DirectoryHandleLike))
      } catch (error) {
        console.warn('[FS Access] Failed to scan subfolder:', entry.name, error)
      }
    }
  }
  return files
}
