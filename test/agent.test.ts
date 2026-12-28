import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {afterEach, beforeEach, describe, it} from 'node:test'

import {run as runCli} from '@oclif/core'
import {captureOutput} from '@oclif/test'

process.env.TEDI_SKIP_NEW_VERSION_CHECK = '1'
delete process.env.TEDI_API_KEY

const root = process.cwd()
const realFetch = globalThis.fetch

const run = async (args: string[]) => {
  process.exitCode = 0
  // runCommand would join the arguments and split them again at every space.
  const result = await captureOutput(() => runCli(args, {root}), {stripAnsi: true})
  const thrown = (result.error as {oclif?: {exit?: number}} | undefined)?.oclif?.exit
  const exit = thrown ?? Number(process.exitCode ?? 0)
  process.exitCode = 0
  return {...result, exit}
}

async function withStdin<T>(content: string, fn: () => Promise<T>): Promise<T> {
  const realStdin = process.stdin
  Object.defineProperty(process, 'stdin', {value: Readable.from([content]), configurable: true})
  try {
    return await fn()
  } finally {
    Object.defineProperty(process, 'stdin', {value: realStdin, configurable: true})
  }
}

interface Call {
  method: string
  path: string
  body: unknown
  form?: FormData
}

// The commands that change an account, against a scripted server: what each
// sends, and what its exit code says about the answer.
describe('agent key commands', () => {
  let dir: string
  let calls: Call[]

  /** Answers the calls in order; the last answer repeats. */
  const serve = (...answers: {status?: number; body: unknown}[]) => {
    calls = []
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      const form = init?.body instanceof FormData ? init.body : undefined
      calls.push({method: init?.method ?? 'GET', path: url.pathname + url.search, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, form})
      const {status, body} = answers[Math.min(calls.length, answers.length) - 1]
      return new Response(JSON.stringify(body), {status: status ?? 200, headers: {'content-type': 'application/json'}})
    }) as typeof fetch
  }

  const file = async (name: string, content: string) => {
    const path = join(dir, name)
    await writeFile(path, content, 'utf8')
    return path
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tedi-agent-'))
    await writeFile(join(dir, 'credentials.json'), JSON.stringify({token: 'sk-test-1234'}), 'utf8')
    process.env.TEDI_CONFIG_DIR = dir
    process.env.TEDI_API_BASE_URL = 'http://localhost:5004'
    process.env.TEDI_WAIT_INTERVAL_MS = '5'
    process.env.TEDI_WAIT_TIMEOUT_MS = '40'
  })

  afterEach(async () => {
    globalThis.fetch = realFetch
    for (const name of ['TEDI_CONFIG_DIR', 'TEDI_API_BASE_URL', 'TEDI_WAIT_INTERVAL_MS', 'TEDI_WAIT_TIMEOUT_MS']) delete process.env[name]
    await rm(dir, {recursive: true, force: true})
  })

  it('partner save sends the file with the key and the flags, and prints the message', async () => {
    serve({body: {message: 'Created Acme.'}})
    const settings = await file('acme.json', JSON.stringify({connection: 'Acme SFTP', name: 'old'}))
    const {stdout, exit} = await run(['partner', 'save', 'ACME', settings, '--name', 'Acme'])
    assert.equal(exit, 0)
    assert.match(stdout, /Created Acme\./)
    assert.deepEqual(calls, [{method: 'POST', path: '/platform/agent/partner_save', body: {connection: 'Acme SFTP', name: 'Acme', partnerKey: 'ACME'}, form: undefined}])
  })

  it('partner save --copy-of reads no file', async () => {
    serve({body: {message: 'Copied.'}})
    const {exit} = await run(['partner', 'save', 'ACME_TEST', '--copy-of', 'ACME', '--name', 'Test'])
    assert.equal(exit, 0)
    assert.deepEqual(calls[0].body, {name: 'Test', copyOf: 'ACME', partnerKey: 'ACME_TEST'})
  })

  it('mapping save sends the whole file, and samples as text under their names', async () => {
    serve({body: {message: 'Saved version 5.'}})
    const code = await file('acme.jsonata', '{"a": b}\n')
    const sample = await file('one-pallet.json', '{"weight": 1.10}')
    const {exit} = await run(['mapping', 'save', 'Acme 856', code, '--from-version', '4', '--sample', sample, '--sample', `Two, no PO=${sample}`])
    assert.equal(exit, 0)
    assert.deepEqual(calls[0].body, {
      mapping: 'Acme 856',
      fromVersion: 4,
      code: '{"a": b}\n',
      samples: [
        {name: 'one-pallet', json: '{"weight": 1.10}'},
        {name: 'Two, no PO', json: '{"weight": 1.10}'},
      ],
    })
  })

  it('mapping save with nothing to save, or a sample that is not JSON, sends nothing', async () => {
    serve({body: {message: ''}})
    assert.equal((await run(['mapping', 'save', 'Acme 856'])).exit, 2)
    const sample = await file('bad.json', '{')
    const {error, exit} = await run(['mapping', 'save', 'Acme 856', '--sample', sample])
    assert.equal(exit, 2)
    assert.match(error?.message ?? '', /did not parse as JSON/)
    assert.equal(calls.length, 0)
  })

  it('publish names the undo, and exits 1 when a Test key leaves the changes for a person', async () => {
    serve({body: {message: 'Published: mapping.', published: true, publishId: 'pub-1'}})
    const live = await run(['publish', '--partner', 'ACME', '--change', '3', '--change', '5'])
    assert.equal(live.exit, 0)
    assert.match(live.stdout, /tedi undo pub-1/)
    assert.deepEqual(calls[0].body, {partnerKeys: ['ACME'], changes: [3, 5]})

    serve({body: {message: 'Nothing was published: this is a Test key.', published: false}})
    const test = await run(['publish', '--partner', 'ACME'])
    assert.equal(test.exit, 1)
    assert.doesNotMatch(test.stdout, /tedi undo/)
  })

  it('publish gives a version to several partners', async () => {
    serve({body: {message: 'Published.', published: true, publishId: 'pub-1'}})
    await run(['publish', '--mapping', 'Acme 856', '--mapping-version', '5', '-p', 'ACME', '-p', 'GLOBEX'])
    assert.deepEqual(calls[0].body, {partnerKeys: ['ACME', 'GLOBEX'], mapping: 'Acme 856', mappingVersion: 5})
  })

  it('undo takes an id or one partner, and never reads an empty id as the latest publish', async () => {
    serve({body: {message: 'Undone.'}})
    await run(['undo', 'pub-1', '--partner', 'ACME'])
    assert.deepEqual(calls[0].body, {publishId: 'pub-1', partnerKeys: ['ACME']})
    await run(['undo', '--partner', 'ACME'])
    assert.deepEqual(calls[1].body, {partnerKey: 'ACME'})
    assert.equal((await run(['undo', '', '--partner', 'ACME'])).exit, 2)
    assert.equal((await run(['undo'])).exit, 2)
    assert.equal(calls.length, 2)
  })

  it('a refusal prints the server sentence, exits 2 and keeps the code', async () => {
    serve({status: 403, body: {error: {message: 'This key cannot do that for Unavailable Terms Inc, only for Acme.', code: 'forbidden', reason: 'partner_not_on_key'}}})
    const {stdout, exit} = await run(['undo', '--partner', 'OTHER', '--json'])
    assert.equal(exit, 2)
    assert.deepEqual(JSON.parse(stdout).error, {message: 'This key cannot do that for Unavailable Terms Inc, only for Acme.', code: 'forbidden', reason: 'partner_not_on_key', suggestions: [], exitCode: 2})

    serve({status: 422, body: {error: {message: 'Acme SFTP is in use by Acme.', code: 'refused', reason: 'in_use'}}})
    const refused = await run(['archive', 'connection', 'Acme SFTP'])
    assert.equal(refused.exit, 2)
    assert.equal(refused.error?.message, 'Acme SFTP is in use by Acme.')
  })

  it('an ended key says so rather than "wrong or revoked"', async () => {
    serve({status: 401, body: {error: {message: 'This API key ended on 2026-12-01.', code: 'unauthorized', reason: 'api_key_expired'}}})
    const {error, exit} = await run(['partner', 'list'])
    assert.equal(exit, 2)
    assert.match(error?.message ?? '', /ended on 2026-12-01/)
  })

  it('archive, restore and flow on|off are one tool', async () => {
    serve({body: {message: 'Done.'}})
    await run(['archive', 'mapping', 'Old'])
    await run(['restore', 'mapping', 'Old', '--name', 'Older'])
    await run(['flow', 'on', 'flow-1'])
    await run(['flow', 'off', 'flow-1'])
    assert.deepEqual(
      calls.map((call) => call.body),
      [
        {type: 'mapping', id: 'Old', action: 'archive'},
        {type: 'mapping', id: 'Old', action: 'restore', newName: 'Older'},
        {type: 'flow', id: 'flow-1', action: 'turn_on'},
        {type: 'flow', id: 'flow-1', action: 'turn_off'},
      ],
    )
    assert.equal((await run(['archive', 'flow', 'flow-1'])).exit, 2)
  })

  it('replay polls by id until it is finished, and exits 1 on a new error', async () => {
    const check = (status: string, nowErrors: number) => ({id: 'c-1', status, result: status === 'finished' ? {sets: [{found: 1, tried: 1, nowErrors}]} : null})
    serve({body: {message: 'still running', finished: false, checks: [check('running', 0)]}}, {body: {message: '1 with new errors', finished: true, checks: [check('finished', 1)]}})
    const {stdout, exit} = await run(['replay', '--partner', 'ACME', '--documents', '10'])
    assert.equal(exit, 1)
    assert.match(stdout, /1 with new errors/)
    assert.deepEqual(calls.map((call) => call.body), [{partnerKeys: ['ACME'], documents: 10}, {checks: ['c-1']}])

    serve({body: {message: 'fine', finished: true, checks: [check('finished', 0)]}})
    assert.equal((await run(['replay', '--check', 'c-1'])).exit, 0)
  })

  it('replay that never finishes, or could not be run, exits 2', async () => {
    serve({body: {message: '', finished: false, checks: [{id: 'c-1', status: 'waiting'}]}})
    const {error, exit} = await run(['replay', '--partner', 'ACME'])
    assert.equal(exit, 2)
    assert.match(error?.message ?? '', /has not finished/)

    serve({body: {message: 'the check could not be run', finished: true, checks: [{id: 'c-1', status: 'failed', result: null}]}})
    assert.equal((await run(['replay', '--partner', 'ACME'])).exit, 2)
  })

  it('replay exits 0 only when it proved something', async () => {
    const finished = (result: object) => ({body: {message: '', finished: true, checks: [{id: 'c-1', status: 'finished', result}]}})
    const fine = {found: 3, tried: 3, nowErrors: 0}
    for (const [result, code] of [
      [{sets: []}, 0],
      [{sets: [fine, {found: 0, tried: 0, nowErrors: 0}]}, 0],
      [{sets: [{found: 0, tried: 0, nowErrors: 0}]}, 2],
      [{sets: [fine], stoppedBy: 'time'}, 2],
      [{sets: [fine], files: {lost: 2}}, 1],
    ] as const) {
      serve(finished(result))
      assert.equal((await run(['replay', '--partner', 'ACME'])).exit, code, JSON.stringify(result))
    }
  })

  it('a sample path with = in it is read as a path', async () => {
    serve({body: {message: ''}})
    await run(['mapping', 'save', 'Acme 856', '--sample', await file('a=b.json', '{}')])
    assert.deepEqual(calls[0].body, {mapping: 'Acme 856', samples: [{name: 'a=b', json: '{}'}]})
  })

  it('connection test exits by its outcome', async () => {
    for (const [outcome, code] of [['passed', 0], ['failed', 1], ['running', 2]] as const) {
      serve({body: {message: outcome, outcome, trace: 't-1'}})
      assert.equal((await run(['connection', 'test', 'Acme SFTP'])).exit, code, outcome)
      assert.deepEqual(calls[0].body, {connection: 'Acme SFTP'})
    }
  })

  it('connection save reads stdin', async () => {
    serve({body: {message: 'Created.'}})
    const {exit} = await withStdin('{"kind": "sandbox", "name": "Tests"}', () => run(['connection', 'save']))
    assert.equal(exit, 0)
    assert.deepEqual(calls[0].body, {kind: 'sandbox', name: 'Tests'})
  })

  const counts = (over: Record<string, number>) => ({started: 1, delivered: 0, deliveredAgain: 0, stillWithErrors: 0, running: 0, notStarted: 0, skipped: 0, ...over})
  const rerunReply = (over: Record<string, number>, more: object = {}) => ({
    body: {message: 'ran', rerun: 'r-1', counts: counts(over), transactions: [], skipped: [], notFound: [], nextFailedSince: null, ...more},
  })

  it('transaction rerun waits on the rerun id, never sends the ids twice, and keeps what the first answer said', async () => {
    serve(rerunReply({running: 1, skipped: 1}, {skipped: [{id: 'b'}], nextFailedSince: '2026-12-28T08:00:00Z'}), rerunReply({delivered: 1}))
    const {stdout, exit} = await run(['transaction', 'rerun', 'a', 'b', '--json'])
    assert.equal(exit, 1)
    assert.deepEqual(calls.map((call) => call.body), [{transactions: ['a', 'b']}, {rerun: 'r-1'}])
    const reply = JSON.parse(stdout)
    assert.deepEqual(reply.skipped, [{id: 'b'}])
    assert.equal(reply.nextFailedSince, '2026-12-28T08:00:00Z')
    assert.equal(reply.counts.skipped, 1)
    assert.equal(reply.counts.running, 0)
  })

  it('transaction rerun --partner --failed-since sends a time with a zone, and needs exactly one way to choose', async () => {
    serve(rerunReply({delivered: 1}))
    assert.equal((await run(['transaction', 'rerun', '--partner', 'ACME', '--failed-since', '2h'])).exit, 0)
    const body = calls[0].body as {partnerKey: string; failedSince: string}
    assert.equal(body.partnerKey, 'ACME')
    assert.match(body.failedSince, /^\d{4}-\d\d-\d\dT.*Z$/)
    assert.equal((await run(['transaction', 'rerun'])).exit, 2)

    serve(rerunReply({delivered: 1}, {nextFailedSince: '2026-12-28T08:00:00.000001Z'}))
    const more = await run(['transaction', 'rerun', '--partner', 'ACME', '--failed-since', '2h'])
    assert.equal(more.exit, 2)
    assert.match(more.stdout, /--partner ACME --failed-since 2026-12-28T08:00:00\.000001Z/)
    assert.equal((await run(['transaction', 'rerun', 'a', '--rerun', 'r-1'])).exit, 2)
    assert.equal((await run(['transaction', 'rerun', ''])).exit, 2)
    assert.equal(calls.length, 1)
  })

  it('implementation edit makes the call it is given', async () => {
    serve({body: {message: 'Heading.', part: {id: 'x'}}})
    const read = await run(['implementation', 'edit', 'imp-1', 'get', 'parts/heading'])
    assert.equal(read.exit, 0)
    assert.match(read.stdout, /"id": "x"/)
    const fields = await file('fields.json', '{"maxLength": 20}')
    await run(['implementation', 'edit', 'imp-1', 'PATCH', 'elements/e-1', fields])
    await run(['implementation', 'edit', 'imp-1', 'DELETE', 'elements/e-1'])
    assert.deepEqual(calls.map((call) => [call.method, call.path, call.body]), [
      ['GET', '/platform/implementations/imp-1/parts/heading', undefined],
      ['PATCH', '/platform/implementations/imp-1/elements/e-1', {maxLength: 20}],
      ['DELETE', '/platform/implementations/imp-1/elements/e-1', undefined],
    ])
  })

  it('implementation schema, guide and export read the version they are given', async () => {
    serve({body: {type: 'object'}})
    for (const what of ['schema', 'export', 'guide']) {
      await run(['implementation', what, 'imp-1'])
      await run(['implementation', what, 'imp-1', '--version', 'saved'])
      await run(['implementation', what, 'imp-1', '--version', '3'])
    }
    assert.deepEqual(calls.map((call) => call.path), [
      ...['schema', 'export'].flatMap((what) => ['', '?version=saved', '?version=3'].map((query) => `/platform/implementations/imp-1/${what}${query}`)),
      ...['', 'version=saved&', 'version=3&'].map((query) => `/platform/implementations/imp-1/guide?${query}variant=console`),
    ])

    const asked = calls.length
    const {error, exit} = await run(['implementation', 'schema', 'imp-1', '--version', 'latest'])
    assert.equal(exit, 2)
    assert.match(error?.message ?? '', /a version number or 'saved'/)
    assert.equal(calls.length, asked)
  })

  it('implementation schema, guide and export print which versions there are when it has no such one', async () => {
    const message = 'No version 9 of implementation imp-1. It has: 1, 2, saved.'
    serve({status: 404, body: {error: {message, code: 'not_found', reason: 'implementation_version'}}})
    for (const what of ['schema', 'guide', 'export']) {
      const {error, exit} = await run(['implementation', what, 'imp-1', '--version', '9'])
      assert.equal(exit, 1)
      assert.equal(error?.message, message)
    }
  })

  it('implementation upload sends each guide by itself, with the flags guide_upload prints', async () => {
    serve({body: {message: 'Upload received.', uploads: [{id: 'u-1', filename: 'a.pdf'}]}})
    const [a, b] = [await file('a.pdf', 'one'), await file('b.pdf', 'two')]
    const {exit} = await run(['implementation', 'upload', a, b, "--partner='Acme'", '--set=850', '--release=004010', '--note=Stores only'])
    assert.equal(exit, 0)
    assert.equal(calls.length, 2)
    const form = calls[1].form!
    assert.equal(calls[1].path, '/platform/implementation_uploads')
    assert.deepEqual(['partnerName', 'transactionSet', 'release', 'note'].map((name) => form.get(name)), ["'Acme'", '850', '004010', 'Stores only'])
    const sent = form.get('documents[]') as File
    assert.equal(sent.name, 'b.pdf')
    assert.equal(await sent.text(), 'two')
  })

  it('implementation upload says which files went when one is refused, and sends none when one is missing', async () => {
    const [a, b] = [await file('a.pdf', 'one'), await file('b.exe', 'two')]
    serve({body: {message: 'Upload received.', uploads: [{id: 'u-1'}]}}, {status: 422, body: {error: {message: 'Not a file we take.', code: 'invalid_parameter'}}})
    const {stdout, exit} = await run(['implementation', 'upload', a, b, '--json'])
    assert.equal(exit, 2)
    const {error} = JSON.parse(stdout)
    assert.match(error.message, /b\.exe: Not a file we take/)
    assert.match(error.suggestions.join(' '), /Sent already: a\.pdf/)

    serve({body: {}})
    assert.equal((await run(['implementation', 'upload', a, join(dir, 'missing.pdf')])).exit, 2)
    assert.equal(calls.length, 0)
  })

  it('implementation list --public asks for the library, and needs a set', async () => {
    serve({body: {implementations: [{id: 'p-1', name: 'ACME 850', version: '1', transactionSet: {identifier: '850', release: '004010'}}], pagination: {hasMore: false, nextCursor: null}}})
    const {stdout} = await run(['implementation', 'list', '--public', '--set', '850'])
    assert.match(stdout, /p-1\s+ACME 850/)
    assert.equal(calls[0].path, '/platform/implementations?transactionSetIdentifier=850&library=public')
    assert.equal((await run(['implementation', 'list', '--public'])).exit, 2)
  })

  it('partner get lists what waits, with the numbers publish and discard take', async () => {
    serve({
      body: {
        id: 'p', key: 'ACME', name: 'Acme', connection: null, internalEnvelope: null, externalEnvelope: null,
        inboundWebhook: null, outboundWebhook: null, errorWebhook: null, transactionSets: [], flows: [],
        draft: {changes: [{number: 3, label: 'Outbound webhook', author: {type: 'user', name: 'Dana'}, savedAt: '', conflict: null}], check: null},
      },
    })
    const {stdout} = await run(['partner', 'get', 'ACME'])
    assert.match(stdout, /Saved and not live:\n\s+3\s+Outbound webhook, by Dana/)
  })

  it('whoami says what an agent key may do', async () => {
    serve({
      body: {
        organization: {id: 'o', name: 'Acme'}, keyScope: 'agent', keyLabel: 'Helper', serviceTermsAccepted: true,
        agent: {level: 'test', allPartners: false, partners: ['ACME', 'GLOBEX'], canCreatePartners: false, endsAt: null},
      },
    })
    const {stdout} = await run(['whoami'])
    assert.match(stdout, /Agent key: level test, for ACME, GLOBEX/)
  })
})
