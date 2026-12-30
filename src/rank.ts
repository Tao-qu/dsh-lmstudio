// One index per session catalog. No request text, credentials or files enter the index.
export interface Candidate {
  name: string
  description?: string
  parameters?: unknown
  deferLoading?: boolean
}

function tokens(value: string) {
  const out: string[] = []
  for (const word of value.toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]+/gu) ?? []) {
    if (/^[a-z0-9]/.test(word)) out.push(word)
    else for (let i = 1; i < word.length; i++) out.push(word.slice(i - 1, i + 1))
  }
  return out
}

export function indexTools(tools: Candidate[]) {
  const df = new Map<string, number>()
  const docs = tools.map(({ name, description }) => {
    const words = tokens(name + ' ' + (description ?? '').slice(0, 2048))
    const freq = new Map<string, number>()
    for (const term of words) freq.set(term, (freq.get(term) ?? 0) + 1)
    for (const term of freq.keys()) df.set(term, (df.get(term) ?? 0) + 1)
    return { name, freq, length: words.length }
  })
  const mean = docs.reduce((s, d) => s + d.length, 0) / docs.length || 1
  return (query: string) => {
    const terms = new Set(tokens(query.slice(0, 512)))
    const scores = new Map<string, number>()
    for (const { name, freq, length } of docs) {
      const k = 1.2 * (0.25 + (0.75 * length) / mean)
      let score = 0
      for (const term of terms) {
        const n = freq.get(term)
        if (!n) continue
        const count = df.get(term)!
        score += (Math.log(1 + (docs.length - count + 0.5) / (count + 0.5)) * n * 2.2) / (n + k)
      }
      scores.set(name, score)
    }
    return scores
  }
}
