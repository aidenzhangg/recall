import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './load.mjs'
globalThis.localStorage ??= { removeItem() {} }
const { setCloudAi } = await load('ai')
const { chat } = await load('aiStudy')
const { chunkHash, citedSources, fuse, indexNotes, noteChunks, retrieve, searchQuery, withoutCitations, MAX_CHUNKS } = await load('retrieval')

const plants = 'Photosynthesis converts light into chemical energy stored in glucose inside chloroplasts.'
const cells = 'Osmosis is the movement of water across a semipermeable membrane towards more solute.'
const notes = `${plants}\n\n# Transport\n${cells}`
// Long enough to be a piece of its own. The sentences differ because repeated ones are dropped.
const long = text => `${text} ${['first', 'second', 'third', 'fourth'].map(n => `The ${n} further detail about this matters in the exam.`).join(' ')}`

/** A stand-in for Supabase: remembers saved pieces; `matches` decides what a question finds. */
async function withCloud({ matches = () => [], saveOf = n => n, down = false, reply = 'ok' }, run) {
  const original = globalThis.fetch; const saved = new Set(); const calls = []; let asked
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    if (url.endsWith('/ai')) { asked = body.messages; return Response.json({ choices: [{ message: { content: reply } }] }) }
    calls.push(body)
    if (down) return new Response('', { status: 404 })
    if (body.hashes) return Response.json({ missing: body.hashes.filter(hash => !saved.has(hash)) })
    if (body.chunks) { const done = body.chunks.slice(0, saveOf(body.chunks.length)); for (const c of done) saved.add(await chunkHash(c)); return Response.json({ saved: done.length }) }
    return Response.json({ matches: await matches(body.query) })
  }
  setCloudAi({ url: 'https://db.test', signedIn: () => true, token: async () => 'token' })
  try { return await run({ calls, saved, asked: () => asked }) } finally { globalThis.fetch = original; setCloudAi(null) }
}

