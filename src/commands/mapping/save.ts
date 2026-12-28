import {existsSync} from 'node:fs'
import {basename, extname} from 'node:path'

import {Args, Flags} from '@oclif/core'

import {AgentCommand, agentKeyNeeded, given, parseJson} from '../../agent-base-command.js'
import {TediError} from '../../lib/errors.js'
import {AgentReply} from '../../lib/platform.js'

export default class MappingSave extends AgentCommand<typeof MappingSave> {
  static summary = 'Save a .jsonata file as a new version of a mapping, or create a mapping from it.'

  static description = `${agentKeyNeeded('Test')}

Nothing live changes: every partner keeps the version it runs until \`publish\` gives it this one. The reply names the partners and what each runs.

--from-version is the version your file started from (\`mapping get\` shows it), and the save is refused when there is a newer one. --direction creates a mapping, and an inbound one needs --implementation too.

--sample adds an example to the mapping's source, and --new-source makes a source from them. Each save is checked against every sample; read the outcome with \`mapping get <id> --json\`, in current.sampleCheck. A sample stays until a person deletes it, so take personal data out first. --samples takes a file with the samples as the server's mapping_save tool has them, with notes, or a past result to copy.`

  static examples = [
    '<%= config.bin %> mapping get 9c1b2a3d-... -o acme-856.jsonata',
    '<%= config.bin %> mapping save 9c1b2a3d-... acme-856.jsonata --from-version 4 --note "Weight in pounds"',
    '<%= config.bin %> mapping save "Acme 856" acme-856.jsonata --direction outbound --implementation "Acme 856" --new-source Shipments --sample one-pallet.json',
    '<%= config.bin %> mapping save "Acme 856" --sample "Two pallets, no PO line=two-pallets.json"',
  ]

  static args = {
    mapping: Args.string({description: 'The mapping, by name or id, or a new name with --direction.', required: true}),
    file: Args.string({description: "File with all of the JSONata, or '-' for stdin. Leave it out to change something else.", ignoreStdin: true}),
  }

  static flags = {
    'from-version': Flags.integer({description: 'The version the file started from.', min: 1}),
    direction: Flags.option({
      options: ['inbound', 'outbound'] as const,
      description: "For a new mapping: outbound turns your JSON into the partner's document, inbound the partner's document into your JSON.",
    })(),
    note: Flags.string({description: 'What changed and why, for the version history.'}),
    implementation: Flags.string({description: 'The implementation the output has to fit, by name or id.'}),
    source: Flags.string({description: 'The source it reads, by name or id.', exclusive: ['new-source']}),
    'new-source': Flags.string({description: 'Make a source with this name from the samples.'}),
    sample: Flags.string({description: 'A JSON file to add as a sample, named after the file or as NAME=FILE. Repeatable.', multiple: true}),
    samples: Flags.string({description: 'A JSON file with a list of samples, each with name and json, and optionally notes.'}),
  }

  async run(): Promise<AgentReply> {
    const {flags} = this
    const args = given({
      mapping: this.requireId(this.args.mapping, 'mapping'),
      direction: flags.direction,
      fromVersion: flags['from-version'],
      note: flags.note,
      implementation: flags.implementation,
      source: flags.source,
      newSource: flags['new-source'] === undefined ? undefined : {name: flags['new-source']},
    })
    if (this.args.file !== undefined) args.code = await this.readText(this.args.file, 'mapping')
    const samples = [...(await this.samplesFrom(flags.samples)), ...(await Promise.all((flags.sample ?? []).map((one) => this.sample(one))))]
    if (samples.length > 0) args.samples = samples

    if (Object.keys(args).length === 1) {
      throw new TediError('Nothing to save.', {suggestions: ['Give the .jsonata file, or a flag that says what to change.']})
    }

    const client = await this.getAuthedClient()
    const reply = await client.agentTool('mapping_save', args)
    this.log(reply.message)
    return reply
  }

  /** NAME=FILE, or a file whose own name is the sample's. */
  private async sample(value: string): Promise<{name: string; json: string}> {
    const at = existsSync(value) ? -1 : value.indexOf('=')
    const file = at === -1 ? value : value.slice(at + 1)
    const name = at === -1 ? basename(file, extname(file)) : value.slice(0, at)
    const json = await this.readText(file, 'sample')
    parseJson(json, `The sample ${file}`)
    // As text, so that a number keeps the digits it was written with.
    return {name, json}
  }

  private async samplesFrom(file: string | undefined): Promise<unknown[]> {
    if (file === undefined) return []
    const samples = parseJson(await this.readText(file, 'samples'), `The samples in ${file}`)
    if (!Array.isArray(samples)) throw new TediError(`${file} must hold a list of samples.`)
    return samples
  }
}
