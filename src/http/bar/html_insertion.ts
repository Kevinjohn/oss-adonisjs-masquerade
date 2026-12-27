const RAW_TEXT_TAGS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
])

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isTagNameChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45
}

function asciiLowerCode(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code
}

function asciiLowerSlice(text: string, start: number, end: number): string {
  let out = ''
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(asciiLowerCode(text.charCodeAt(i)))
  }
  return out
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

function matchesAsciiCloseTag(html: string, pos: number, tagName: string): boolean {
  if (pos + 2 + tagName.length >= html.length) return false
  if (html.charCodeAt(pos) !== 60 || html.charCodeAt(pos + 1) !== 47) return false
  for (let i = 0; i < tagName.length; i++) {
    if (asciiLowerCode(html.charCodeAt(pos + 2 + i)) !== tagName.charCodeAt(i)) return false
  }
  const nextCode = html.charCodeAt(pos + 2 + tagName.length)
  return (
    nextCode === 62 ||
    nextCode === 9 ||
    nextCode === 10 ||
    nextCode === 12 ||
    nextCode === 13 ||
    nextCode === 32 ||
    nextCode === 47
  )
}

function skipRawTextElement(html: string, start: number, tagName: string): number {
  let pos = start
  while (pos < html.length) {
    const lt = html.indexOf('<', pos)
    if (lt === -1) return html.length
    if (matchesAsciiCloseTag(html, lt, tagName)) {
      return skipTagEnd(html, lt + 2 + tagName.length)
    }
    pos = lt + 1
  }
  return html.length
}

/**
 * Find the safe insertion offset in an HTML document by scanning past HTML comments and raw-text
 * elements (`<script>`, `<style>`, `<textarea>`, `<title>`, `<xmp>`, `<iframe>`, `<noembed>`,
 * `<noframes>`, `<noscript>`) using offset-preserving ASCII matching.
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
      const tagName = asciiLowerSlice(html, lt + 2, nameEnd)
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
      const tagName = asciiLowerSlice(html, lt + 1, nameEnd)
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
