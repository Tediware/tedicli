import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises'
import {createServer, IncomingHttpHeaders, IncomingMessage, Server, ServerResponse} from 'node:http'
import {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {gzipSync} from 'node:zlib'
import {after, afterEach, before, beforeEach, describe, it} from 'node:test'

import {runCommand} from '@oclif/test'

import {HttpApiClient} from '../src/lib/api-client.js'
import {writeStreamAtomic} from '../src/lib/atomic-write.js'
import {filenameFromDisposition, openDownload} from '../src/lib/download.js'
import {
  DownloadFailedError,
  EXIT_DEFECT,
  EXIT_UNUSABLE,
  isStringTooLong,
  PayloadTooLongError,
  TediError,
} from '../src/lib/errors.js'

process.env.TEDI_SKIP_NEW_VERSION_CHECK = '1'

// ---------------------------------------------------------------------------
// Two local servers: the API, and a separate "storage" host standing in for S3.
// ---------------------------------------------------------------------------

type Handler = (req: IncomingMessage, res: ServerResponse) => void

interface TestServer {
  url: string
  requests: {path: string; headers: IncomingHttpHeaders}[]
  handle(h: Handler): void
  close(): Promise<void>
}

async function startServer(): Promise<TestServer> {
  let handler: Handler = (_req, res) => res.writeHead(500).end()
  const requests: TestServer['requests'] = []
  const timers = new Set<NodeJS.Timeout>()
  const server: Server = createServer((req, res) => {
    requests.push({path: req.url ?? '', headers: req.headers})
    handler(req, res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    handle(h) {
      requests.length = 0
      handler = h
    },
    async close() {
      for (const t of timers) clearInterval(t)
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/** Send `chunks` pieces of `piece`, one every `everyMs`, then end. */
function dribble(res: ServerResponse, piece: string, chunks: number, everyMs: number): void {
  let n = 0
  const tick = setInterval(() => {
    res.write(piece)
    if (++n === chunks) {
      clearInterval(tick)
      res.end()
    }
  }, everyMs)
  res.on('close', () => clearInterval(tick))
}

// The download URL is a credential; this marker must never surface anywhere.
const SECRET = 'X-Amz-Signature=SECRET0123456789abcdef'

let api: TestServer
let storage: TestServer
let storageUrl: string

const tooLarge = (body: Record<string, unknown>) => (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(413, {'content-type': 'application/json'})
  res.end(JSON.stringify({error: {message: 'This artifact is too large to send inline.', code: 'payload_too_large', ...body}}))
}

const redirectToStorage = tooLarge({reason: 'use_download_url', get downloadUrl() {
  return storageUrl
}})

before(async () => {
  api = await startServer()
  storage = await startServer()
  storageUrl = `${storage.url}/bucket/a1/big.edi?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=3600&${SECRET}`
})

after(async () => {
  await api.close()
  await storage.close()
})

const client = () => new HttpApiClient({baseUrl: api.url, token: 'sk-test', userAgent: 'tedi/test'})

async function collect(chunks: AsyncIterable<Uint8Array>): Promise<string> {
  const parts: Buffer[] = []
  for await (const c of chunks) parts.push(Buffer.from(c))
  return Buffer.concat(parts).toString('utf8')
}

function withIdle(ms: number | undefined): void {
  if (ms === undefined) delete process.env.TEDI_DOWNLOAD_IDLE_TIMEOUT_MS
  else process.env.TEDI_DOWNLOAD_IDLE_TIMEOUT_MS = String(ms)
}

beforeEach(() => {
  api.requests.length = 0
  storage.requests.length = 0
})

afterEach(() => withIdle(undefined))

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

describe('artifactGet', () => {
  it('streams a direct answer, with the type and filename from its headers', async () => {
    api.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/edi-x12', 'content-disposition': 'attachment; filename="in.edi"'})
      res.end('ISA*00*~')
    })
    const artifact = await client().artifactGet('a1')
    assert.equal(artifact.contentType, 'application/edi-x12')
    assert.equal(artifact.filename, 'in.edi')
    assert.equal(await collect(artifact.chunks), 'ISA*00*~')
    assert.equal(api.requests[0]?.headers.authorization, 'Key sk-test')
  })

  it('a slow but steady download longer than 15s does not time out', {timeout: 60_000}, async () => {
    // The default idle timeout, in real time: the old 15s deadline covered
    // the whole body, and failed this one at 15.0s.
    api.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/edi-x12'})
      dribble(res, 'ISA*~\n', 33, 500)
    })
    const started = Date.now()
    const artifact = await client().artifactGet('a1')
    const body = await collect(artifact.chunks)
    assert.equal(body.length, 33 * 6)
    assert.ok(Date.now() - started > 15_000)
  })

  it('times out on silence, not on total time: steady data many idle periods long finishes', async () => {
    withIdle(300)
    api.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/edi-x12'})
      dribble(res, 'x', 15, 100)
    })
    const artifact = await client().artifactGet('a1')
    assert.equal(await collect(artifact.chunks), 'x'.repeat(15))
  })

  it('a download that stalls mid-body fails as a typed exit-2 error', async () => {
    withIdle(200)
    api.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/edi-x12'})
      res.write('ISA*00*')
      // ...and nothing more.
    })
    const artifact = await client().artifactGet('a1')
    await assert.rejects(collect(artifact.chunks), (err: unknown) => {
      assert.ok(err instanceof DownloadFailedError)
      assert.match(err.message, /stalled: no data arrived for 0\.2s/)
      assert.equal(err.exitCode, EXIT_UNUSABLE)
      return true
    })
  })

  it('a server that never answers fails on the idle clock, before any headers', async () => {
    withIdle(200)
    api.handle(() => {})
    await assert.rejects(client().artifactGet('a1'), (err: unknown) => {
      assert.ok(err instanceof DownloadFailedError)
      assert.match(err.message, /The Tediware API at .* did not respond within 0\.2s/)
      return true
    })
  })

  it('a connection that drops mid-body fails as a typed exit-2 error', async () => {
    api.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/edi-x12', 'content-length': '1000'})
      res.write('ISA*00*')
      setTimeout(() => res.socket?.destroy(), 20)
    })
    const artifact = await client().artifactGet('a1')
    await assert.rejects(collect(artifact.chunks), (err: unknown) => {
      assert.ok(err instanceof DownloadFailedError)
      assert.match(err.message, /broke off before it finished/)
      assert.equal(err.exitCode, EXIT_UNUSABLE)
      return true
    })
  })

  it('follows a use_download_url 413 to the storage host, without the API key', async () => {
    api.handle(redirectToStorage)
    storage.handle((_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/edi-x12',
        // S3's form for a non-ASCII name: both, and filename* wins.
        'content-disposition': `attachment; filename="r?sum?.edi"; filename*=UTF-8''r%C3%A9sum%C3%A9.edi`,
      })
      res.end('ISA*from storage~')
    })
    const artifact = await client().artifactGet('a1')
    assert.equal(artifact.filename, 'résumé.edi')
    assert.equal(artifact.contentType, 'application/edi-x12')
    assert.equal(await collect(artifact.chunks), 'ISA*from storage~')

    assert.equal(api.requests[0]?.headers.authorization, 'Key sk-test')
    assert.equal(storage.requests.length, 1)
    assert.equal(storage.requests[0]?.headers.authorization, undefined)
    assert.ok(storage.requests[0]?.path.includes(SECRET))
  })

  it('a 413 with no downloadUrl prints the server message', async () => {
    api.handle(tooLarge({reason: 'use_download_url'}))
    await assert.rejects(client().artifactGet('a1'), (err: unknown) => {
      assert.ok(err instanceof TediError)
      assert.equal(err.message, 'This artifact is too large to send inline.')
      assert.equal(err.exitCode, EXIT_UNUSABLE)
      return true
    })
    assert.equal(storage.requests.length, 0)
  })

  it('a 413 for another reason is not followed', async () => {
    api.handle(tooLarge({reason: 'something_else', downloadUrl: storageUrl}))
    await assert.rejects(client().artifactGet('a1'), (err: unknown) => {
      assert.ok(err instanceof TediError)
      assert.match(err.message, /request failed \(413/)
      assert.ok(!err.message.includes(SECRET))
      return true
    })
    assert.equal(storage.requests.length, 0)
  })

  it('an https API never sends the CLI to a plain-http download URL', async () => {
    const realFetch = globalThis.fetch
    const calls: string[] = []
    globalThis.fetch = (async (input: string | URL | Request) => {
      calls.push(String(input))
      return new Response(
        JSON.stringify({error: {message: 'too large', code: 'payload_too_large', reason: 'use_download_url', downloadUrl: `http://s3.example/x?${SECRET}`}}),
        {status: 413},
      )
    }) as typeof fetch
    try {
      await assert.rejects(new HttpApiClient({baseUrl: 'https://tediware.example', token: 'sk'}).artifactGet('a1'), (err: unknown) => {
        assert.ok(err instanceof TediError)
        assert.match(err.message, /download link this CLI cannot use/)
        assert.ok(!JSON.stringify({m: err.message, s: err.suggestions}).includes(SECRET))
        return true
      })
      assert.equal(calls.length, 1)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it("a storage refusal is S3's XML: it shows the Code and nothing that quotes the URL", async () => {
    api.handle(redirectToStorage)
    storage.handle((_req, res) => {
      res.writeHead(403, {'content-type': 'application/xml'})
      res.end(
        `<?xml version="1.0" encoding="UTF-8"?><Error><Code>SignatureDoesNotMatch</Code><Message>The request signature we calculated does not match</Message><StringToSign>AWS4-HMAC-SHA256 ${SECRET}</StringToSign></Error>`,
      )
    })
    await assert.rejects(client().artifactGet('a1'), (err: unknown) => {
      assert.ok(err instanceof DownloadFailedError)
      assert.equal(err.message, 'The download server refused the download (HTTP 403, SignatureDoesNotMatch).')
      assert.equal(err.exitCode, EXIT_UNUSABLE)
      assert.ok(!JSON.stringify({m: err.message, s: err.suggestions}).includes('SECRET'))
      return true
    })
  })

  it('a 404 from the API is still a not-found verdict', async () => {
    api.handle((_req, res) => {
      res.writeHead(404, {'content-type': 'application/json'})
      res.end(JSON.stringify({error: {message: 'Artifact not found', code: 'not_found'}}))
    })
    await assert.rejects(client().artifactGet('nope'), (err: unknown) => {
      assert.ok(err instanceof TediError)
      assert.match(err.message, /No artifact 'nope'/)
      assert.equal(err.exitCode, EXIT_DEFECT)
      return true
    })
  })
})

describe('resultPayload', () => {
  const payload = {format: 'json', contents: {heading: {BEG: {po: 'P-1'}}, detail: [1, 2, 3]}}

  it('reads a direct answer as before', async () => {
    api.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/json'})
      res.end(JSON.stringify(payload))
    })
    assert.deepEqual(await client().resultPayload('r1', {}), payload)
  })

  it('follows a use_download_url 413 and inflates the gzipped JSON', async () => {
    api.handle(redirectToStorage)
    storage.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/json', 'content-encoding': 'gzip'})
      res.end(gzipSync(JSON.stringify(payload)))
    })
    assert.deepEqual(await client().resultPayload('r1', {}), payload)
    assert.equal(storage.requests[0]?.headers.authorization, undefined)
  })

  it('with jsonPath or keysOnly, a too-large payload is refused, not downloaded', async () => {
    api.handle(redirectToStorage)
    for (const query of [{jsonPath: 'heading.BEG'}, {keysOnly: true}]) {
      await assert.rejects(client().resultPayload('r1', query), (err: unknown) => {
        assert.ok(err instanceof TediError)
        assert.match(err.message, /too large to read in part/)
        assert.ok(err.suggestions.some((s) => s.includes('tedi result payload r1') && s.includes('without --json-path or --keys-only')))
        assert.equal(err.exitCode, EXIT_UNUSABLE)
        return true
      })
    }
    assert.equal(storage.requests.length, 0)
  })

  it('a storage body that is not JSON says so without blaming api.baseUrl', async () => {
    api.handle(redirectToStorage)
    storage.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/json'})
      res.end('{"format": "json", "contents": ')
    })
    await assert.rejects(client().resultPayload('r1', {}), /download server was not the JSON/)
  })

  it('a stalled payload download fails as a typed exit-2 error', async () => {
    withIdle(200)
    api.handle(redirectToStorage)
    storage.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/json'})
      res.write('{"format":')
    })
    await assert.rejects(client().resultPayload('r1', {}), (err: unknown) => {
      assert.ok(err instanceof DownloadFailedError)
      assert.match(err.message, /from the download server stalled/)
      return true
    })
  })
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

