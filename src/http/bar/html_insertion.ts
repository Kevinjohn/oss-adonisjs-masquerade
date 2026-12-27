const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp'])

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isTagNameChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45
}

function skipTagEnd(html: string, start: number): number {
  let quote = 0
  for (let i = start; i < html.length; i++) {
    const code = html.charCodeAt(i)
    if (quote !== 0) {
      if (code === quote) quote = 0
      continue
    }
    if (code === 34 || code === 39) quote = code
    else if (code === 62) return i + 1
  }
  return html.length
}

function skipRawTextElement(html: string, start: number, tagName: string): number {
  const lower = html.toLowerCase()
  const closeNeedle = `</${tagName}`
  let pos = start
  while (pos < html.length) {
    const idx = lower.indexOf(closeNeedle, pos)
    if (idx === -1) return html.length
    const after = idx + closeNeedle.length
    const nextCode = html.charCodeAt(after)
    if (
      after < html.length &&
      (nextCode === 62 ||
        nextCode === 9 ||
        nextCode === 10 ||
        nextCode === 12 ||
        nextCode === 13 ||
        nextCode === 32 ||
        nextCode === 47)
    ) {
      return skipTagEnd(html, after)
    }
    pos = after
  }
  return html.length
}

/**
 * Find the safe insertion offset in an HTML document by scanning past HTML comments and raw-text
 * elements (`<script>`, `<style>`, `<textarea>`, `<title>`, `<xmp>`).
 *
 * Returns the offset immediately before the real closing `</body>` tag when present, or before the
 * real closing `</html>` tag (or end of document) when `<body>` was opened with an omitted end tag.
 * Returns `-1` for fragments that contain neither a `<body>` nor `</body>` tag.
 */
export function findBodyInsertionIndex(html: string): number {
  let lastBodyClose = -1
  let lastHtmlClose = -1
  let sawBodyOpen = false
  let i = 0

  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1) break

    // HTML comment: <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4)
      i = endComment === -1 ? html.length : endComment + 3
      continue
    }

    // Doctype / declaration / CDATA
    const nextCode = html.charCodeAt(lt + 1)
    if (nextCode === 33 || nextCode === 63) {
      i = skipTagEnd(html, lt + 2)
      continue
    }

    // Closing tag: </name ...>
    if (nextCode === 47) {
      let nameEnd = lt + 2
      while (nameEnd < html.length && isTagNameChar(html.charCodeAt(nameEnd))) nameEnd++
      const tagName = html.slice(lt + 2, nameEnd).toLowerCase()
      const afterTag = skipTagEnd(html, nameEnd)
      if (tagName === 'body') lastBodyClose = lt
      else if (tagName === 'html') lastHtmlClose = lt
      i = afterTag
      continue
    }

    // Opening tag: <name ...>
    if (isAsciiLetter(nextCode)) {
      let nameEnd = lt + 1
      while (nameEnd < html.length && isTagNameChar(html.charCodeAt(nameEnd))) nameEnd++
      const tagName = html.slice(lt + 1, nameEnd).toLowerCase()
      const afterTag = skipTagEnd(html, nameEnd)
      if (tagName === 'body') sawBodyOpen = true
      if (RAW_TEXT_TAGS.has(tagName)) {
        i = skipRawTextElement(html, afterTag, tagName)
        continue
      }
      i = afterTag
      continue
    }

    i = lt + 1
  }

  if (lastBodyClose !== -1) return lastBodyClose
  if (sawBodyOpen) return lastHtmlClose !== -1 ? lastHtmlClose : html.length
  return -1
}

/** Insert `fragment` at the safe body insertion boundary of an HTML document. */
export function injectBeforeBodyClose(html: string, fragment: string): string {
  const index = findBodyInsertionIndex(html)
  if (index === -1) return html
  return `${html.slice(0, index)}${fragment}${html.slice(index)}`
}
