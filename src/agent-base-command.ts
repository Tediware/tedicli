/**
 * Base class for the commands that change an account: `partner save`,
 * `mapping save`, `publish`, `undo` and the rest. Each hands its arguments to
 * the server's tool of the same name and prints the message that comes back.
 * The rules, and the words, are the server's.
 */

import {Command, Flags} from '@oclif/core'

import {PlatformCommand} from './platform-base-command.js'
import {readDocumentBytes, readJsonInput} from './lib/edi-input.js'
import {TediError} from './lib/errors.js'

/** The line every one of them opens its description with. */
export const agentKeyNeeded = (level: 'Live' | 'Test'): string =>
  `Changes your account on the Tediware server; an agent API key is required, at level ${level}${level === 'Test' ? ' or Live' : ''}.`

export abstract class AgentCommand<T extends typeof Command> extends PlatformCommand<T> {
  /** What `publish` and `replay` take: changes that wait for a partner, or versions given to several. */
  static versionFlags = {
    partner: Flags.string({char: 'p', description: 'Partner key. Repeat it to give a mapping or an implementation to several.', multiple: true}),
    change: Flags.integer({description: "The number of a waiting change, from `partner get`. Repeatable. This key's own changes when left out.", min: 1, multiple: true}),
    mapping: Flags.string({description: 'A mapping, by name or id. Goes with --mapping-version.'}),
    'mapping-version': Flags.integer({description: 'The version of the mapping.', min: 1}),
    implementation: Flags.string({description: 'An implementation, by name or id. It can go with a mapping.'}),
    'implementation-version': Flags.integer({description: 'The version of the implementation.', min: 1}),
    'implementation-edits': Flags.boolean({description: "The implementation as it is saved now, other people's edits included."}),
  }

  /** The arguments those flags stand for, without the ones that were left out. */
  protected versionArguments(flags: {
    partner?: string[]
    change?: number[]
    mapping?: string
    'mapping-version'?: number
    implementation?: string
    'implementation-version'?: number
    'implementation-edits'?: boolean
  }): Record<string, unknown> {
    return given({
      partnerKeys: flags.partner,
      changes: flags.change,
      mapping: flags.mapping,
      mappingVersion: flags['mapping-version'],
      implementation: flags.implementation,
      implementationVersion: flags['implementation-version'],
      implementationEdits: flags['implementation-edits'],
    })
  }

  /** A tool's arguments from a JSON file or stdin. */
  protected async readArguments(file: string | undefined): Promise<Record<string, unknown>> {
    const parsed = parseJson(await readJsonInput(file, this.notify), 'The settings')
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TediError('The settings must be a JSON object.', {suggestions: ['See `--help` for an example.']})
    }
    return parsed as Record<string, unknown>
  }

  protected async readText(file: string | undefined, noun: string): Promise<string> {
    return (await readDocumentBytes(file, {noun, notify: this.notify})).toString('utf8')
  }

  // Straight to stderr: oclif silences logToStderr under --json, and a run that
  // waits on stdin would look hung.
  protected notify = (message: string): void => {
    process.stderr.write(`${message}\n`)
  }
}

/** The entries that have a value. */
export function given(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
}

export function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new TediError(`${what} did not parse as JSON.`)
  }
}
