import {Args} from '@oclif/core'

import {AgentCommand} from '../../agent-base-command.js'
import {TediError} from '../../lib/errors.js'
import {AgentReply} from '../../lib/platform.js'

const METHODS = ['GET', 'POST', 'PATCH', 'DELETE']

export default class ImplementationEdit extends AgentCommand<typeof ImplementationEdit> {
  static summary = 'Read or change one part of an implementation: a segment, loop, element or condition.'

  static description = `Asks the Tediware server; any key reads, and an agent API key at level Test or Live changes. Nothing live changes until \`publish --implementation <name> --implementation-edits\`. Until then, \`implementation schema\`, \`guide\` and \`export\` show the edits only with \`--version saved\`.

It takes the calls of the server's implementation_edit tool: a method, a path under /implementations/<id>, and a JSON body for POST and PATCH. Start with parts, then open the loop or segment you need by its id.

  GET    parts                 what it has at the top
  GET    parts/<id>            one loop, segment or element (or heading, detail, summary)
  PATCH  segments/<id>         requirement, minRepeats, maxRepeats, name, description, notes
  PATCH  loops/<id>            the same
  PATCH  elements/<id>         requirement, minLength, maxLength, codes, addCodes, removeCodes, notes...
  PATCH  components/<id>       the same, for one component of a composite element
  POST   segments              in, segment, requirement
  POST   loops                 in, loop, requirement
  POST   elements              segmentId, position, requirement
  POST   conditions            segmentId, type, positions
  PATCH  conditions/<id>       type, positions, description
  DELETE segments|loops|elements|conditions/<id>`

  static examples = [
    '<%= config.bin %> implementation edit 9c1b2a3d-... GET parts',
    '<%= config.bin %> implementation edit 9c1b2a3d-... GET parts/heading',
    'echo \'{"requirement": "required", "maxLength": 20}\' | <%= config.bin %> implementation edit 9c1b2a3d-... PATCH elements/51aa...',
  ]

  static args = {
    id: Args.string({description: 'Implementation id.', required: true}),
    method: Args.string({description: 'GET, POST, PATCH or DELETE.', required: true, parse: async (value) => value.toUpperCase()}),
    path: Args.string({description: 'What follows /implementations/<id>/, for example parts/heading.', required: true}),
    file: Args.string({description: "For POST and PATCH: JSON file with the fields, or '-' for stdin. Stdin is read when omitted on a pipe.", ignoreStdin: true}),
  }

  async run(): Promise<AgentReply> {
    const {method} = this.args
    if (!METHODS.includes(method)) throw new TediError(`The method must be one of: ${METHODS.join(', ')}.`)
    const takesBody = method === 'POST' || method === 'PATCH'
    if (!takesBody && this.args.file !== undefined) throw new TediError(`${method} takes no body.`)

    const id = encodeURIComponent(this.requireId(this.args.id, 'implementation id'))
    const part = this.requireId(this.args.path, 'path')
      .split('/')
      .filter((segment) => segment !== '')
      .map((segment) => encodeURIComponent(segment))
      .join('/')
    const body = takesBody ? await this.readArguments(this.args.file) : undefined

    const client = await this.getAuthedClient()
    const reply = await client.implementationEdit(method, `/implementations/${id}/${part}`, body)
    const {message, ...facts} = reply
    this.log(message)
    this.log(JSON.stringify(facts, null, 2))
    return reply
  }
}
