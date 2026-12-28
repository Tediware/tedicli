import {AgentCommand, agentKeyNeeded} from '../agent-base-command.js'
import {EXIT_DEFECT} from '../lib/errors.js'
import {PublishReply} from '../lib/platform.js'

export default class Publish extends AgentCommand<typeof Publish> {
  static summary = "Make saved changes live: a partner's, or a version of a mapping or implementation."

  static description = `${agentKeyNeeded('Test')}

With --partner alone it publishes the changes this key made. Changes by other people stay behind, and the reply names them. With --mapping or --implementation it gives that version to the partners you name, and the others keep theirs. Documents from then on run on it; ones in progress finish as they started.

With a Test key nothing goes live: with --partner the changes wait on the partner's page for a person, and the command exits 1. A Test key cannot leave a version that way: name it in \`partner save\`, as mappingVersion or implementationVersion of the transaction set.

--implementation-edits publishes everything that is saved on the implementation, other people's edits included. Run \`replay\` first to see what a change does to past transactions.`

  static examples = [
    '<%= config.bin %> publish --partner ACME',
    '<%= config.bin %> publish --partner ACME --change 3 --change 5',
    '<%= config.bin %> publish --mapping "Acme 856" --mapping-version 5 --partner ACME --partner GLOBEX',
    '<%= config.bin %> publish --implementation "Acme 856" --implementation-edits --partner ACME',
  ]

  static flags = {...AgentCommand.versionFlags}

  async run(): Promise<PublishReply> {
    const client = await this.getAuthedClient()
    const reply = await client.agentTool<PublishReply>('publish', this.versionArguments(this.flags))
    this.log(reply.message)
    if (reply.published) this.log(`Take it back with: tedi undo ${reply.publishId}`)
    else process.exitCode = EXIT_DEFECT
    return reply
  }
}
