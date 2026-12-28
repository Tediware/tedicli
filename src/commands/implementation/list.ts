import {Flags} from '@oclif/core'

import {PlatformCommand, SERVER_DATA} from '../../platform-base-command.js'
import {ImplementationPage} from '../../lib/platform.js'
import {cell, renderTable} from '../../lib/table.js'

export default class ImplementationList extends PlatformCommand<typeof ImplementationList> {
  static summary = 'List your own implementations: transaction set, release, version, and where each was copied from.'

  static description = `${SERVER_DATA}

--public lists Tediware's public library instead, for the transaction set in --set. It is read by name only: \`implementation copy\` puts one in your account first.`

  static examples = [
    '<%= config.bin %> implementation list',
    '<%= config.bin %> implementation list --set 850',
    '<%= config.bin %> implementation list --public --set 850',
    '<%= config.bin %> implementation list --json',
  ]

  static flags = {
    set: Flags.string({description: 'Only implementations of this transaction set code, for example 850.'}),
    public: Flags.boolean({description: "Tediware's public library in place of your own.", dependsOn: ['set']}),
    ...PlatformCommand.paginationFlags,
  }

  async run(): Promise<ImplementationPage> {
    const client = await this.getAuthedClient()
    const page = await client.implementationList({
      transactionSetIdentifier: this.flags.set,
      library: this.flags.public ? 'public' : undefined,
      limit: this.flags.limit,
      cursor: this.flags.cursor,
    })

    if (this.flags.public && page.implementations.length > 0) {
      this.log(
        renderTable([
          ['ID', 'NAME', 'SET', 'RELEASE', 'VERSION'],
          ...page.implementations.map((i) => [i.id, i.name, i.transactionSet.identifier, i.transactionSet.release, cell(i.version)]),
        ]),
      )
      this.logPageHint(page.pagination)
      return page
    }

    if (page.implementations.length === 0) {
      this.log('No implementations match.')
      return page
    }

    this.log(
      renderTable([
        ['ID', 'NAME', 'SET', 'RELEASE', 'VERSION', 'SEGMENTS', 'LOOPS', 'COPIED FROM'],
        ...page.implementations.map((i) => [
          i.id,
          i.name,
          i.transactionSet.identifier,
          i.transactionSet.release,
          cell(i.version),
          String(i.segmentUseCount),
          String(i.loopUseCount),
          i.sourceImplementation?.name ?? '-',
        ]),
      ]),
    )
    this.logPageHint(page.pagination)
    return page
  }
}
