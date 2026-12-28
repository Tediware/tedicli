import {Flags} from '@oclif/core'

import {AgentCommand, given} from '../agent-base-command.js'
import {EXIT_DEFECT, EXIT_UNUSABLE, TediError} from '../lib/errors.js'
import {ReplayReply} from '../lib/platform.js'
import {sleep, waitTiming} from '../lib/wait.js'

export default class Replay extends AgentCommand<typeof Replay> {
  static summary = 'See what changes would do to past transactions, before you publish them.'

  static description = `Runs a partner's latest transactions on the Tediware server through what is live and through the changes, and compares what comes out; an agent API key is required, at level Test or Live. Nothing is sent and nothing changes.

It takes the same flags as \`publish\`. It waits up to a minute for the result. Exit 0 when no transaction would have a new error, 1 when one would or when files would no longer reach the partner, 2 when nothing was proved: there were no past transactions, the check stopped early, or it had not finished.

--check reads what an earlier check found, and starts nothing. With --transaction it shows all the values of one example.`

  static examples = [
    '<%= config.bin %> replay --partner ACME',
    '<%= config.bin %> replay --mapping "Acme 856" --mapping-version 5 --partner ACME --documents 50',
    '<%= config.bin %> replay --check 7c2e... --transaction 8f14e45f-...',
  ]

  static flags = {
    ...AgentCommand.versionFlags,
    documents: Flags.integer({description: 'How many past transactions of each set to run, the latest first.', min: 1}),
    check: Flags.string({description: 'The id of an earlier check. Repeatable.', multiple: true}),
    transaction: Flags.string({description: 'With --check: one transaction, with every value that differs.', dependsOn: ['check']}),
  }

  async run(): Promise<ReplayReply> {
    const client = await this.getAuthedClient()
    const {intervalMs, timeoutMs} = waitTiming()
    const deadline = Date.now() + timeoutMs
    let reply = await client.agentTool<ReplayReply>(
      'replay',
      given({...this.versionArguments(this.flags), documents: this.flags.documents, checks: this.flags.check, transaction: this.flags.transaction}),
    )
    const checks = (reply.checks ?? []).map((check) => check.id)
    while (reply.finished === false) {
      if (Date.now() >= deadline) {
        throw new TediError('The check has not finished.', {suggestions: [`Read it later with \`tedi replay ${checks.map((id) => `--check ${id}`).join(' ')}\`.`]})
      }
      await sleep(intervalMs)
      reply = await client.agentTool<ReplayReply>('replay', {checks})
    }

    this.log(reply.message)
    if (checks.length > 0 && !this.flags.transaction) this.log(`Read it again with: tedi replay ${checks.map((id) => `--check ${id}`).join(' ')}`)
    if (!this.flags.transaction) process.exitCode = verdict(reply)
    return reply
  }
}

function verdict(reply: ReplayReply): number {
  const checks = reply.checks ?? []
  const worse = checks.some(({result}) => (result?.files?.lost ?? 0) > 0 || (result?.sets ?? []).some((set) => set.nowErrors > 0))
  if (worse) return EXIT_DEFECT

  // No sets at all is an answer: the changes reach no transaction. Sets of
  // which nothing was run is not one.
  const proved = checks.every(({status, result}) => {
    const sets = result?.sets ?? []
    return status === 'finished' && !result?.stoppedBy && (sets.length === 0 || sets.some((set) => set.tried > 0))
  })
  return proved ? 0 : EXIT_UNUSABLE
}
