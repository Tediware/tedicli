import {Args, Flags} from '@oclif/core'

import {AgentCommand, agentKeyNeeded, given} from '../agent-base-command.js'
import {AgentReply} from '../lib/platform.js'

export default class Discard extends AgentCommand<typeof Discard> {
  static summary = 'Throw away changes to a partner that are saved and not live.'

  static description = `${agentKeyNeeded('Test')}

What is live stays as it is. It takes the changes this key made, or the ones whose numbers you give; another person's need a Live key. Discarded changes cannot be brought back.`

  static examples = ['<%= config.bin %> discard ACME', '<%= config.bin %> discard ACME --change 3']

  static args = {
    partner: Args.string({description: 'Partner key.', required: true}),
  }

  static flags = {
    change: Flags.integer({description: 'The number of a change, from `partner get`. Repeatable.', min: 1, multiple: true}),
  }

  async run(): Promise<AgentReply> {
    const client = await this.getAuthedClient()
    const reply = await client.agentTool('discard', given({partnerKey: this.requireId(this.args.partner, 'partner key'), changes: this.flags.change}))
    this.log(reply.message)
    return reply
  }
}
