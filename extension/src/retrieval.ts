// Finds the parts of the notes that answer a question (the "R" in RAG). Two searches run side by side:
//  - keywords (tutor.ts), good at exact terms, formulas and course codes; works for everyone, on the device
//  - meaning (supabase/functions/search), good at questions worded differently from the notes; needs a signed-in account
// Their rankings are merged. Whenever the meaning search is unavailable, the keyword search alone answers as before.
import { cloudReady, cloudSearch } from './ai'
import { studyPassages } from './quiz'
import { searchNotes } from './tutor'

const CHUNK_CHARS = 600
/** Sections shorter than this join the next one. The larger size is for notes with so many short sections that they would not all fit. */
const SMALL_CHUNK = [120, 200]
/** gte-small reads about 512 tokens; a longer piece would be cut off without warning. */
const MAX_CHUNK_CHARS = 1500
export const MAX_CHUNKS = 1000
/** Below this, a piece is not about the question. In scripts/compare-search.mjs unrelated text scored up to 0.73 and the right piece at least 0.79. */
export const MIN_SCORE = 0.76
const RETRY_MS = 60000
/** How long a question waits for notes that were only just added. Longer notes are then searched as far as they are ready. */
const READY_MS = 6000

/**
 * Groups neighbouring passages into pieces of a few sentences, so an idea arrives with its context. Pieces end at
 * paragraph and page breaks where possible, which keeps the rest unchanged (and already indexed) when one part is edited.
 */
