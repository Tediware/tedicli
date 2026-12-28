import {Args, Flags} from '@oclif/core'

import {AgentCommand, agentKeyNeeded, given} from '../../agent-base-command.js'
import {EXIT_DEFECT, EXIT_UNUSABLE, TediError} from '../../lib/errors.js'
import {RerunReply} from '../../lib/platform.js'
import {parseSince} from '../../lib/time.js'
import {CHANGE_INTERVAL_MS, sleep, waitTiming} from '../../lib/wait.js'

export default class TransactionRerun extends AgentCommand<typeof TransactionRerun> {
  static summary = 'Run failed transactions again, from their stored input, on what is live now.'

  static description = `${agentKeyNeeded('Live')}

For after you fixed the cause of a failure and published the fix. This is not \`transaction resend\`, which sends the same bytes again. Give transaction ids or trace guids, or --partner with --failed-since for everything of that partner that failed since then.

Inbound transactions that were delivered with mappingFailed set run again too, and your webhook is called a second time for each, also when the output still does not fit. Each transaction keeps its trace and control numbers and is not billed again.

It waits up to a minute. Exit 0 when all of them came through, 1 when one still has an error, did not start or was skipped, 2 when some were still running or more than 200 had failed. In that case it prints the command that goes on with the rest. --rerun asks how an earlier rerun went, and runs nothing.`

  static examples = [
    '<%= config.bin %> transaction rerun 8f14e45f-...',
    '<%= config.bin %> transaction rerun --partner ACME --failed-since 2h',
    '<%= config.bin %> transaction rerun --rerun 3b7d...',
  ]

  static strict = false

  static args = {
    transaction: Args.string({description: 'Transaction id or trace guid. Give several to run each of them.', ignoreStdin: true}),
  }

  static flags = {
    partner: Flags.string({char: 'p', description: 'With --failed-since: the partner key.', dependsOn: ['failed-since']}),
    'failed-since': Flags.string({
      description: 'Everything that failed at or after this time: ISO 8601 with a zone, a bare date (UTC midnight), or 30m, 2h, 3d.',
      dependsOn: ['partner'],
    }),
    rerun: Flags.string({description: 'The id of an earlier rerun. Runs nothing.'}),
  }

  async run(): Promise<RerunReply> {
    const {argv} = await this.parse(TransactionRerun)
    const transactions = (argv as string[]).map((id) => this.requireId(id, 'transaction id'))
    const since = this.flags['failed-since']
    if ([transactions.length > 0, since !== undefined, this.flags.rerun !== undefined].filter(Boolean).length !== 1) {
      throw new TediError('Give transaction ids, or --partner with --failed-since, or --rerun.')
    }

    const client = await this.getAuthedClient()
    const {intervalMs, timeoutMs} = waitTiming(CHANGE_INTERVAL_MS)
    const deadline = Date.now() + timeoutMs
    const first = await client.agentTool<RerunReply>(
      'transaction_rerun',
      given({
        transactions: transactions.length > 0 ? transactions : undefined,
        partnerKey: this.flags.partner,
        failedSince: since === undefined ? undefined : parseSince(since),
        rerun: this.flags.rerun,
      }),
    )
    this.log(first.message)

    let reply = first
    while (reply.counts.running > 0) {
      if (Date.now() >= deadline) {
        throw new TediError(`${reply.counts.running} still running.`, {suggestions: [`Ask again with \`tedi transaction rerun --rerun ${first.rerun}\`. It runs nothing again.`]})
      }
      await sleep(intervalMs)
      reply = await client.agentTool<RerunReply>('transaction_rerun', {rerun: first.rerun})
    }
    if (reply !== first) {
      this.log('')
      this.log(reply.message)
      // Only the first answer says what was passed over, and where to go on.
      reply = {
        ...reply,
        skipped: first.skipped,
        notFound: first.notFound,
        nextFailedSince: first.nextFailedSince,
        counts: {...reply.counts, skipped: first.counts.skipped},
      }
    }

    const {stillWithErrors, notStarted, skipped} = reply.counts
    const bad = stillWithErrors + notStarted + skipped + reply.notFound.length > 0
    if (reply.nextFailedSince) this.log(`There are more. Go on with: tedi transaction rerun --partner ${this.flags.partner} --failed-since ${reply.nextFailedSince}`)
    if (bad) process.exitCode = EXIT_DEFECT
    else if (reply.nextFailedSince) process.exitCode = EXIT_UNUSABLE
    return reply
  }
}
