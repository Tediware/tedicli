/**
 * Base class for the data-plane commands (`transaction`, `result`, `feed`,
 * `artifact`, `partner`, `trace`). Unlike the licensed reference, this is the
 * caller's own data, so every command here enables `--json` (oclif prints the
 * `run()` return value, which is the REST response unchanged) and the human
 * rendering is a courtesy on top.
 */

import {Command, Errors, Flags, Interfaces} from '@oclif/core'

import {BaseCommand} from './base-command.js'
import {TediError} from './lib/errors.js'
import {Pagination} from './lib/platform.js'

/** The one line every server-talking command opens its description with. */
export const SERVER_DATA = "Reads your organization's data from the Tediware server; any API key but a sandbox one works."

export abstract class PlatformCommand<T extends typeof Command> extends BaseCommand<T> {
  static enableJsonFlag = true

  protected declare flags: Interfaces.InferredFlags<(typeof PlatformCommand)['baseFlags'] & T['flags']>

  /** Cursor-pagination flags shared by every list command. */
  static paginationFlags = {
    limit: Flags.integer({
      description: 'Rows per page, 1 to 100.',
      min: 1,
      max: 100,
    }),
    cursor: Flags.string({
      description: 'Continue from a previous page (the nextCursor value).',
    }),
  }

  /** The direction filter, worded the same on every list that has one. */
  static directionFlag = Flags.option({
    options: ['inbound', 'outbound'] as const,
    description: 'Only inbound (received from a partner) or outbound (sent to a partner) documents.',
  })

  /** The filters `transaction list` and `transaction summary` share. */
  static transactionFilterFlags = {
    direction: PlatformCommand.directionFlag(),
    set: Flags.string({description: 'Filter by transaction set (e.g. 850).'}),
    partner: Flags.string({description: 'Filter by partner key.'}),
    reference: Flags.string({
      description:
        'Filter by business reference (the PO number on an 850, the invoice number on an 810, the shipment id on an 856). Matches references that begin with the value, case-sensitively.',
    }),
    trace: Flags.string({description: 'Filter by trace GUID.'}),
    status: Flags.string({
      description: 'Filter by processing status.',
      options: ['delivered', 'error', 'processing'],
    }),
    ack: Flags.string({
      description:
        'Filter by acknowledgment status. acknowledged means accepted or rejected; unacknowledged means a delivered document is still waiting on one.',
      options: ['accepted', 'rejected', 'acknowledged', 'unacknowledged'],
    }),
    warnings: Flags.boolean({
      allowNo: true,
      description: 'Only documents that raised warnings; --no-warnings for only the ones that raised none. Omit for both.',
    }),
  }

  /** `--compact`, for the list commands whose rows the server can shorten. */
  static compactFlag = Flags.boolean({
    description:
      'With --json, return each row as the fixed compact set of fields, for scanning, and for counts that `tedi transaction summary` does not give. The table is already compact and does not change.',
  })

  /** Which version of an implementation to read: `schema`, `guide` and `export`. */
  static implementationVersionFlag = Flags.string({
    description:
      'A version number, or `saved` to include the edits that are not live yet. The latest version by default.',
    parse: async (value) => {
      if (value === 'saved' || /^[1-9]\d*$/.test(value)) return value
      throw new Errors.CLIError(`--version takes a version number or 'saved', not '${value}'.`, {exit: 2})
    },
  })

  /**
   * Whether to ask the server for compact rows. Only under --json: the table
   * reads fields the compact rows leave out.
   */
  protected wantsCompact(compact: boolean | undefined): true | undefined {
    return compact && this.jsonEnabled() ? true : undefined
  }

  /** The `--since` filter, parsed by `parseSince` before it is sent. */
  static sinceFlag = Flags.string({
    description:
      'Only entries at or after this time: an ISO 8601 timestamp with a zone (2026-08-19T13:21:19Z), a bare date (UTC midnight), or a relative form (30m, 2h, 3d).',
  })

  /**
   * A reference id as typed, trimmed. An empty one never reaches the server:
   * `GET /platform/partners/` with nothing after the slash is the collection
   * route, and the answer to that is not the answer to any question asked.
   */
  protected requireId(raw: string | undefined, what: string): string {
    const id = (raw ?? '').trim()
    if (id === '') {
      throw new TediError(`The ${what} is empty.`, {
        suggestions: [`Pass a ${what}; they appear in list output, receipts and the dashboard.`],
      })
    }
    return id
  }

  /**
   * Print the human-mode "there is more" hint after a list. JSON mode carries
   * the pagination envelope instead, so callers script against nextCursor.
   */
  protected logPageHint(pagination: Pagination): void {
    if (pagination.hasMore && pagination.nextCursor) {
      this.log('')
      this.log(`More rows exist. Continue with --cursor ${pagination.nextCursor}`)
    }
  }
}
