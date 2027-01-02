import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './load.mjs'
globalThis.localStorage ??= { removeItem() {} }
const { FEATURES, probability, rerank, rerankFeatures } = await load('rerank')
const { rerankModel } = await load('rerankModel')

const stack = 'A stack is a last in, first out collection, so the newest item is removed first.'
const queue = 'A queue is a first in, first out collection, so the oldest item is removed first.'
const heart = 'The heart pumps blood to the lungs and then around the rest of the body.'
const chunks = [stack, queue, heart]
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`)

test('the trained weights match the features the extension works out', () => {
  assert.equal(rerankModel.weights.length, FEATURES.length)
  assert.ok([...rerankModel.weights, rerankModel.intercept].every(Number.isFinite))
  assert.ok(rerankModel.cutoff > 0 && rerankModel.cutoff < 1)
  assert.equal(rerankFeatures(chunks, [{ text: stack, score: .9 }], 'What is a stack?')[0].values.length, FEATURES.length)
})
test('a probability is the logistic of the weighted sum', () => {
  const model = { weights: [2, -1], intercept: .5, cutoff: .5 }
  close(probability([0, .5], model), .5)
  close(probability([1, .5], model), 1 / (1 + Math.exp(-2)))
})
test('features compare each piece with the closest one and with the best keyword match', () => {
  const [first, second] = rerankFeatures(chunks, [{ text: stack, score: .9 }, { text: queue, score: .8 }, { text: heart, score: .6 }], 'What is a stack?')
  assert.equal(first.text, stack); assert.equal(second.text, queue)
  first.values.forEach((value, i) => close(value, [.9, 0, .1, 1, 0][i]))
  second.values.forEach((value, i) => close(value, [.8, .1, 0, 0, 1][i]))
})
test('pieces that only look related are left out, and a comparison keeps both sides', () => {
  assert.deepEqual(rerank(chunks, [{ text: stack, score: .9 }, { text: queue, score: .78 }, { text: heart, score: .77 }], 'What is a stack?', 6), [stack])
  assert.deepEqual(rerank(chunks, [{ text: stack, score: .9 }, { text: queue, score: .89 }, { text: heart, score: .7 }], 'Compare a stack and a queue', 6), [stack, queue])
  assert.equal(rerank(chunks, [{ text: stack, score: .9 }, { text: queue, score: .89 }], 'Compare a stack and a queue', 1).length, 1)
})
test('a question the notes do not cover finds nothing', () => {
  assert.deepEqual(rerank(chunks, [{ text: heart, score: .72 }, { text: stack, score: .7 }], 'How do I boil an egg?', 6), [])
  assert.deepEqual(rerank(chunks, [], 'How do I boil an egg?', 6), [])
})
test('an exact keyword match is considered even when the meaning search did not return it', () => {
  const rows = rerankFeatures(chunks, [{ text: heart, score: .8 }], 'What is a queue?')
  assert.deepEqual(rows.map(row => row.text), [heart, queue])
  assert.equal(rows[1].values[0], .8)
})
