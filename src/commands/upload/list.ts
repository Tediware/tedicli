import {PlatformCommand, SERVER_DATA} from '../../platform-base-command.js'
import {GuideUploadPage} from '../../lib/platform.js'
import {cell, formatTime, renderTable} from '../../lib/table.js'

export default class UploadList extends PlatformCommand<typeof UploadList> {
  static summary = "List the partner guides your organization sent to Tediware, and how far each is."

  static description = `${SERVER_DATA}

STATUS is pending, processing, completed or cancelled. Send one with \`implementation upload\`.`

  static examples = ['<%= config.bin %> upload list', '<%= config.bin %> upload list --json']

  static flags = {...PlatformCommand.paginationFlags}

  async run(): Promise<GuideUploadPage> {
    const client = await this.getAuthedClient()
    const page = await client.uploadList({limit: this.flags.limit, cursor: this.flags.cursor})
    if (page.uploads.length === 0) {
      this.log('No guides uploaded.')
      return page
    }

    this.log(
      renderTable([
        ['ID', 'FILE', 'PARTNER', 'SET', 'STATUS', 'SENT', 'IMPLEMENTATION'],
        ...page.uploads.map((u) => [u.id, cell(u.filename), cell(u.partnerName), cell(u.transactionSet), u.status, formatTime(u.createdAt), u.implementation?.name ?? '-']),
      ]),
    )
    this.logPageHint(page.pagination)
    return page
  }
}
