/**
 * Output helpers. The key policy here implements the brief's color rule: colored
 * `console` output is rendered server-side and requested by the CLI *only* when
 * stdout is an interactive terminal and color has not been disabled. Piped or
 * redirected output stays clean, and `markdown` is never colored. `--color`
 * forces it on for a pipe that ends at a pager.
 */

export type OutputFormat = 'console' | 'markdown'

export interface TtyContext {
  /** Override the TTY check (used in tests). Defaults to `process.stdout.isTTY`. */
  isTty?: boolean
}

export interface ColorContext extends TtyContext {
  /** Value of the `--no-color` flag. */
  noColorFlag?: boolean
  /** Value of the `--color` flag: request color even when stdout is not a terminal. */
  colorFlag?: boolean
}

/**
 * Decide whether the CLI should request server-side color for `console` output.
 *
 * Color is requested only when:
 *   - the format is `console` (markdown is never colored), and
 *   - `--no-color` was not passed, and
 *   - either `--color` was passed, or stdout is an interactive terminal with
 *     `NO_COLOR` unset.
 */
export function wantsColor(format: OutputFormat, ctx: ColorContext = {}): boolean {
  if (format !== 'console') return false
  if (ctx.noColorFlag) return false
  if (ctx.colorFlag) return true
  // Per https://no-color.org, NO_COLOR disables color when present AND non-empty.
  // An empty value is intentionally treated as unset, so `NO_COLOR= tedi ...`
  // can re-enable color for a single invocation in a shell that exports it.
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') return false
  const isTty = ctx.isTty ?? Boolean(process.stdout.isTTY)
  return isTty
}

/**
 * Decide whether to ask for the complete element code list when the user didn't
 * say either way.
 *
 * The server truncates long code lists in the `console` variant and appends a
 * footer telling the reader to run the lookup again for the rest. That footer is
 * an interactive affordance: it asks a *person* to type a second command. When
 * stdout is a pipe or a file there is nobody to act on it, so the truncation
 * costs a round trip the caller cannot take. Piped output gets the whole list
 * for the same reason it gets no color.
 *
 * `markdown` is already complete, so there is nothing to ask for there.
 */
export function wantsFullCodeList(format: OutputFormat, ctx: TtyContext = {}): boolean {
  if (format !== 'console') return false
  const isTty = ctx.isTty ?? Boolean(process.stdout.isTTY)
  return !isTty
}

/**
 * Whether a downloaded artifact is safe to print on a terminal: text of some
 * kind. EDI, JSON and XML are what the platform stores; anything else, or a
 * type the server did not name, is treated as binary and kept off the screen.
 */
export function isTextContentType(contentType: string | null): boolean {
  if (!contentType) return false
  const type = contentType.toLowerCase().split(';')[0]?.trim() ?? ''
  if (type.startsWith('text/')) return true
  return /^application\/(json|xml|edi-x12|edi-x12-binary|edifact|edi-consent|x-ndjson)$/.test(type) || type.endsWith('+json') || type.endsWith('+xml')
}

/**
 * Write one chunk of a stream to stdout, waiting out backpressure so a large
 * download is not buffered in memory behind a slow pipe. Resolves false once
 * stdout is gone (the reader quit, as `| head` does: oclif already swallows
 * the EPIPE), so the caller stops reading instead of writing into nothing.
 */
export async function writeChunk(chunk: Uint8Array | string, out: NodeJS.WritableStream & {destroyed?: boolean} = process.stdout): Promise<boolean> {
  if (out.destroyed) return false
  // A Buffer view, not the bare Uint8Array: same bytes, no copy, and anything
  // standing in for stdout that stringifies what it is given gets text.
  const data = typeof chunk === 'string' ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  if (out.write(data)) return true
  await new Promise<void>((resolve) => {
    const done = () => {
      out.removeListener('drain', done)
      out.removeListener('close', done)
      out.removeListener('error', done)
      resolve()
    }
    out.once('drain', done)
    out.once('close', done)
    out.once('error', done)
  })
  return !out.destroyed
}
