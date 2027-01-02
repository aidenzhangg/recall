// Compares keyword search with the combined search on the questions in search-questions.json, using the real gte-small model.
// The model runner is not a dependency of Recall. To run this yourself:
//   npm install --no-save @huggingface/transformers   (large), then   node scripts/compare-search.mjs
// The first run downloads the model (about 34 MB). TRANSFORMERS can point at a copy installed somewhere else.
import { readFileSync } from 'node:fs'
import { load } from '../tests/load.mjs'
globalThis.localStorage ??= { removeItem() {} }
const { pipeline, env } = await import(process.env.TRANSFORMERS ?? '@huggingface/transformers')
if (process.env.MODEL_CACHE) env.cacheDir = process.env.MODEL_CACHE
const embed = await pipeline('feature-extraction', 'Supabase/gte-small', { dtype: 'q8' })
const vector = async text => (await embed(text, { pooling: 'mean', normalize: true })).data
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0)

const { notes: pages, tune, test } = JSON.parse(readFileSync(new URL('search-questions.json', import.meta.url), 'utf8'))
const notes = pages.join('\n\n')
const { setCloudAi } = await load('ai')
const { studyPassages } = await load('quiz')
const { searchNotes } = await load('tutor')
const { chunkHash, noteChunks, retrieve, searchQuery } = await load('retrieval')
const { MIN_SCORE } = await load('rerank')
const chunks = noteChunks(notes)
const stored = await Promise.all(chunks.map(async text => ({ text, hash: await chunkHash(text), vector: await vector(text) })))
const near = async query => { const q = await vector(query); return stored.map(c => ({ hash: c.hash, text: c.text, score: dot(q, c.vector) })).sort((a, b) => b.score - a.score).slice(0, 12) }
// Stands in for the "search" function and database, so the extension's own code does the rest.
setCloudAi({ url: 'https://local.test', signedIn: () => true, token: async () => '' })
globalThis.fetch = async (_, init) => { const body = JSON.parse(init.body); return Response.json(body.query ? { matches: await near(body.query) } : { missing: [] }) }

const top = 3
const methods = {
  'before (keywords)': async item => searchNotes(studyPassages(notes), item.ask, top),
  'keywords, larger pieces': async item => searchNotes(chunks, searchQuery(item.ask, item.after), top),
  'now (both, re-ranked)': async item => retrieve(notes, searchQuery(item.ask, item.after), top),
}
console.log(`${chunks.length} pieces, cutoff ${MIN_SCORE}, top ${top} results\n`)
for (const [name, set] of Object.entries({ tune, test })) {
  const real = set.filter(item => item.find); const off = set.filter(item => !item.find)
  for (const item of real) if (!notes.includes(item.find)) throw new Error(`Not in the notes: ${item.find}`)
  for (const [method, run] of Object.entries(methods)) {
    const missed = []; let first = 0; let quiet = 0
    for (const item of real) { const at = (await run(item)).findIndex(text => text.includes(item.find)); if (at < 0) missed.push(item.ask); if (at === 0) first++ }
    for (const item of off) if (!(await run(item)).length) quiet++
    console.log(`${name.padEnd(5)} ${method.padEnd(26)} found ${real.length - missed.length}/${real.length}, first ${first}/${real.length}, off-topic rejected ${quiet}/${off.length}${process.env.VERBOSE && missed.length ? `\n      missed: ${missed.join(' | ')}` : ''}`)
  }
}
if (process.env.VERBOSE) for (const item of tune) {
  const list = await near(item.ask); const right = item.find && list.find(match => match.text.includes(item.find))
  console.log(`${(right ? right.score : list[0].score).toFixed(3)} ${right ? 'right piece' : 'best (off-topic)'}  ${item.ask}`)
}