export function noteChunks(notes: string): string[] {
  const chunks = split(notes, SMALL_CHUNK[0])
  return (chunks.length > MAX_CHUNKS ? split(notes, SMALL_CHUNK[1]) : chunks).slice(0, MAX_CHUNKS)
}
function split(notes: string, small: number): string[] {
  const chunks: string[] = []
  let current = ''
  const flush = () => { if (current) chunks.push(current); current = '' }
  for (const section of notes.replace(/\r\n?/g, '\n').split(/\n[^\S\n]*\n|\n(?=#{1,6}\s)/)) {
    for (const passage of studyPassages(section)) {
      const pieces = passage.length > MAX_CHUNK_CHARS ? passage.match(new RegExp(`.{1,${MAX_CHUNK_CHARS}}(?:\\s|$)|.{${MAX_CHUNK_CHARS}}`, 'gu')) ?? [] : [passage]
      for (const piece of pieces) {
        if (current && current.length + piece.length + 1 > CHUNK_CHARS) flush()
        current += (current ? ' ' : '') + piece.trim()
      }
    }
    if (current.length >= small) flush()
  }
  flush()
  return [...new Set(chunks)]
}
/** Must match chunkHash in supabase/functions/search/index.ts. */
export async function chunkHash(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest.slice(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Reciprocal rank fusion: each list gives a piece 1 / (60 + its place), and the totals decide the order. It needs only
 * the places, so the two searches' scores never have to be comparable.
 */
export function fuse(lists: string[][], limit: number): string[] {
  const scores = new Map<string, number>()
  for (const list of lists) list.forEach((item, place) => scores.set(item, (scores.get(item) ?? 0) + 1 / (60 + place)))
  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([item]) => item)
}

const REFERS_BACK = /\b(?:it|its|they|them|their|those|these)\b|\b(?:this|that)\b(?=\s*(?:[?.!,]|$|(?:is|was|does|do|did|happens?|works?|means?|one|so|again)\b))/i
const FILLER = /\b(?:why|how|what|when|where|who|is|are|so|and|but|ok(?:ay)?|can|could|you|please|me|a|an|the|give|show|tell|explain|say|more|another|example|examples|detail|details|simpler|simply|further|again|go|on|continue|in|of|for)\b|[^a-z0-9]+/gi
/** "Why does that happen?" means nothing on its own, so a follow-up is searched together with the question before it. */
export function searchQuery(message: string, previous?: string): string {
  return previous && (REFERS_BACK.test(message) || !message.replace(FILLER, '')) ? `${previous} ${message}` : message
}

let indexedNotes: string | null = null
let indexing: string | null = null
let work: Promise<void> = Promise.resolve()
let offUntil = 0
/** Sends pieces of the notes that have no embedding yet. Safe to call often: unchanged notes cost nothing. */
export function indexNotes(notes: string): Promise<void> {
  // Being signed out is not a failure, so it must not pause the search for someone who signs in next.
  if (notes === indexing) return work
  if (!cloudReady() || notes === indexedNotes || Date.now() < offUntil) return Promise.resolve()
  indexing = notes
  return work = sendMissing(notes)
}
async function sendMissing(notes: string): Promise<void> {
  try {
    const byHash = new Map<string, string>()
    for (const chunk of noteChunks(notes)) byHash.set(await chunkHash(chunk), chunk)
    const answer = await cloudSearch({ hashes: [...byHash.keys()] })
    if (!Array.isArray(answer?.missing)) { offUntil = Date.now() + RETRY_MS; return }
    let todo = answer.missing.flatMap((hash: unknown) => byHash.get(String(hash)) ?? [])
    let failures = 0
    // `indexing` changes when newer notes arrive; the newer run finishes the work.
    while (todo.length && indexing === notes) {
      const saved = Number((await cloudSearch({ chunks: todo.slice(0, 8) }))?.saved) || 0
      if (saved) { todo = todo.slice(saved); failures = 0 }
      else if (++failures >= 3) { offUntil = Date.now() + RETRY_MS; return }
    }
    if (!todo.length && indexing === notes) indexedNotes = notes
  } finally { if (indexing === notes) indexing = null }
}
/** Pieces closest in meaning, best first, or null when the search is unavailable. */
async function searchMeaning(notes: string, chunks: string[], query: string): Promise<string[] | null> {
  if (!cloudReady() || Date.now() < offUntil) return null
  const answer = await cloudSearch({ query }, 6000)
  if (!Array.isArray(answer?.matches)) { offUntil = Date.now() + RETRY_MS; return null }
  const byHash = new Map(await Promise.all(chunks.map(async chunk => [await chunkHash(chunk), chunk] as const)))
  const found = (answer.matches as { hash: string; score: number }[]).filter(match => byHash.has(match.hash))
  // Nothing of these notes is stored: another account signed in, or another device replaced them. Index them again.
  if (!found.length) { if (indexedNotes === notes) indexedNotes = null; void indexNotes(notes); return null }
  return found.filter(match => match.score >= MIN_SCORE).map(match => byHash.get(match.hash)!)
}

/** The parts of the notes most relevant to a question, best first. Empty when the notes do not cover it. */
export async function retrieve(notes: string, query: string, limit = 6): Promise<string[]> {
  const lines = () => searchNotes(studyPassages(notes), query, limit)
  const chunks = noteChunks(notes)
  if (!chunks.length || !query.trim()) return lines()
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([indexNotes(notes), new Promise(done => { timer = setTimeout(done, READY_MS) })])
  clearTimeout(timer)
  const meaning = await searchMeaning(notes, chunks, query)
  return meaning ? fuse([meaning, searchNotes(chunks, query, 12)], limit) : lines()
}

const CITATION = /\s*[[(\u3010]\s*notes?\s*(\d+(?:\s*(?:,|and|&)\s*(?:note\s*)?\d+)*)\s*[\])\u3011]/gi
export const withoutCitations = (text: string) => text.replace(CITATION, '')
/** Keeps the notes the reply cites, renumbered from 1 in the order they appear. Numbers of notes that do not exist are removed. */
export function citedSources(text: string, sources: string[]): { text: string; sources: string[] } {
  const used: number[] = []
  const renumbered = text.replace(CITATION, (_, list: string) => {
    const places = (list.match(/\d+/g) ?? []).map(Number).filter(n => n >= 1 && n <= sources.length).map(n => {
      if (!used.includes(n)) used.push(n)
      return used.indexOf(n) + 1
    })
    return places.length ? ` [note ${[...new Set(places)].join(', ')}]` : ''
  })
  return { text: renumbered, sources: used.map(n => sources[n - 1]) }
}