describe('download helpers', () => {
  it('text() refuses a body longer than a string can hold, with a clear error', async () => {
    api.handle((_req, res) => {
      res.writeHead(200)
      res.end('x'.repeat(5000))
    })
    const download = await openDownload(`${api.url}/x`, {idleMs: 5000, who: 'the test server'})
    await assert.rejects(download.text(1000), (err: unknown) => {
      assert.ok(err instanceof PayloadTooLongError)
      assert.match(err.message, /too long for tedi to hold in memory/)
      assert.equal(err.exitCode, EXIT_UNUSABLE)
      return true
    })
  })

  it('isStringTooLong recognizes what V8 and Node throw', () => {
    assert.ok(isStringTooLong(new RangeError('Invalid string length')))
    assert.ok(isStringTooLong(Object.assign(new Error('Cannot create a string longer than 0x1fffffe8 characters'), {code: 'ERR_STRING_TOO_LONG'})))
    assert.ok(!isStringTooLong(new RangeError('Maximum call stack size exceeded')))
  })

  it('filenameFromDisposition reads the platform and S3 forms', () => {
    assert.equal(filenameFromDisposition('attachment; filename="in.edi"'), 'in.edi')
    assert.equal(filenameFromDisposition('attachment; filename=in.edi'), 'in.edi')
    assert.equal(filenameFromDisposition('inline; filename="a \\"b\\".edi"'), 'a "b".edi')
    assert.equal(filenameFromDisposition(`attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.edi`), 'résumé.edi')
    assert.equal(filenameFromDisposition(`attachment; filename="fallback.edi"; filename*=UTF-8''real.edi`), 'real.edi')
    assert.equal(filenameFromDisposition(`attachment; FILENAME*=utf-8'en'real.edi; filename="fallback.edi"`), 'real.edi')
    assert.equal(filenameFromDisposition(`attachment; filename*=iso-8859-1''caf%E9.edi`), 'café.edi')
    // A filename* that will not decode falls back to the plain one.
    assert.equal(filenameFromDisposition(`attachment; filename="ok.edi"; filename*=UTF-8''bad%E9`), 'ok.edi')
    assert.equal(filenameFromDisposition('attachment'), null)
    assert.equal(filenameFromDisposition(null), null)
  })

  it('writeStreamAtomic leaves the old file and no temp file when the stream fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tedi-atomic-'))
    try {
      const target = join(dir, 'out.edi')
      await writeFile(target, 'old')
      async function* failing() {
        yield new TextEncoder().encode('partial ')
        throw new DownloadFailedError('The download broke off.')
      }
      await assert.rejects(writeStreamAtomic(target, failing(), 0o644), DownloadFailedError)
      assert.equal(await readFile(target, 'utf8'), 'old')
      assert.deepEqual(await readdir(dir), ['out.edi'])
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})

