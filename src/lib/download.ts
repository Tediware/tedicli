/**
 * Downloads: the two reads that can run to hundreds of megabytes,
 * `GET /platform/artifacts/:id` and `GET /platform/results/:id/payload`, and
 * the storage URL either one can hand back instead (API.md, "Large
 * downloads").
 *
 * Every other API call keeps `fetchWithTimeout`'s fixed deadline, which covers
 * reading the body. That is right for a JSON answer of a few kilobytes and
 * wrong here: a 500 MB artifact on an ordinary connection takes minutes, and
 * a total deadline fails it no matter how steadily the bytes arrive. So a
 * download times out on *silence* instead: the clock runs only while the CLI
 * is waiting on the network (for the response headers, then for each chunk)
 * and restarts whenever data arrives. It is stopped while the caller is busy
 * with a chunk, so a slow disk or a stalled pipe on stdout is never blamed on
 * the server.
 */

import {constants as bufferConstants} from 'node:buffer'

import {DownloadFailedError, PayloadTooLongError, TediError} from './errors.js'

/** How long a download may go without receiving any data before it is stopped. */
export const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000

/**
 * The idle timeout in force. TEDI_DOWNLOAD_IDLE_TIMEOUT_MS overrides the
 * default, so the stall path is testable in milliseconds and a user on a
 * connection that pauses for longer than that can widen it.
 */
export function downloadIdleTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.TEDI_DOWNLOAD_IDLE_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : DOWNLOAD_IDLE_TIMEOUT_MS
}

/** Who is on the other end, for the error messages. */
export interface DownloadParty {
  /** Lowercase noun phrase: "the Tediware API at https://...", "the download server". */
  who: string
  /** Extra suggestions when the far end cannot be reached at all. */
  unreachableHints?: string[]
}

export interface DownloadOptions extends DownloadParty {
  headers?: Record<string, string>
  idleMs: number
}

/** An open download: the response headers are in, the body has not been read. */
export interface Download {
  readonly response: Response
  /**
   * The body, chunk by chunk, read from the network only as it is consumed.
   * Iterate it once. It throws only TediErrors (a stall or a broken
   * connection becomes a DownloadFailedError), and leaving the loop early
   * closes the download.
   */
  chunks(): AsyncGenerator<Uint8Array, void, undefined>
  /**
   * The whole body as UTF-8 text, refused with PayloadTooLongError as soon as
   * it outgrows the longest string Node can hold (`maxChars`, defaulting to
   * that limit). Closes the download.
   */
  text(maxChars?: number): Promise<string>
  /** Abandon the download. Harmless after it finished, and safe to repeat. */
  close(): void
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function seconds(ms: number): string {
  return `${Number((ms / 1000).toFixed(3))}s`
}

/**
 * Start a GET and wait for its response headers under the idle clock. A 4xx
 * or 5xx is returned like a 2xx: the caller decides what it means.
 *
 * The URL never reaches a message. For the storage leg it is a credential,
 * and nothing here prints `err.message` from fetch, which could quote it.
 */
export async function openDownload(url: string | URL, opts: DownloadOptions): Promise<Download> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  let stalled = false
  let closed = false

  const disarm = () => {
    if (timer) clearTimeout(timer)
    timer = undefined
  }
  const arm = () => {
    disarm()
    timer = setTimeout(() => {
      stalled = true
      controller.abort()
    }, opts.idleMs)
    // A live socket keeps the process up while there is anything to wait for;
    // the clock itself must never be the thing that does.
    timer.unref()
  }
  const close = () => {
    disarm()
    if (!closed) {
      closed = true
      controller.abort()
    }
  }

  const stallError = (beforeHeaders: boolean) =>
    beforeHeaders
      ? new DownloadFailedError(`${capitalize(opts.who)} did not respond within ${seconds(opts.idleMs)}.`, [
          'The server may be busy or unreachable; try again in a moment.',
          ...(opts.unreachableHints ?? []),
        ])
      : new DownloadFailedError(`The download from ${opts.who} stalled: no data arrived for ${seconds(opts.idleMs)}.`, [
          'Check your network connection and try again.',
        ])

