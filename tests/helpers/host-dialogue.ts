// Read-only source snapshot: Lumiverse frontend/src/components/chat/MessageContent.tsx:142–237.
// Used independently of the migration implementation to build actual DOM records.
const styles = { proseDialogue: "host-dialogue" };
function normalizeQuotes(text: string): string {
  return text
    .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
}

function normalizeQuotesInHTML(html: string): string {
  return html
    .replace(/&ldquo;|&rdquo;|&bdquo;/g, '"')
    .replace(/&lsquo;|&rsquo;|&sbquo;/g, "'")
    .replace(/&laquo;|&raquo;/g, '"')
}

const BLOCK_CLOSE_RE = /^<\/(p|div|li|blockquote|h[1-6]|pre|table|tr|td|th)\b/i
const SKIP_OPEN_RE = /^<(pre|code|style)\b/i
const SKIP_CLOSE_RE = /^<\/(pre|code|style)\b/i
const FEET_INCHES_QUOTE_RE = /(?<=\d(?:'|&#(?:0*39|x0*27);|&apos;)\d+)/iy

function isFeetInchesQuote(text: string, quoteIndex: number): boolean {
  FEET_INCHES_QUOTE_RE.lastIndex = quoteIndex
  return FEET_INCHES_QUOTE_RE.test(text)
}

export function colorizeDialogue(html: string): string {
  const parts: string[] = []
  let position = 0
  while (position < html.length) {
    const start = html.indexOf('<', position)
    if (start === -1) break
    const end = html.indexOf('>', start + 1)
    if (end === -1) break
    parts.push(html.slice(position, start), html.slice(start, end + 1))
    position = end + 1
  }
  parts.push(html.slice(position))
  let result = ''
  let inQuote = false
  let skipDepth = 0

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!

    if (i % 2 === 1) {
      if (SKIP_OPEN_RE.test(part)) skipDepth++
      else if (SKIP_CLOSE_RE.test(part)) skipDepth = Math.max(0, skipDepth - 1)

      if (inQuote && BLOCK_CLOSE_RE.test(part)) {
        result += '</span>'
        inQuote = false
      }
      result += part
      continue
    }

    if (skipDepth > 0 || !part) {
      result += part
      continue
    }

    let output = ''
    for (let j = 0; j < part.length; j++) {
      const isLiteral = part[j] === '"'
      const isEntity = !isLiteral
        && part[j] === '&'
        && part[j + 1] === 'q'
        && part[j + 2] === 'u'
        && part[j + 3] === 'o'
        && part[j + 4] === 't'
        && part[j + 5] === ';'

      if (isLiteral || isEntity) {
        if (isFeetInchesQuote(part, j)) {
          output += '&quot;'
          if (isEntity) j += 5
          continue
        }

        if (!inQuote) {
          output += `<span class="${styles.proseDialogue}">&quot;`
          inQuote = true
        } else {
          output += '&quot;</span>'
          inQuote = false
        }
        if (isEntity) j += 5
      } else {
        output += part[j]
      }
    }
    result += output
  }

  if (inQuote) result += '</span>'

  return result
}

export { normalizeQuotes, normalizeQuotesInHTML };
