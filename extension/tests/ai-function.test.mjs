import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

// Runs the real Edge Function with a stand-in for Deno and for every network call.
const env = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon' }
let handler
globalThis.Deno = { env: { get: name => env[name] }, serve: run => { handler = run } }
const source = readFileSync(new URL('../../supabase/functions/ai/index.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
const answer = text => () => json({ choices: [{ message: { content: text } }] })
const hello = [{ role: 'user', content: 'Hello' }]
async function ask({ secrets, groq, hf, body = { messages: hello } }) {
  const original = globalThis.fetch; const log = console.error; const sent = []
  delete env.GROQ_API_KEY; delete env.HF_TOKEN; Object.assign(env, secrets)
  console.error = () => {}
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return json({ id: 'user-1' })
    if (url.endsWith('/rpc/use_ai')) return json(true)
    const name = new URL(url).host === 'api.groq.com' ? 'groq' : 'hf'
    sent.push({ name, url, auth: init.headers.Authorization, body: JSON.parse(init.body) })
    return (name === 'groq' ? groq : hf)()
  }
  try {
    const response = await handler(new Request('https://db.test/functions/v1/ai', { method: 'POST', headers: { Authorization: 'Bearer user' }, body: JSON.stringify(body) }))
    return { status: response.status, text: await response.text(), sent }
  } finally { globalThis.fetch = original; console.error = log }
}
const both = { GROQ_API_KEY: 'groq-key', HF_TOKEN: 'hf-key' }

test('Groq answers alone when it works', async () => {
  const { status, text, sent } = await ask({ secrets: both, groq: answer('From Groq') })
  assert.equal(status, 200); assert.match(text, /From Groq/)
  assert.deepEqual(sent.map(s => s.name), ['groq'])
})

test('Hugging Face answers when Groq is rate limited or unreachable, each with its own key', async () => {
  for (const groq of [() => json({ error: { code: 'rate_limit_exceeded' } }, 429), () => { throw new TypeError('down') }]) {
    const { status, text, sent } = await ask({ secrets: both, groq, hf: answer('From HF'), body: { messages: hello, stream: true } })
    assert.equal(status, 200); assert.match(text, /From HF/)
    assert.deepEqual(sent.map(s => s.auth), ['Bearer groq-key', 'Bearer hf-key'])
    assert.equal(sent[1].url, 'https://router.huggingface.co/v1/chat/completions')
    assert.equal(sent[1].body.model, 'openai/gpt-oss-120b:cheapest')
    assert.equal(sent[1].body.stream, true)
  }
})

test('pictures use each provider\'s vision model, and the Groq-only option stays with Groq', async () => {
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' } }] }]
  const { sent } = await ask({ secrets: both, groq: () => json({}, 503), hf: answer('A wave'), body: { messages } })
  assert.equal(sent[0].body.reasoning_format, 'hidden')
  assert.equal(sent[1].body.model, 'google/gemma-4-31B-it:cheapest')
  assert.equal('reasoning_format' in sent[1].body, false)
  assert.equal(sent[1].body.messages[0].content[1].type, 'image_url')
})

test('without HF_TOKEN a Groq failure is reported as before', async () => {
  const { status, text, sent } = await ask({ secrets: { GROQ_API_KEY: 'groq-key' }, groq: () => json({ error: { code: 'model_not_found', message: 'gone' } }, 404) })
  assert.equal(status, 502); assert.equal(sent.length, 1)
  assert.deepEqual(JSON.parse(text), { error: 'groq_model_not_found', model: 'openai/gpt-oss-120b', message: 'gone' })
})

test('when both fail the Groq error leads and no key is leaked', async () => {
  const { status, text } = await ask({ secrets: both, groq: () => json({ error: { code: 'rate_limit_exceeded' } }, 429), hf: () => json({ error: 'No credits' }, 402) })
  assert.equal(status, 502)
  assert.equal(JSON.parse(text).error, 'groq_rate_limit_exceeded'); assert.equal(JSON.parse(text).backup, 'hf_402')
  assert.doesNotMatch(text, /groq-key|hf-key/)
})

test('Hugging Face can run on its own, and no key at all is not_configured', async () => {
  const alone = await ask({ secrets: { HF_TOKEN: 'hf-key' }, hf: answer('Only HF') })
  assert.equal(alone.status, 200); assert.deepEqual(alone.sent.map(s => s.name), ['hf'])
  const none = await ask({ secrets: {} })
  assert.equal(none.status, 500); assert.match(none.text, /not_configured/)
})
