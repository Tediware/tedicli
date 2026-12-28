import {Args, Flags} from '@oclif/core'

import {AgentCommand, agentKeyNeeded, given} from '../agent-base-command.js'
import {AgentReply} from '../lib/platform.js'
import {ARCHIVED_TYPES} from './archive.js'

export default class Restore extends AgentCommand<typeof Restore> {
  static summary = 'Bring back something that was archived.'

  static description = `${agentKeyNeeded('Live')}

A restored partner's flows are off until you turn them on (\`flow on\`).`

  static examples = ['<%= config.bin %> restore mapping "Acme 856 old"', '<%= config.bin %> restore envelope Acme --name "Acme 2025"']

  static args = {
    type: Args.string({description: 'What it is.', options: [...ARCHIVED_TYPES], required: true}),
    id: Args.string({description: "Its name or id, or a partner's key.", required: true}),
  }

  static flags = {
    name: Flags.string({description: 'A new name, when another item has taken the old one.'}),
  }

  async run(): Promise<AgentReply> {
    const client = await this.getAuthedClient()
    const reply = await client.agentTool('archive', given({type: this.args.type, id: this.requireId(this.args.id, 'name or id'), action: 'restore', newName: this.flags.name}))
    this.log(reply.message)
    return reply
  }
}
