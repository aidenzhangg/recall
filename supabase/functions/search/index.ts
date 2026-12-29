// Search by meaning over a student's notes, run as a Supabase Edge Function.
// Embeddings come from gte-small, the model built into Supabase's Edge Runtime, so there is no key and no outside service.
// It is trained on English. Three kinds of request, all for the signed-in person's own notes:
//   { hashes: [...] }  the pieces the notes have now  -> { missing: [...] }  pieces that still need an embedding
//   { chunks: [...] }  the text of missing pieces     -> { saved: n }        how many, from the start, were done
//   { query: "..." }   a question                     -> { matches: [{ hash, score }] }  best first
declare const Supabase: { ai: { Session: new (model: string) => { run(text: string, options: { mean_pool: boolean; normalize: boolean }): Promise<ArrayLike<number>> } } }
const model = new Supabase.ai.Session('gte-small')
const MAX_HASHES = 1000
const MAX_BATCH = 16
const MAX_CHUNK_CHARS = 2000
const MAX_BODY_CHARS = 60000
// Free projects allow 2 seconds of CPU, so a batch stops early and the extension sends the rest in its next request.
const EMBED_MS = 700

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const embed = async (text: string) => Array.from(await model.run(text, { mean_pool: true, normalize: true }))
/** Must match chunkHash in extension/src/retrieval.ts. */
async function chunkHash(text: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest.slice(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
const texts = (value: unknown, count: number, length: number): value is string[] =>
  Array.isArray(value) && value.length <= count && value.every(item => typeof item === 'string' && item.length > 0 && item.length <= length)

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (request.method !== 'POST') return reply({ error: 'post_only' }, 405)
  const url = Deno.env.get('SUPABASE_URL')
  const anon = Deno.env.get('SUPABASE_ANON_KEY')
  if (!url || !anon) return reply({ error: 'not_configured' }, 500)

  // The anon key is also a valid token, so check that this one belongs to a real, signed-in user.
  const auth = request.headers.get('Authorization') ?? ''
  const who = await fetch(`${url}/auth/v1/user`, { headers: { Authorization: auth, apikey: anon } })
  const user = who.ok ? await who.json().catch(() => null) : null
  if (!user?.id || user.is_anonymous) return reply({ error: 'sign_in' }, 401)

  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY_CHARS) return reply({ error: 'too_long' }, 413)
  const raw = await request.text().catch(() => '')
  if (raw.length > MAX_BODY_CHARS) return reply({ error: 'too_long' }, 413)
  let body: { hashes?: unknown; chunks?: unknown; query?: unknown } | null = null
  try { body = JSON.parse(raw) } catch { body = null }

  // The person's own token is passed on, so the database functions (supabase/schema.sql) only ever touch their rows.
  const rpc = (name: string, args: object) => fetch(`${url}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { Authorization: auth, apikey: anon, 'Content-Type': 'application/json' }, body: JSON.stringify(args),
  })
  const failed = async (response: Response) => {
    console.error(`database: ${response.status} ${(await response.text().catch(() => '')).slice(0, 300)}`)
    return reply({ error: 'database' }, 502)
  }

  if (texts(body?.hashes, MAX_HASHES, 32)) {
    const response = await rpc('sync_note_chunks', { hashes: body.hashes })
    return response.ok ? reply({ missing: await response.json() }) : failed(response)
  }
  if (texts(body?.chunks, MAX_BATCH, MAX_CHUNK_CHARS)) {
    const started = Date.now()
    const chunks: { hash: string; embedding: number[] }[] = []
    for (const text of body.chunks) {
      if (chunks.length && Date.now() - started > EMBED_MS) break
      chunks.push({ hash: await chunkHash(text), embedding: await embed(text) })
    }
    const response = await rpc('save_note_chunks', { chunks })
    return response.ok ? reply({ saved: chunks.length }) : failed(response)
  }
  if (typeof body?.query === 'string' && body.query.trim()) {
    const response = await rpc('match_note_chunks', { query: JSON.stringify(await embed(body.query.slice(0, MAX_CHUNK_CHARS))), max_results: 12 })
    return response.ok ? reply({ matches: await response.json() }) : failed(response)
  }
  return reply({ error: 'bad_request' }, 400)
})
