import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

test('every copy of the extension gets the ID that Supabase accepts for Google sign-in', () => {
  const { key } = JSON.parse(readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8'))
  const id = [...createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('')
  assert.equal(id, 'ifmdloapoicdfaonmlpndogbinlpdggk')
})
