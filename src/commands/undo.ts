import {Args, Flags} from '@oclif/core'

import {AgentCommand, agentKeyNeeded, given} from '../agent-base-command.js'
import {TediError} from '../lib/errors.js'
import {AgentReply} from '../lib/platform.js'

export default class Undo extends AgentCommand<typeof Undo> {
  static summary = 'Take a publish back: its partners run what they ran before it.'

  static description = `${agentKeyNeeded('Live')}

Give the publish id that \`publish\` printed, or --partner alone for that partner's latest publish. A partner that has published since is left alone, and the reply names it.

It does not cover what never waited for a publish: what is inside an envelope, a webhook's URL, logins, names, schedules and control numbers. Transactions that were already sent stay as they were sent.`

  static examples = [
    '<%= config.bin %> undo 5d1c2b3a-...',
    '<%= config.bin %> undo 5d1c2b3a-... --partner ACME',
    '<%= config.bin %> undo --partner ACME',
  ]

  static args = {
    publish: Args.string({description: 'The id of the publish to undo.', ignoreStdin: true}),
  }

  static flags = {
    partner: Flags.string({char: 'p', description: 'Undo it for this partner only. Repeatable with a publish id.', multiple: true}),
  }

  async run(): Promise<AgentReply> {
    const {partner} = this.flags
    // An id that a script left empty must not become "the latest publish".
    const publishId = this.args.publish === undefined ? undefined : this.requireId(this.args.publish, 'publish id')
    if (publishId === undefined && partner?.length !== 1) {
      throw new TediError('Give a publish id, or one --partner for its latest publish.')
    }

    const client = await this.getAuthedClient()
    const reply = await client.agentTool('undo', publishId === undefined ? {partnerKey: partner![0]} : given({publishId, partnerKeys: partner}))
    this.log(reply.message)
    return reply
  }
}
