import {Args, Flags} from '@oclif/core'

import {AgentCommand, agentKeyNeeded, given} from '../../agent-base-command.js'
import {stdinHasContent} from '../../lib/edi-input.js'
import {AgentReply} from '../../lib/platform.js'

export default class PartnerSave extends AgentCommand<typeof PartnerSave> {
  static summary = 'Create a trading partner or change one, from a JSON file of its settings.'

  static description = `${agentKeyNeeded('Test')}

What you leave out stays as it is, so the same file can be sent again. On a partner that is live, its connection, envelopes, webhooks and transaction sets wait until \`publish\`. A name, control numbers, and new values inside an envelope or a webhook take effect at once and need a Live key.

The file holds the arguments of the server's partner_save tool, without partnerKey:

  {
    "name": "Acme",
    "connection": "Acme SFTP",
    "internalEnvelope": "Our IDs",
    "externalEnvelope": {"name": "Acme", "interchangeExtidQualifier": "ZZ", "interchangeExtid": "ACME"},
    "outboundWebhook": {"name": "Sent", "url": "https://example.com/hooks/sent"},
    "transactionSets": [{"transactionSet": "856", "direction": "outbound", "mapping": "Acme 856"}]
  }

--copy-of makes a new partner to test on, from what another one runs live. It has its own sandbox connection and webhook, so nothing it sends reaches the real partner.`

  static examples = [
    '<%= config.bin %> partner save ACME acme.json',
    '<%= config.bin %> partner save ACME_TEST --copy-of ACME --name "Acme test copy"',
  ]

  static args = {
    key: Args.string({description: 'Partner key: capital letters, numbers and underscores.', required: true}),
    file: Args.string({description: "JSON file of settings, or '-' for stdin. With --name or --copy-of it can be left out, and then stdin is not read.", ignoreStdin: true}),
  }

  static flags = {
    name: Flags.string({description: "The partner's name. Required for a new one."}),
    'copy-of': Flags.string({description: 'For a new partner: the key of the one to copy.'}),
  }

  async run(): Promise<AgentReply> {
    const partnerKey = this.requireId(this.args.key, 'partner key')
    const flags = given({name: this.flags.name, copyOf: this.flags['copy-of']})
    // With flags alone there is nothing to read, and an agent's stdin may never end.
    const flagsOnly = this.args.file === undefined && Object.keys(flags).length > 0
    if (flagsOnly && stdinHasContent()) this.notify('Not reading stdin. To read the settings from it, give - as the file.')
    const settings = flagsOnly ? {} : await this.readArguments(this.args.file)

    const client = await this.getAuthedClient()
    const reply = await client.agentTool('partner_save', {...settings, ...flags, partnerKey})
    this.log(reply.message)
    return reply
  }
}
