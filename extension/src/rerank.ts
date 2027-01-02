// Decides which pieces of the notes answer a question, from how both searches scored them. The weights were learned with
// scikit-learn (ml/train.py); this file only applies them, so nothing is sent anywhere and Python is never needed to run Recall.
import { rerankModel } from './rerankModel'
import { keywordMatches, searchNotes } from './tutor'

export type Scored = { text: string; score: number }
/** Below this a piece is not about the question, unless it shares its keywords. In scripts/compare-search.mjs unrelated text scored up to 0.73 and the right piece at least 0.79. */
export const MIN_SCORE = 0.76
/** Order matters: ml/train.py reads these names and the weights are saved in the same order. */
export const FEATURES = ['meaning', 'meaningGap', 'meaningLead', 'coverage', 'keywordGap'] as const

/**
 * One row of numbers per piece worth considering: close enough in meaning, or found by its keywords. `meaning` holds the
 * closest pieces in meaning with their similarity, including those too far away to use, which the others are compared with.
 * A piece only the keyword search found is given the lowest of those, the most it could have scored. Everything is a share or
 * a difference, never a total, so the weights fit long notes as well as short ones.
 */
export function rerankFeatures(chunks: string[], meaning: Scored[], query: string): { text: string; values: number[] }[] {
  const words = new Map(keywordMatches(chunks, query).map(match => [match.passage, match]))
  const sorted = meaning.map(match => match.score).sort((a, b) => b - a)
  const best = sorted[0] ?? 0, second = sorted[1] ?? best
  const bestWords = Math.max(0, ...[...words.values()].map(match => match.score))
  const found = new Set(searchNotes(chunks, query, 12)), close = new Set(meaning.map(match => match.text))
  const others = [...found].filter(text => !close.has(text)).map(text => ({ text, score: sorted.at(-1) ?? 0 }))
  return [...meaning.filter(({ text, score }) => score >= MIN_SCORE || found.has(text)), ...others].map(({ text, score }) => {
    const word = words.get(text)
    return { text, values: [
      score,                                    // how close in meaning
      best - score,                             // how far behind the closest piece
      score === best ? best - second : 0,       // how clearly the closest piece wins
      word?.coverage ?? 0,                      // share of the question's keywords it contains
      bestWords ? 1 - (word?.score ?? 0) / bestWords : 0, // how far behind the best keyword match
    ] }
  })
}
/** Logistic regression: the chance, from 0 to 1, that a piece answers the question. */
export function probability(values: number[], model = rerankModel): number {
  return 1 / (1 + Math.exp(-values.reduce((sum, value, i) => sum + model.weights[i] * value, model.intercept)))
}
/** Pieces likely enough to answer the question, best first. */
export function rerank(chunks: string[], meaning: Scored[], query: string, limit: number): string[] {
  return rerankFeatures(chunks, meaning, query).map(({ text, values }) => ({ text, chance: probability(values) }))
    .filter(piece => piece.chance >= rerankModel.cutoff).sort((a, b) => b.chance - a.chance).slice(0, limit).map(piece => piece.text)
}