test('short neighbours are grouped, long sections stand alone, and editing one leaves the others unchanged', () => {
  assert.deepEqual(noteChunks(notes), [`${plants} ${cells}`])
  const sections = ['Mitosis', 'Meiosis', 'Diffusion'].map(name => long(`${name} is a process in living cells.`))
  const before = noteChunks(sections.join('\n\n'))
  assert.equal(before.length, 3)
  const after = noteChunks([sections[0], long('Budding is a process in some yeast cells.'), sections[2]].join('\n\n'))
  assert.equal(after[0], before[0]); assert.equal(after[2], before[2]); assert.notEqual(after[1], before[1])
})
test('pieces stay within what the model can read, even for the largest or strangest notes', () => {
  for (const text of ['word '.repeat(3900), `one two three four ${'x'.repeat(15000)}`, Array.from({ length: 4000 }, (_, i) => `Fact number ${i} is about topic ${i}.`).join('\n\n')]) {
    const chunks = noteChunks(text)
    assert.ok(chunks.length > 0 && chunks.length <= MAX_CHUNKS)
    assert.ok(chunks.every(chunk => chunk.length <= 1500), String(Math.max(...chunks.map(c => c.length))))
  }
  assert.deepEqual(noteChunks(''), [])
})
test('fusion favours what both searches found', () => { assert.deepEqual(fuse([['a', 'b', 'c'], ['d', 'b']], 3), ['b', 'a', 'd']) })
test('only follow-ups borrow the previous question', () => {
  const before = 'What is osmosis?'
  for (const text of ['why does that happen?', 'Why?', 'give me another example', 'how does it work']) assert.equal(searchQuery(text, before), `${before} ${text}`)
  for (const text of ['What is mitosis?', 'Name the process that makes glucose']) assert.equal(searchQuery(text, before), text)
  assert.equal(searchQuery('Why?'), 'Why?')
})
test('indexing sends each piece once, survives short batches, and later sends only what changed', async () => {
  const text = Array.from({ length: 12 }, (_, i) => long(`Topic${i} is a subject in these notes.`))
  await withCloud({ saveOf: n => Math.min(n, 3) }, async ({ calls, saved }) => {
    await indexNotes(text.join('\n\n'))
    assert.equal(saved.size, 12)
    const count = calls.length
    await indexNotes(text.join('\n\n')); assert.equal(calls.length, count)
    text[5] = long('Something new is a subject in these notes.')
    await indexNotes(text.join('\n\n'))
    assert.deepEqual(calls.at(-1).chunks, [text[5]])
  })
})
test('a reworded question finds notes the keyword search misses; weak matches are dropped', async () => {
  const text = [long(plants), long(cells)].join('\n\n'); const [first, second] = noteChunks(text)
  setCloudAi(null)
  assert.deepEqual(await retrieve(text, 'How do leaves make food?'), [])
  await withCloud({ matches: async () => [{ hash: await chunkHash(first), score: .9 }, { hash: await chunkHash(second), score: .5 }, { hash: 'gone', score: .99 }] }, async () => {
    assert.deepEqual(await retrieve(text, 'How do leaves make food?'), [first])
  })
})
test('replies cite notes, unused notes are hidden, and invented numbers are removed', () => {
  assert.deepEqual(citedSources('Water moves [note 3]. Light too \u3010notes 1, 3\u3011. No [note 9].', ['a', 'b', 'c']), { text: 'Water moves [note 1]. Light too [note 2, 1]. No.', sources: ['c', 'a'] })
  assert.equal(withoutCitations('Use arr[1] here [note 1].'), 'Use arr[1] here.')
})
test('chat numbers the notes for the model and returns the ones it cited', async () => {
  const text = [long(plants), long(cells)].join('\n\n'); const [first, second] = noteChunks(text)
  await withCloud({ reply: 'Water follows solute [note 2].', matches: async () => [{ hash: await chunkHash(first), score: .9 }, { hash: await chunkHash(second), score: .85 }] }, async ({ asked }) => {
    const answer = await chat({ notes: text, history: [{ role: 'user', content: 'What moves?' }, { role: 'assistant', content: 'Water [note 1].' }], message: 'Where do liquids travel?' })
    assert.equal(answer.text, 'Water follows solute [note 1].'); assert.deepEqual(answer.sources, [second])
    assert.match(asked()[0].content, /\[note 2\] Osmosis/); assert.equal(asked()[2].content, 'Water.')
  })
})
test('a hidden quiz answer never appears in the notes shown with a reply', async () => {
  const text = [long(plants), long(cells)].join('\n\n'); const [first, second] = noteChunks(text)
  await withCloud({ reply: 'Think about water.', matches: async () => [{ hash: await chunkHash(second), score: .9 }, { hash: await chunkHash(first), score: .9 }] }, async ({ asked }) => {
    const answer = await chat({ notes: text, history: [], message: 'Where do liquids travel?', hidden: 'osmosis', quizPrompt: 'Water crossing a membrane is called?' })
    assert.deepEqual(answer.sources, [first]); assert.doesNotMatch(asked()[0].content, /\[note/)
  })
})
test('asking while signed out does not pause the search for someone who then signs in', async () => {
  const text = [long(cells), long(plants)].join('\n\n'); const [first] = noteChunks(text)
  setCloudAi(null); await retrieve(text, 'Where do liquids travel?'); await indexNotes(text)
  await withCloud({ matches: async () => [{ hash: await chunkHash(first), score: .9 }] }, async () => assert.deepEqual(await retrieve(text, 'Where do liquids travel?'), [first]))
})
test('a question asked straight after adding notes waits for them to be ready', async () => {
  const text = [long('Budding is how yeast cells multiply.'), long(plants)].join('\n\n'); const [first] = noteChunks(text)
  await withCloud({}, async ({ saved, calls }) => {
    const answer = globalThis.fetch
    globalThis.fetch = async (url, init) => { const body = JSON.parse(init.body); if (body.query) { calls.push(body); const hash = await chunkHash(first); return Response.json({ matches: saved.has(hash) ? [{ hash, score: .9 }] : [] }) } await new Promise(done => setTimeout(done, 30)); return answer(url, init) }
    void indexNotes(text)
    assert.deepEqual(await retrieve(text, 'Where do little ones come from?'), [first])
    assert.equal(calls.filter(call => call.hashes).length, 1)
  })
})
// Last, because a failure pauses the meaning search for a minute.
test('when the search is not deployed, keywords answer as before and it is not asked again straight away', async () => {
  await withCloud({ down: true }, async ({ calls }) => {
    const text = `${notes} `
    assert.deepEqual(await retrieve(text, 'what is osmosis'), [cells])
    const count = calls.length
    assert.deepEqual(await retrieve(text, 'what is osmosis'), [cells])
    assert.equal(calls.length, count)
  })
})
test('a short paragraph is its own piece, and notes made of many tiny sections still fit whole', () => {
  const pair = ['Photosynthesis converts light energy into chemical energy that is stored in glucose. It takes place in the chloroplasts, where chlorophyll absorbs mostly red and blue light.', 'Osmosis is the net movement of water across a semipermeable membrane towards the side with more dissolved solute. A red blood cell placed in pure water swells and may burst.']
  assert.deepEqual(noteChunks(pair.join('\n\n')), pair)
  const tiny = Array.from({ length: 1500 }, (_, i) => `Entry number ${i} explains one separate idea in this course, and it is roughly this long, with the detail needed to pass the test.`)
  const chunks = noteChunks(tiny.join('\n\n'))
  assert.ok(chunks.length <= MAX_CHUNKS); assert.ok(chunks.at(-1).includes('number 1499 '))
})
