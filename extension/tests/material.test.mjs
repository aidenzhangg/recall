import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
const source = readFileSync(new URL('../src/material.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
const {appendMaterial, MAX_MATERIAL_LENGTH} = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
test('photo text appends without losing existing notes', () => {
 assert.equal(appendMaterial('Existing notes', '  New notes  '), 'Existing notes\n\nNew notes')
 assert.equal(appendMaterial('   ', 'New notes'), 'New notes')
})
test('the length limit includes the separator and never truncates text', () => {
 const existing='a'.repeat(MAX_MATERIAL_LENGTH-3)
 assert.equal(appendMaterial(existing,'b').length,MAX_MATERIAL_LENGTH)
 assert.throws(()=>appendMaterial(existing,'bb'),/exceed/)
 assert.equal(existing.length,MAX_MATERIAL_LENGTH-3)
})
test('blank photo transcription cannot be imported', () => {
 assert.throws(()=>appendMaterial('Existing','   '),/Add text/)
})

test('headers and footers printed on most pages are removed, and everything else stays', async () => {
  const { load } = await import('./load.mjs'); const { withoutPageHeaders } = await load('material')
  const body = t => [`Topic ${t}`, `${t} is a path of execution.`, `${t} has its own stack.`, `${t} is cheap to create.`].join('\n')
  const topics = ['Threads', 'Fibers', 'Tasks', 'Jobs']
  assert.deepEqual(withoutPageHeaders(topics.map((t, i) => `CS 101: Operating Systems\n${body(t)}\nPage ${i + 1} of 4`)), topics.map(body))
  // A line repeated inside pages, a title shared by a few pages, and short documents are left alone.
  const inside = [1, 2, 3].map(n => `Start ${'abc'[n - 1]}\nx${'abc'[n - 1]}\nRemember this rule.\ny${'abc'[n - 1]}\nEnd ${'abc'[n - 1]}`)
  assert.deepEqual(withoutPageHeaders(inside), inside)
  assert.deepEqual(withoutPageHeaders(['Same\nOne', 'Same\nTwo']), ['Same\nOne', 'Same\nTwo'])
  const few = ['Deadlock\na', 'Deadlock\nb', 'Deadlock\nc', 'Memory\nd', 'Files\ne', 'Threads\nf']
  assert.deepEqual(withoutPageHeaders(few), few)
})
