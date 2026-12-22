import {Flags} from '@oclif/core'

import {PlatformCommand, SERVER_DATA} from '../../platform-base-command.js'
import {TransactionCounts} from '../../lib/platform.js'
import {setCell} from '../../lib/render.js'
import {cell, renderTable} from '../../lib/table.js'

export default class TransactionSummary extends PlatformCommand<typeof TransactionSummary> {
  static summary = 'Count your EDI transactions by day, transaction set, direction and usage indicator.'

  static description = `${SERVER_DATA}

With no dates it covers yesterday and today, so one call answers "did everything go out yesterday?". Days are days in your organization's time zone, which the output names. A combination with no transactions has no row, so a missing row means zero.

DELIVERED, ERROR and PROCESSING count the statuses \`transaction list\` shows, and add up to TOTAL. SENT is counted separately: the documents that left their delivery step, whatever their status. A document that reached the partner and then failed at a later step, such as a notification webhook, counts in both SENT and ERROR. On an outbound row, TOTAL minus SENT is what did not go out, or has not yet; on an inbound row, SENT is what was handed to your system.

A 997 received from a partner that does not have 997 as an inbound transaction set counts as an error. A send refused at submission creates no transaction and is not counted. Test documents are counted on their own rows, flagged after the set: 850 (T).`

  static examples = [
    '<%= config.bin %> transaction summary',
    '<%= config.bin %> transaction summary --direction outbound --partner ACME',
    '<%= config.bin %> transaction summary --from 2026-12-01 --to 2026-12-31 --group-by total',
    '<%= config.bin %> transaction summary --set 850 --json',
  ]

  static flags = {
    ...PlatformCommand.transactionFilterFlags,
    from: Flags.string({
      description:
        "First day to count, as YYYY-MM-DD in your organization's time zone. Defaults to the day before --to. Transactions are kept for 45 days, so the earliest day is about 44 days ago.",
    }),
    to: Flags.string({
      description: "Last day to count, included, as YYYY-MM-DD in your organization's time zone. Defaults to today.",
    }),
    'group-by': Flags.option({
      options: ['day', 'total'] as const,
      description: 'Count each day separately (day, the default) or add the whole range up (total).',
    })(),
  }

  async run(): Promise<TransactionCounts> {
    const client = await this.getAuthedClient()
    const summary = await client.transactionSummary({
      from: this.flags.from,
      to: this.flags.to,
      groupBy: this.flags['group-by'],
      direction: this.flags.direction,
      transactionSetIdentifier: this.flags.set,
      partner: this.flags.partner,
      reference: this.flags.reference,
      trace: this.flags.trace,
      ackStatus: this.flags.ack,
      status: this.flags.status,
      warnings: this.flags.warnings,
    })

    // The server resolves the range, so the output always says which one it was.
    const range = `${summary.from} to ${summary.to} (${summary.timeZone})`

    if (summary.counts.length === 0) {
      this.log(`No transactions match from ${range}.`)
      return summary
    }

    const byDay = this.flags['group-by'] !== 'total'
    this.log(`Transactions from ${range}`)
    this.log('')
    this.log(
      renderTable([
        [...(byDay ? ['DATE'] : []), 'SET', 'DIRECTION', 'TOTAL', 'SENT', 'DELIVERED', 'ERROR', 'PROCESSING'],
        ...summary.counts.map((c) => [
          ...(byDay ? [cell(c.date)] : []),
          setCell(c.transactionSetIdentifier, c.usageIndicator),
          c.direction,
          String(c.total),
          String(c.sent),
          String(c.delivered),
          String(c.error),
          String(c.processing),
        ]),
      ]),
    )
    return summary
  }
}
