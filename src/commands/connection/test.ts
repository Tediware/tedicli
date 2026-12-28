import {Args, Flags} from '@oclif/core'

import {AgentCommand} from '../../agent-base-command.js'
import {EXIT_DEFECT, EXIT_UNUSABLE} from '../../lib/errors.js'
import {ConnectionTestReply} from '../../lib/platform.js'

export default class ConnectionTest extends AgentCommand<typeof ConnectionTest> {
  static summary = 'Check that a connection works, before a partner is moved onto it.'

  static description = `Asks the Tediware server to test the connection; an agent API key is required, at level Test or Live.

For SFTP it logs in to the partner's server and reads both folders. It takes no files and sends none. For AS2 and hosted SFTP it checks Tediware's own side. Exit 0 when it works, 1 when it does not, 2 when the test had not finished.

After a refused login, the next test has to wait 10 minutes or until a person has changed the login, because partners' servers lock an account after a few refusals.

--upload also puts a small test file in the partner's folder and removes it. A VAN takes it the moment it arrives and may pass it on. It needs a Live key.`

  static examples = ['<%= config.bin %> connection test "Acme SFTP"']

  static args = {
    connection: Args.string({description: 'The connection, by name or id.', required: true}),
  }

  static flags = {
    upload: Flags.boolean({description: 'SFTP: send a test file to the partner as well.'}),
  }

  async run(): Promise<ConnectionTestReply> {
    const client = await this.getAuthedClient()
    const reply = await client.agentTool<ConnectionTestReply>('connection_test', {
      connection: this.requireId(this.args.connection, 'connection'),
      ...(this.flags.upload ? {upload: true} : {}),
    })
    this.log(reply.message)
    if (reply.outcome === 'failed') process.exitCode = EXIT_DEFECT
    if (reply.outcome === 'running') {
      process.exitCode = EXIT_UNUSABLE
      this.log(`Follow it with: tedi trace ${reply.trace}`)
    }
    return reply
  }
}