// ---------------------------------------------------------------------------
// Commands (the built dist/, against the local servers)
// ---------------------------------------------------------------------------

describe('download commands', () => {
  let dir: string
  let out: string

  const run = async (args: string[]) => {
    process.exitCode = 0
    const result = await runCommand(args, {root: process.cwd()}, {stripAnsi: true})
    const thrown = (result.error as {oclif?: {exit?: number}} | undefined)?.oclif?.exit
    const exit = thrown ?? Number(process.exitCode ?? 0)
    process.exitCode = 0
    // Everything a user or a script could see.
    const visible = JSON.stringify({
      stdout: result.stdout,
      stderr: result.stderr,
      message: result.error?.message,
      suggestions: (result.error as {suggestions?: unknown} | undefined)?.suggestions,
    })
    return {...result, exit, visible}
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tedi-dl-'))
    out = join(dir, 'out')
    await rm(out, {force: true})
    process.env.TEDI_CONFIG_DIR = join(dir, 'config')
    process.env.TEDI_API_BASE_URL = api.url
    process.env.TEDI_API_KEY = 'sk-test'
    delete process.env.TEDI_API_MOCK
  })

  afterEach(async () => {
    delete process.env.TEDI_CONFIG_DIR
    delete process.env.TEDI_API_BASE_URL
    delete process.env.TEDI_API_KEY
    await rm(dir, {recursive: true, force: true})
  })

  const payload = {format: 'json', contents: {heading: {BEG: {po: 'P-1'}}}}

  it('artifact get -o auto follows the download URL and never prints it', async () => {
    api.handle(redirectToStorage)
    storage.handle((_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/edi-x12',
        'content-disposition': `attachment; filename="big.edi"; filename*=UTF-8''big.edi`,
      })
      dribble(res, 'ISA*~\n', 5, 10)
    })
    const cwd = process.cwd()
    const {error, stdout, visible} = await run(['artifact', 'get', 'a1', '-o', join(dir, 'named.edi')])
    assert.equal(error, undefined)
    assert.equal(await readFile(join(dir, 'named.edi'), 'utf8'), 'ISA*~\n'.repeat(5))
    assert.match(stdout, /Wrote 30 bytes to .*named\.edi\./)
    assert.ok(!visible.includes('SECRET') && !visible.includes(storage.url), visible)
    assert.equal(storage.requests[0]?.headers.authorization, undefined)
    assert.equal(process.cwd(), cwd)
  })

  it('artifact get to piped stdout streams the bytes unchanged', async () => {
    api.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/octet-stream'})
      dribble(res, 'BIN', 4, 10)
    })
    const {error, stdout} = await run(['artifact', 'get', 'a1'])
    assert.equal(error, undefined)
    assert.equal(stdout, 'BIN'.repeat(4))
  })

  it('an interrupted artifact get -o leaves no file at the target and no temp file', async () => {
    api.handle(redirectToStorage)
    storage.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/edi-x12', 'content-length': '100000'})
      res.write('ISA*partial')
      setTimeout(() => res.socket?.destroy(), 20)
    })
    const target = join(dir, 'doc.edi')
    const {error, exit, visible} = await run(['artifact', 'get', 'a1', '-o', target])
    assert.match(error?.message ?? '', /download from the download server broke off/)
    assert.equal(exit, 2)
    assert.ok(!visible.includes('SECRET'), visible)
    assert.deepEqual((await readdir(dir)).filter((f) => f !== 'config'), [])
  })

  it('a stalled artifact get -o times out, exits 2, and keeps the old file', async () => {
    withIdle(200)
    api.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/edi-x12'})
      res.write('ISA*')
    })
    const target = join(dir, 'doc.edi')
    await writeFile(target, 'previous')
    const {error, exit} = await run(['artifact', 'get', 'a1', '-o', target])
    assert.match(error?.message ?? '', /stalled: no data arrived/)
    assert.equal(exit, 2)
    assert.equal(await readFile(target, 'utf8'), 'previous')
    assert.deepEqual((await readdir(dir)).filter((f) => f !== 'config'), ['doc.edi'])
  })

  it('result payload --json via the download URL prints what a direct answer prints', async () => {
    api.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/json'})
      res.end(JSON.stringify(payload))
    })
    const direct = await run(['result', 'payload', 'r1', '--json'])
    const directHuman = await run(['result', 'payload', 'r1'])

    api.handle(redirectToStorage)
    storage.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/json', 'content-encoding': 'gzip'})
      res.end(gzipSync(JSON.stringify(payload)))
    })
    const followed = await run(['result', 'payload', 'r1', '--json'])
    const followedHuman = await run(['result', 'payload', 'r1'])

    assert.equal(followed.error, undefined)
    assert.deepEqual(JSON.parse(followed.stdout), payload)
    assert.equal(followed.stdout, direct.stdout)
    assert.equal(followedHuman.stdout, directHuman.stdout)
    assert.ok(!followed.visible.includes('SECRET') && !followedHuman.visible.includes('SECRET'))
  })

  it('result payload prints a large EDI payload, --json included', async () => {
    // One string this long overflowed the stack in oclif's --json printer.
    const large = {format: 'edi', contents: 'N1*ST*ACME~\n'.repeat(1_000_000)}
    api.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/json'})
      res.end(JSON.stringify(large))
    })
    const json = await run(['result', 'payload', 'r1', '--json'])
    assert.equal(json.exit, 0)
    assert.ok(json.stdout === JSON.stringify(large, null, 2) + '\n')
    const human = await run(['result', 'payload', 'r1'])
    assert.ok(human.stdout === large.contents)
  })

  it('result payload --json keeps the download URL out of the JSON error', async () => {
    api.handle(redirectToStorage)
    storage.handle((_req, res) => {
      res.writeHead(403, {'content-type': 'application/xml'})
      res.end(`<Error><Code>AccessDenied</Code><Message>Request has expired</Message><Resource>/bucket?${SECRET}</Resource></Error>`)
    })
    const {stdout, exit, visible} = await run(['result', 'payload', 'r1', '--json'])
    const body = JSON.parse(stdout) as {error: {message: string; code: string; exitCode: number}}
    assert.equal(body.error.code, 'download_failed')
    assert.match(body.error.message, /HTTP 403, AccessDenied/)
    assert.equal(body.error.exitCode, 2)
    assert.equal(exit, 2)
    assert.ok(!visible.includes('SECRET') && !visible.includes(storage.url), visible)
  })

  it('result payload --json-path on a too-large payload explains, and downloads nothing', async () => {
    api.handle(redirectToStorage)
    const {error, exit, visible} = await run(['result', 'payload', 'r1', '--json-path', 'heading.BEG'])
    assert.match(error?.message ?? '', /too large to read in part/)
    assert.match(visible, /without --json-path or --keys-only to download all of it/)
    assert.equal(exit, 2)
    assert.equal(storage.requests.length, 0)
    assert.ok(!visible.includes('SECRET'))
  })

  it('Ctrl-C during artifact get -o removes the partial temp file and leaves no target', {timeout: 30_000}, async () => {
    api.handle(redirectToStorage)
    storage.handle((_req, res) => {
      res.writeHead(200, {'content-type': 'application/edi-x12', 'content-length': '10000000'})
      res.write(Buffer.alloc(64 * 1024, 0x41))
      // ...then hangs, so the CLI is mid-download when the signal lands.
    })
    const target = join(dir, 'doc.edi')
    const child = spawn(process.execPath, ['bin/run.js', 'artifact', 'get', 'a1', '-o', target], {
      env: {...process.env, TEDI_DOWNLOAD_IDLE_TIMEOUT_MS: '60000'},
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (d: Buffer) => (output += d.toString()))
    child.stderr.on('data', (d: Buffer) => (output += d.toString()))
    const exited = new Promise<unknown>((resolve) => child.on('exit', (code, signal) => resolve({code, signal})))

    // Wait until the temp file holds the first chunk.
    const deadline = Date.now() + 20_000
    let partial: string | undefined
    while (!partial && Date.now() < deadline) {
      for (const f of await readdir(dir)) {
        if (f.endsWith('.tmp') && (await stat(join(dir, f))).size > 0) partial = f
      }
      if (!partial) await new Promise((r) => setTimeout(r, 50))
    }
    assert.ok(partial, `no partial temp file appeared; output: ${output}`)

    child.kill('SIGINT')
    // Killed by the signal, not a normal exit numbered 130: a shell loop
    // around the command stops only for the first.
    assert.deepEqual(await exited, {code: null, signal: 'SIGINT'})
    assert.deepEqual((await readdir(dir)).filter((f) => f !== 'config'), [])
    assert.ok(!output.includes('SECRET'))
  })
})
