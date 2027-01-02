// Turns questions.json into rows for train.py, using the extension's own code and the real gte-small model, so training sees
// exactly what Recall sees. The model runner is not a dependency of Recall:
//   npm install --no-save --prefix extension @huggingface/transformers   then   node ml/features.mjs
// TRANSFORMERS and MODEL_CACHE can point at copies kept somewhere else.
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { load } from '../extension/tests/load.mjs'
globalThis.localStorage ??= { removeItem() {} }
const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const fromExtension = () => pathToFileURL(createRequire(new URL('../extension/package.json', import.meta.url)).resolve('@huggingface/transformers')).href
const { pipeline, env } = await import(process.env.TRANSFORMERS ?? fromExtension())
if (process.env.MODEL_CACHE) env.cacheDir = process.env.MODEL_CACHE
const embed = await pipeline('feature-extraction', 'Supabase/gte-small', { dtype: 'q8' })
const vector = async text => (await embed(text, { pooling: 'mean', normalize: true })).data
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0)
const { noteChunks, searchQuery } = await load('retrieval')
const { FEATURES, MIN_SCORE, rerankFeatures } = await load('rerank')
const { searchNotes } = await load('tutor')

const { subjects, offTopic } = read('questions.json')
const earlier = read('../extension/scripts/search-questions.json')
const one = subjects.filter(s => !s.test).flatMap(s => s.notes), all = [...subjects.flatMap(s => s.notes), ...earlier.notes]
const sets = [
  // Every subject gets the off-topic questions in turn, so no off-topic question is in both training and test.
  // Each subject is asked twice: with only its own notes, and with one long set of notes covering many subjects.
  ...subjects.flatMap((s, i) => [s.notes, s.test ? all : one].map((notes, long) => ({ name: s.name, split: s.test ? 'test' : 'train', long: !!long, notes, questions: [
    ...s.ask.map(([ask, find]) => ({ ask, find: [find], kind: 'answer' })), ...s.compare.map(([ask, ...find]) => ({ ask, find, kind: 'compare' })), ...s.missing.map(ask => ({ ask, kind: 'missing' })),
    ...offTopic.filter((_, n) => n % subjects.length === i).map(ask => ({ ask, kind: 'off' }))] }))),
  { name: 'Earlier test', split: 'earlier', long: false, notes: earlier.notes, questions: earlier.test.map(q => ({ ...q, find: q.find ? [q.find] : [], kind: q.find ? 'answer' : 'off' })) },
]
// What Recall did before the re-ranker (reciprocal rank fusion): merge both rankings by place, whatever the scores were.
function fuse(lists, limit) {
  const scores = new Map()
  for (const list of lists) list.forEach((item, place) => scores.set(item, (scores.get(item) ?? 0) + 1 / (60 + place)))
  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([item]) => item)
}
const rows = []
for (const { name, split, long, notes, questions } of sets) {
  const chunks = noteChunks(notes.join('\n\n'))
  const stored = await Promise.all(chunks.map(async text => ({ text, vector: await vector(text) })))
  for (const { ask, after, find = [], kind } of questions) {
    for (const words of find) if (chunks.filter(chunk => chunk.includes(words)).length !== 1) throw new Error(`Should match one piece: ${words}`)
    const right = text => Number(find.some(words => text.includes(words)))
    const query = searchQuery(ask, after); const q = await vector(query)
    const meaning = stored.map(c => ({ text: c.text, score: dot(q, c.vector) })).sort((a, b) => b.score - a.score).slice(0, 12)
    const before = fuse([meaning.filter(m => m.score >= MIN_SCORE).map(m => m.text), searchNotes(chunks, query, 12)], 6)
    rows.push({ subject: name, split, long, ask, kind, before: before.map(right),
      pieces: rerankFeatures(chunks, meaning, query).map(({ text, values }) => ({ right: right(text), values: values.map(value => Number(value.toFixed(5))) })) })
  }
}
writeFileSync(new URL('features.json', import.meta.url), JSON.stringify({ features: FEATURES, rows }))
console.log(`${rows.length} questions, ${rows.reduce((sum, row) => sum + row.pieces.length, 0)} question-and-piece pairs`)
