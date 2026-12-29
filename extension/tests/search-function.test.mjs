import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

// Runs the real "search" Edge Function with stand-ins for Deno, the built-in model and the database.
const env = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon' }
let handler; let embedMs = 0; let clock = 0; let embedded = []
globalThis.Deno = { env: { get: name => env[name] }, serve: run => { handler = run } }
globalThis.Supabase = { ai: { Session: class { async run(text) { embedded.push(text); clock += embedMs; return new Float32Array([text.length, 1]) } } } }
const js = ts.transpileModule(readFileSync(new URL('../../supabase/functions/search/index.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

async function send(body, { user = { id: 'user-1' }, database = () => new Response(null, { status: 204 }), ms = 0 } = {}) {
  const originals = [globalThis.fetch, Date.now, console.error]; const calls = []
  embedded = []; embedMs = ms; clock = 0
  Date.now = () => clock; console.error = () => {}
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return user ? Response.json(user) : new Response('{}', { status: 401 })
    calls.push({ name: url.split('/').at(-1), auth: init.headers.Authorization, args: JSON.parse(init.body) })
    return database()
  }
  try {
    const response = await handler(new Request('https://db.test/functions/v1/search', { method: 'POST', headers: { Authorization: 'Bearer user-token' }, body: JSON.stringify(body) }))
    return { status: response.status, data: await response.json(), calls }
  } finally { [globalThis.fetch, Date.now, console.error] = originals }
}

test('only signed-in people can use the search, and nothing is embedded for anyone else', async () => {
  for (const user of [null, { id: 'guest', is_anonymous: true }]) {
    const { status, calls } = await send({ query: 'osmosis' }, { user })
    assert.equal(status, 401); assert.equal(calls.length, 0); assert.equal(embedded.length, 0)
  }
})
test('syncing asks the database which pieces are missing, with the person\'s own token', async () => {
  const { data, calls } = await send({ hashes: ['a', 'b'] }, { database: () => Response.json(['b']) })
  assert.deepEqual(data, { missing: ['b'] })
  assert.deepEqual(calls, [{ name: 'sync_note_chunks', auth: 'Bearer user-token', args: { hashes: ['a', 'b'] } }])
})
test('pieces are embedded and saved under their hash', async () => {
  const { data, calls } = await send({ chunks: ['one', 'three'] })
  assert.deepEqual(data, { saved: 2 })
  assert.equal(calls[0].name, 'save_note_chunks')
  assert.match(calls[0].args.chunks[0].hash, /^[0-9a-f]{32}$/)
  assert.deepEqual(calls[0].args.chunks.map(c => c.embedding), [[3, 1], [5, 1]])
})
test('a slow batch stops early and reports how many were saved', async () => {
  const { data, calls } = await send({ chunks: ['a', 'b', 'c', 'd'] }, { ms: 400 })
  assert.deepEqual(data, { saved: 2 }); assert.equal(calls[0].args.chunks.length, 2)
})
test('a question returns its matches', async () => {
  const { data, calls } = await send({ query: 'why?' }, { database: () => Response.json([{ hash: 'x', score: .9 }]) })
  assert.deepEqual(data, { matches: [{ hash: 'x', score: .9 }] })
  assert.deepEqual(calls[0].args, { query: '[4,1]', max_results: 12 })
})
test('bad input is refused and database trouble is reported without its details', async () => {
  for (const body of [{}, null, { query: ' ' }, { chunks: Array(17).fill('a') }, { chunks: ['x'.repeat(2001)] }, { hashes: [1] }]) assert.equal((await send(body)).status, 400)
  assert.equal((await send({ query: 'x'.repeat(60001) })).status, 413)
  const broken = await send({ query: 'q' }, { database: () => new Response('secret detail', { status: 500 }) })
  assert.equal(broken.status, 502); assert.deepEqual(broken.data, { error: 'database' })
})
