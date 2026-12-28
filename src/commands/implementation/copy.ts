import {Args, Flags} from '@oclif/core'

import {AgentCommand, agentKeyNeeded, given} from '../../agent-base-command.js'
import {AgentReply} from '../../lib/platform.js'

export default class ImplementationCopy extends AgentCommand<typeof ImplementationCopy> {
  static summary = "Copy an implementation from Tediware's public library into your account."

  static description = `${agentKeyNeeded('Test')}

Find one with \`implementation list --public --set 850\`. A partner's name on it does not mean that it fits: read the copy with \`implementation guide\`, compare it with the partner's own guide, and correct what differs with \`implementation edit\`. When the library has none for the partner, send the guide with \`implementation upload\`.`

  static examples = ['<%= config.bin %> implementation copy "Acme 850"', '<%= config.bin %> implementation copy 9c1b2a3d-... --name "Acme 850 (stores)"']

  static args = {
    implementation: Args.string({description: 'The public implementation, by name or id.', required: true}),
  }

  static flags = {
    name: Flags.string({description: 'What to call the copy.'}),
  }

  async run(): Promise<AgentReply> {
    const client = await this.getAuthedClient()
    const reply = await client.agentTool('implementation_copy', given({implementation: this.requireId(this.args.implementation, 'implementation'), name: this.flags.name}))
    this.log(reply.message)
    return reply
  }
}
