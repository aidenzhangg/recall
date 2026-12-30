export const MAX_MATERIAL_LENGTH = 200000

/** Preserve the current document rather than silently truncating an imported photo transcript. */
export function appendMaterial(current: string, incoming: string): string {
  const text = incoming.trim()
  if (!text) throw new Error('Add text from the photo before importing.')
  const merged = current.trim() ? `${current}\n\n${text}` : text
  if (merged.length > MAX_MATERIAL_LENGTH) throw new Error('These notes would exceed 200,000 characters. Shorten the notes or the photo text before importing.')
  return merged
}

/**
 * Removes headers and footers printed on most pages (a course name, "Page 3 of 20"), which would otherwise be mixed into
 * the notes. Only the first and last two lines of a page can be one, and numbers are ignored when comparing them.
 */
export function withoutPageHeaders(pages: string[]): string[] {
  const split = pages.map(page => page.split('\n'))
  const shape = (line: string) => line.trim().toLowerCase().replace(/\d+/g, '#')
  const atEdge = (lines: string[], i: number) => i < 2 || i >= lines.length - 2
  const counts = new Map<string, number>()
  for (const lines of split) for (const line of new Set(lines.filter((_, i) => atEdge(lines, i)).map(shape))) counts.set(line, (counts.get(line) ?? 0) + 1)
  const needed = Math.max(3, Math.ceil(pages.length * .6))
  return split.map(lines => lines.filter((line, i) => !atEdge(lines, i) || (counts.get(shape(line)) ?? 0) < needed).join('\n')).filter(page => page.trim())
}
