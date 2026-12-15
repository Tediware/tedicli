import {Args} from '@oclif/core'

import {PlatformCommand, SERVER_DATA} from '../../platform-base-command.js'
import {ConnectionDetail} from '../../lib/platform.js'
import {as2ServerRows, hostedSftpRows} from '../../lib/render.js'
import {cell} from '../../lib/table.js'

export default class ConnectionGet extends PlatformCommand<typeof ConnectionGet> {
  static summary = 'Show one connection: transport settings, AS2 identifiers and URL, a hosted SFTP login, and the partners on it.'

  static description = `${SERVER_DATA}

For an AS2 connection it shows both identifiers, the partner's URL (where Tediware sends), and "Your AS2 URL": the address to give the partner, where they send to you.

For a hosted SFTP connection, a login on Tediware's own server, it shows what to give the partner: the host and port, the username, the server's addresses and host key fingerprints, the addresses logins are allowed from, and the login's setup status. Credentials are never returned; the server leaves them out rather than masking them, so the password is not shown.`

  static examples = ['<%= config.bin %> connection get 9c1b2a3d-...', '<%= config.bin %> connection get 9c1b2a3d-... --json']

  static args = {
    id: Args.string({description: 'Connection id (from `connection list` or `partner get`).', required: true}),
  }

  async run(): Promise<ConnectionDetail> {
    const client = await this.getAuthedClient()
    const c = await client.connectionGet(this.requireId(this.args.id, 'connection id'))

    this.log(`${c.name}  (${c.kind})`)
    this.log(`Id             ${c.id}`)
    if (c.host) this.log(`Host           ${c.host}${c.port ? `:${c.port}` : ''}${c.username ? ` as ${c.username}` : ''}`)
    if (c.kind === 'hosted_sftp') {
      for (const [label, value] of hostedSftpRows(c)) this.log(`${label.padEnd(15)}${value}`)
    }
    if (c.inboundDirectory || c.outboundDirectory) {
      this.log(`Directories    in ${cell(c.inboundDirectory)}, out ${cell(c.outboundDirectory)}`)
    }
    const as2Ids = Boolean(c.as2Identifier || c.partnerAs2Identifier)
    if (as2Ids) {
      this.log(`AS2            us ${cell(c.as2Identifier)}, partner ${cell(c.partnerAs2Identifier)}${c.partnerUrl ? ` at ${c.partnerUrl}` : ''}`)
    }
    // Not gated on the identifiers: the server sends as2Server at every setup status.
    for (const [label, value] of as2ServerRows(c)) this.log(`${label.padEnd(15)}${value}`)
    if (as2Ids && c.as2SetupStatus) {
      this.log(`AS2 setup      ${String(c.as2SetupStatus)}${c.as2SetupError ? ` (${String(c.as2SetupError)})` : ''}`)
    }
    this.log(`Provisioned    ${c.provisioned ? 'yes' : 'no'}${c.as2Ready !== undefined ? `, AS2 ready ${c.as2Ready ? 'yes' : 'no'}` : ''}`)

    this.log('')
    this.log('Partners:')
    if (c.partners.length === 0) this.log('  -')
    for (const p of c.partners) this.log(`  ${p.key.padEnd(12)} ${p.name}`)

    return c
  }
}
