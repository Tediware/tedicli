import {Args} from '@oclif/core'

import {PlatformCommand, SERVER_DATA} from '../../platform-base-command.js'
import {GuideUpload} from '../../lib/platform.js'
import {cell, formatTime} from '../../lib/table.js'

export default class UploadGet extends PlatformCommand<typeof UploadGet> {
  static summary = "Show one uploaded guide: its status, Tediware's note, and the implementation when it is ready."

  static description = SERVER_DATA

  static examples = ['<%= config.bin %> upload get 9c1b2a3d-...']

  static args = {
    id: Args.string({description: 'Upload id (from `upload list`).', required: true}),
  }

  async run(): Promise<GuideUpload> {
    const client = await this.getAuthedClient()
    const u = await client.uploadGet(this.requireId(this.args.id, 'upload id'))

    this.log(`${cell(u.filename)}  (${u.status})`)
    this.log(`Id             ${u.id}`)
    this.log(`Partner        ${cell(u.partnerName)}`)
    this.log(`Set            ${cell(u.transactionSet)}${u.release ? ` in ${u.release}` : ''}`)
    this.log(`Sent           ${formatTime(u.createdAt)}${u.sentBy ? ` by ${u.sentBy.name}` : ''}`)
    if (u.note) this.log(`Your note      ${u.note}`)
    if (u.statusNote) this.log(`Tediware note  ${u.statusNote}`)
    if (u.implementation) {
      this.log(`Implementation ${u.implementation.name} (${u.implementation.id})`)
      this.log(`Copy it into your account with: tedi implementation copy ${u.implementation.id}`)
    }
    return u
  }
}
