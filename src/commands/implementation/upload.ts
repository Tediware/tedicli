import {readFile} from 'node:fs/promises'
import {basename} from 'node:path'

import {Args, Flags} from '@oclif/core'

import {AgentCommand} from '../../agent-base-command.js'
import {FileAccessError, TediError} from '../../lib/errors.js'
import {GuideFile, GuideUploadReceipt} from '../../lib/platform.js'

export default class ImplementationUpload extends AgentCommand<typeof ImplementationUpload> {
  static summary = "Send a partner's EDI guide to Tediware, to have an implementation built from it."

  static description = `Uploads the files to the Tediware server; an agent API key is required, at level Test or Live.

It takes PDF, Word, Excel, CSV and text files. Each is sent by itself. Look for an implementation that exists first, with \`implementation list\` and \`implementation list --public --set 850\`.

Follow it with \`upload list\` and \`upload get\`. When it is ready, \`implementation copy\` puts it in your account.`

  static examples = [
    '<%= config.bin %> implementation upload acme-850.pdf --partner "Acme Retail" --set 850 --release 004010',
    '<%= config.bin %> implementation upload acme-850.pdf acme-856.pdf --partner "Acme Retail"',
  ]

  static strict = false

  static args = {
    file: Args.string({description: 'The guide. Give several to send each of them.', required: true, ignoreStdin: true}),
  }

  static flags = {
    partner: Flags.string({description: "The partner's name, as in the guide."}),
    set: Flags.string({description: 'The transaction set the guide is for, for example 850. Leave it out when it covers several.'}),
    release: Flags.string({description: 'The X12 release the guide names, for example 004010.'}),
    note: Flags.string({description: 'What Tediware should know, such as which part of the guide applies.'}),
  }

  async run(): Promise<GuideUploadReceipt> {
    const {argv} = await this.parse(ImplementationUpload)
    // All of them before the first is sent, so that a mistyped path sends none.
    const files = await Promise.all((argv as string[]).map((path) => readGuide(path)))
    const fields = {partnerName: this.flags.partner, transactionSet: this.flags.set, release: this.flags.release, note: this.flags.note}

    const client = await this.getAuthedClient()
    const receipt: GuideUploadReceipt = {message: '', uploads: []}
    for (const [index, file] of files.entries()) {
      try {
        const {message, uploads} = await client.guideUpload(file, fields)
        receipt.message = message
        receipt.uploads.push(...uploads)
      } catch (err) {
        if (index === 0 || !(err instanceof TediError)) throw err
        throw new TediError(`${file.name}: ${err.message}`, {
          exitCode: err.exitCode,
          code: err.code,
          reason: err.reason,
          details: err.details,
          suggestions: [
            `Sent already: ${names(files.slice(0, index))}. Do not send ${index === 1 ? 'it' : 'them'} again.`,
            `Not sent, or not known: ${file.name}. See \`tedi upload list\`.`,
            ...(index + 1 < files.length ? [`Not sent: ${names(files.slice(index + 1))}.`] : []),
            ...err.suggestions,
          ],
        })
      }
    }

    this.log(receipt.message)
    for (const upload of receipt.uploads) this.log(`  ${upload.id}  ${upload.filename ?? '-'}`)
    this.log('Follow it with: tedi upload list')
    return receipt
  }
}

async function readGuide(path: string): Promise<GuideFile> {
  try {
    return {name: basename(path), bytes: await readFile(path)}
  } catch (err) {
    throw new FileAccessError('read', path, err)
  }
}

function names(files: GuideFile[]): string {
  return files.map((file) => file.name).join(', ')
}
