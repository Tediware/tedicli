import {Args} from '@oclif/core'

import {AgentCommand, agentKeyNeeded} from '../../agent-base-command.js'
import {AgentReply} from '../../lib/platform.js'

export default class FlowOn extends AgentCommand<typeof FlowOn> {
  static summary = 'Turn a flow on, so that it processes documents.'

  static description = `${agentKeyNeeded('Live')}

A partner's first inbound flow starts off when it is published.`

  static examples = ['<%= config.bin %> flow on 9c1b2a3d-...']

  static args = {
    id: Args.string({description: 'Flow id or name (from `flow list` or `partner get`).', required: true}),
  }

  async run(): Promise<AgentReply> {
    const client = await this.getAuthedClient()
    const reply = await client.agentTool('archive', {type: 'flow', id: this.requireId(this.args.id, 'flow id'), action: 'turn_on'})
    this.log(reply.message)
    return reply
  }
}
