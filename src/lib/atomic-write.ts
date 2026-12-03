import {rmSync} from 'node:fs'
import {chmod, FileHandle, mkdir, open, rename, rm, writeFile} from 'node:fs/promises'
import {constants as osConstants} from 'node:os'
import {dirname} from 'node:path'

import {FileAccessError, TediError} from './errors.js'

/**
 * Write a file atomically with a guaranteed mode.
 *
 * The content is written to a sibling temp file (created with the requested
 * mode, then chmod'd to defeat umask) and renamed into place. rename(2) is
 * atomic within a filesystem, so readers never observe a partial file, and the
 * secret content never exists at the final path under loose permissions, which
 * matters for credential storage.
 *
 * A failure is reported against the path the caller asked for, never the temp
 * path, and the temp file is removed so a full disk or a bad directory does not
 * leave a stray `.tmp` behind.
 */
export async function writeFileAtomic(
  file: string,
  data: string | Uint8Array,
  mode: number,
  encoding: BufferEncoding = 'utf8',
): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  try {
    await mkdir(dirname(file), {recursive: true})
    await writeFile(tmp, data, typeof data === 'string' ? {encoding, mode} : {mode})
    await chmod(tmp, mode)
    await rename(tmp, file)
  } catch (err) {
    await rm(tmp, {force: true}).catch(() => {})
    throw new FileAccessError('write', file, err)
  }
}

/** The signals a user (or a CI runner) stops a long download with. */
const STOP_SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']

/**
 * `writeFileAtomic` for content that arrives as a stream: a download too large
 * to hold in memory. Returns the number of bytes written.
 *
 * The same guarantee holds: the target is only ever the old file or the whole
 * new one. Here that also covers a download that fails halfway, and a run
 * stopped with Ctrl-C (or SIGTERM, SIGHUP), which would otherwise end the
 * process before any `finally` and strand a partial temp file beside the
 * target. While the write is in flight those signals remove the temp file and
 * are then raised again, so the process still dies of the signal. An exit with
 * 128 + n only looks the same: a shell loop that sees a normal exit assumes the
 * Ctrl-C was dealt with and starts the next iteration.
 *
 * A TediError out of `chunks` (the download failing) is passed on as it is;
 * anything else is a filesystem failure, reported against the target.
 */
export async function writeStreamAtomic(file: string, chunks: AsyncIterable<Uint8Array>, mode: number): Promise<number> {
  const tmp = `${file}.${process.pid}.tmp`
  let renamed = false
  const removeTmp = () => {
    if (renamed) return
    try {
      rmSync(tmp, {force: true})
    } catch {
      // Best effort: nothing more can be done on the way out.
    }
  }
  const onSignal = (signal: NodeJS.Signals) => {
    removeTmp()
    // `once` has already removed this listener. With none left, the signal has
    // its default effect again; with another one, it would not end the process.
    if (process.listenerCount(signal) > 0) process.exit(128 + (osConstants.signals[signal] ?? 0))
    process.kill(process.pid, signal)
  }
  for (const signal of STOP_SIGNALS) process.once(signal, onSignal)
  process.once('exit', removeTmp)

  let handle: FileHandle | undefined
  let bytes = 0
  try {
    await mkdir(dirname(file), {recursive: true})
    handle = await open(tmp, 'w', mode)
    for await (const chunk of chunks) {
      for (let offset = 0; offset < chunk.length; ) {
        const {bytesWritten} = await handle.write(chunk, offset)
        offset += bytesWritten
      }
      bytes += chunk.length
    }
    await handle.close()
    handle = undefined
    await chmod(tmp, mode)
    await rename(tmp, file)
    renamed = true
    return bytes
  } catch (err) {
    await handle?.close().catch(() => {})
    await rm(tmp, {force: true}).catch(() => {})
    if (err instanceof TediError) throw err
    throw new FileAccessError('write', file, err)
  } finally {
    for (const signal of STOP_SIGNALS) process.removeListener(signal, onSignal)
    process.removeListener('exit', removeTmp)
  }
}