  let response: Response
  arm()
  try {
    response = await fetch(url, {headers: opts.headers, signal: controller.signal})
  } catch (err) {
    disarm()
    if (stalled) throw stallError(true)
    // Node hides the useful part (ECONNREFUSED, ENOTFOUND) in `cause`.
    const code = (err as {cause?: {code?: unknown}} | undefined)?.cause?.code
    throw new DownloadFailedError(`Could not reach ${opts.who}${typeof code === 'string' ? ` (${code})` : ''}.`, [
      'Check your network connection, and any proxy or VPN in the way.',
      ...(opts.unreachableHints ?? []),
    ])
  }
  disarm()

  async function* chunks(): AsyncGenerator<Uint8Array, void, undefined> {
    const body = response.body
    if (!body) return
    const reader = body.getReader()
    try {
      for (;;) {
        let step: Awaited<ReturnType<typeof reader.read>>
        arm()
        try {
          step = await reader.read()
        } catch {
          if (stalled) throw stallError(false)
          // The connection dropped, the length came up short, or a gzip
          // stream would not inflate: all the same to the caller.
          throw new DownloadFailedError(`The download from ${opts.who} broke off before it finished.`, ['Try again.'])
        } finally {
          disarm()
        }
        if (step.done) return
        yield step.value
      }
    } finally {
      close()
    }
  }

  async function text(maxChars: number = bufferConstants.MAX_STRING_LENGTH): Promise<string> {
    // Decoded as it arrives so the length check runs on characters, the unit
    // V8's limit is in, and fires before the whole body has been buffered.
    const decoder = new TextDecoder('utf-8')
    const parts: string[] = []
    let length = 0
    const take = (s: string) => {
      length += s.length
      if (length > maxChars) throw new PayloadTooLongError()
      if (s) parts.push(s)
    }
    try {
      for await (const chunk of chunks()) take(decoder.decode(chunk, {stream: true}))
      take(decoder.decode())
    } finally {
      close()
    }
    return parts.join('')
  }

  return {response, chunks, text, close}
}

/**
 * Read a non-2xx answer's body under the idle clock and hand back an ordinary
 * Response holding it, so the status mapper can read (and clone) it the way it
 * reads any other refusal. A body that will not arrive reads as empty: the
 * status alone still says what happened.
 */
export async function bufferedRefusal(download: Download): Promise<Response> {
  const {status, statusText, headers} = download.response
  let body = ''
  try {
    body = await download.text(1024 * 1024)
  } catch (err) {
    if (!(err instanceof TediError)) throw err
  }
  return new Response(status === 204 || status === 304 ? null : body, {status, statusText, headers})
}

/**
 * The filename a Content-Disposition header names, or null.
 *
 * Handles the forms the platform and S3 send: `filename="a.edi"`, a bare
 * `filename=a.edi`, and RFC 6266's `filename*=UTF-8''a%20b.edi`, which wins
 * over plain `filename` when both are present (S3 sends both for a non-ASCII
 * name). The result is still untrusted: the caller reduces it to a basename.
 */
export function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null
  const params = new Map<string, string>()
  // `;` then name `=` then a quoted string (with backslash escapes) or a token.
  const param = /;\s*([^\s=;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g
  for (const [, name = '', raw = ''] of header.matchAll(param)) {
    const key = name.toLowerCase()
    if (params.has(key)) continue
    const value = raw.trim()
    params.set(key, value.startsWith('"') ? value.slice(1, -1).replace(/\\(.)/g, '$1') : value)
  }

  const extended = params.get('filename*')
  if (extended) {
    const decoded = decodeExtValue(extended)
    if (decoded) return decoded
  }
  const plain = params.get('filename')
  return plain ? plain : null
}

/** RFC 8187 `charset'language'percent-encoded`; UTF-8 and ISO-8859-1 only. */
function decodeExtValue(value: string): string | null {
  const match = /^([^']*)'[^']*'(.*)$/.exec(value)
  if (!match) return null
  const charset = (match[1] ?? '').toLowerCase()
  const encoded = match[2] ?? ''
  try {
    if (charset === 'utf-8') return decodeURIComponent(encoded) || null
    if (charset === 'iso-8859-1') {
      return encoded.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))) || null
    }
  } catch {
    // Malformed percent-encoding: fall back to plain `filename`.
  }
  return null
}
