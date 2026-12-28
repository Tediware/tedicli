import {Args} from '@oclif/core'

import {AgentCommand, agentKeyNeeded} from '../agent-base-command.js'
import {AgentReply} from '../lib/platform.js'

export const ARCHIVED_TYPES = ['partner', 'connection', 'envelope', 'webhook', 'mapping', 'implementation', 'source'] as const

export default class Archive extends AgentCommand<typeof Archive> {
  static summary = 'Put away something that is no longer used.'

  static description = `${agentKeyNeeded('Live')}

An item in use is refused, and the reply says what uses it. To archive a partner, turn its flows off first (\`flow off\`). Nothing is deleted: \`restore\` brings it back, and only a person can delete something permanently, in the Tediware app.`

  static examples = ['<%= config.bin %> archive mapping "Acme 856 old"', '<%= config.bin %> archive partner ACME_TEST']

  static args = {
    type: Args.string({description: 'What it is.', options: [...ARCHIVED_TYPES], required: true}),
    id: Args.string({description: "Its name or id, or a partner's key.", required: true}),
  }

  async run(): Promise<AgentReply> {
    const client = await this.getAuthedClient()
    const reply = await client.agentTool('archive', {type: this.args.type, id: this.requireId(this.args.id, 'name or id'), action: 'archive'})
    this.log(reply.message)
    return reply
  }
}
