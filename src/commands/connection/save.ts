import {Args} from '@oclif/core'

import {AgentCommand, agentKeyNeeded} from '../../agent-base-command.js'
import {AgentReply} from '../../lib/platform.js'

export default class ConnectionSave extends AgentCommand<typeof ConnectionSave> {
  static summary = 'Create an SFTP, hosted SFTP, AS2 or sandbox connection, or change one, from a JSON file.'

  static description = `${agentKeyNeeded('Test')}

A new connection is used by nobody until \`partner save\` gives it to a partner. A change to one that is in use takes effect at once for every partner on it, needs a Live key, and is not covered by \`undo\`.

Never put a password or a private key in the file: it is refused. A person enters those on the connection's page, and the reply has the address.

The file holds the arguments of the server's connection_save tool. Name an existing connection in "connection" to change it; "kind" is sftp, hosted_sftp, as2 or sandbox:

  {
    "kind": "sftp",
    "name": "Acme SFTP",
    "host": "sftp.acme.example",
    "username": "tediware",
    "inboundDirectory": "/out",
    "outboundDirectory": "/in",
    "newSshKey": "ed25519"
  }`

  static examples = ['<%= config.bin %> connection save acme-sftp.json', 'echo \'{"kind": "sandbox", "name": "Acme tests"}\' | <%= config.bin %> connection save']

  static args = {
    file: Args.string({description: "JSON file of settings, or '-' for stdin. Stdin is read when omitted on a pipe.", ignoreStdin: true}),
  }

  async run(): Promise<AgentReply> {
    const settings = await this.readArguments(this.args.file)
    const client = await this.getAuthedClient()
    const reply = await client.agentTool('connection_save', settings)
    this.log(reply.message)
    return reply
  }
}
