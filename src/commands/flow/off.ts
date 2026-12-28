import {Args} from '@oclif/core'

import {AgentCommand, agentKeyNeeded} from '../../agent-base-command.js'
import {AgentReply} from '../../lib/platform.js'

export default class FlowOff extends AgentCommand<typeof FlowOff> {
  static summary = 'Turn a flow off, from the next document on.'

  static description = `${agentKeyNeeded('Live')}

No new documents are processed in that direction until it is on again.`

  static examples = ['<%= config.bin %> flow off 9c1b2a3d-...']

  static args = {
    id: Args.string({description: 'Flow id or name (from `flow list` or `partner get`).', required: true}),
  }

  async run(): Promise<AgentReply> {
    const client = await this.getAuthedClient()
    const reply = await client.agentTool('archive', {type: 'flow', id: this.requireId(this.args.id, 'flow id'), action: 'turn_off'})
    this.log(reply.message)
    return reply
  }
}
