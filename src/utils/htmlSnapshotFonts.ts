/** html-to-image collects font families from HTMLElement descendants only.
 * Supplement SVG text and open shadow trees without changing the live page.
 * This function is also serialized into an opaque preview: keep helpers local.
 */
export async function embedHtmlSnapshotExtraFonts(root: HTMLElement): Promise<string> {
  const view = root.ownerDocument.defaultView
  if (!view) throw new Error('无法读取网页字体，请重新打开预览。')
  const families = new Set<string>()
  const sheets = new Set<CSSStyleSheet>(Array.from(root.ownerDocument.styleSheets))
  const familyNames = (value: string) => {
    const names: string[] = []
    let name = '', quote = ''
    for (let index = 0; index < value.length; index++) {
      const char = value[index]
      if (char === '\\' && index + 1 < value.length) {
        name += char + value[++index]; continue
      }
      if (quote) {
        name += char
        if (char === quote) quote = ''
      }
      else if (char === '"' || char === "'") {
        quote = char; name += char
      }
      else if (char === ',') {
        names.push(name); name = ''
      }
      else name += char
    }
    names.push(name)
    return names.map(part => part.trim().replace(/^(['"])(.*)\1$/, '$2')
      .replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, hex, char) => hex ? String.fromCodePoint(parseInt(hex, 16)) : char).toLowerCase()).filter(Boolean)
  }
  const collect = (element: Element, inShadow = false) => {
    if (['script', 'style', 'link', 'meta'].includes(element.localName)) return
    const style = view.getComputedStyle(element)
    if (style.display === 'none') return
    if (inShadow || element.namespaceURI === 'http://www.w3.org/2000/svg') {
      familyNames(style.fontFamily).forEach(name => families.add(name))
      if (inShadow) for (const pseudo of ['::before', '::after']) familyNames(view.getComputedStyle(element, pseudo).fontFamily).forEach(name => families.add(name))
    }
    if (element.shadowRoot) {
      for (const sheet of element.shadowRoot.adoptedStyleSheets) sheets.add(sheet)
      for (const node of element.shadowRoot.querySelectorAll('style,link[rel="stylesheet"]')) {
        const sheet = (node as HTMLStyleElement | HTMLLinkElement).sheet
        if (sheet) sheets.add(sheet)
      }
      for (const child of element.shadowRoot.children) collect(child, true)
    }
    for (const child of element.children) collect(child, inShadow)
  }
  collect(root)
  if (!families.size) return ''

  const fonts: { css: string; base: string }[] = []
  const seen = new Set<CSSStyleSheet>()
  const activeMedia = (media?: string) => !media || view.matchMedia(media).matches
  type FontRule = CSSRule & { style?: CSSStyleDeclaration; cssRules?: CSSRuleList; styleSheet?: CSSStyleSheet; media?: MediaList; conditionText?: string }
  const visitRules = (rules: CSSRuleList, base: string) => {
    for (const original of rules) {
      const rule = original as FontRule
      if (rule.type === 5 && rule.style) {
        if (familyNames(rule.style.fontFamily).some(name => families.has(name))) fonts.push({ css: rule.cssText, base })
      }
      else if (rule.type === 3 && rule.styleSheet && activeMedia(rule.media?.mediaText)) visitSheet(rule.styleSheet)
      else if (rule.cssRules) {
        if (rule.type === 4 && !activeMedia(rule.conditionText)) continue
        if (rule.type === 12 && rule.conditionText && !view.CSS.supports(rule.conditionText)) continue
        visitRules(rule.cssRules, base)
      }
    }
  }
  const visitSheet = (sheet: CSSStyleSheet) => {
    if (seen.has(sheet) || sheet.disabled || !activeMedia(sheet.media?.mediaText)) return
    seen.add(sheet)
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    }
    catch {
      throw new Error('网页 SVG 或组件的字体样式无法读取，未生成字体被替换的快照。')
    }
    visitRules(rules, sheet.href || root.ownerDocument.baseURI)
  }
  for (const sheet of sheets) visitSheet(sheet)
  if (!fonts.length) return ''

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  const resources = new Map<string, Promise<string>>()
  const maxBytes = 64 * 1024 * 1024
  let bytes = 0
  const embed = (source: string, base: string): Promise<string> => {
    if (source.startsWith('data:')) return Promise.resolve(source)
    let url: string
    try {
      url = new URL(source, base).href
    }
    catch {
      throw new Error('网页字体素材地址无效，无法完整冻结。')
    }
    const previous = resources.get(url)
    if (previous) return previous
    const pending = (async () => {
      if (resources.size >= 256) throw new Error('网页字体素材过多，请减少字体后重试。')
      const response = await fetch(url, { signal: controller.signal })
      if (!response.ok || !response.body) throw new Error('网页字体素材无法完整读取，无法冻结。')
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let length = 0
      try {
        for (;;) {
          const result = await reader.read()
          if (result.done) break
          bytes += result.value.byteLength
          if (bytes > maxBytes) throw new Error('网页字体素材超过 64 MiB，请减少字体后重试。')
          chunks.push(result.value); length += result.value.byteLength
        }
      }
      finally {
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
      }
      if (!length) throw new Error('网页字体素材为空，无法完整冻结。')
      let binary = ''
      for (const chunk of chunks) for (let index = 0; index < chunk.length; index += 16384) binary += String.fromCharCode(...chunk.subarray(index, index + 16384))
      return `data:${response.headers.get('content-type')?.split(';')[0] || 'application/octet-stream'};base64,${btoa(binary)}`
    })()
    resources.set(url, pending)
    return pending
  }
  try {
    const output: string[] = []
    let cssBytes = 0
    for (const { css, base } of fonts) {
      const matches = [...css.matchAll(/url\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^)]*))\s*\)/gi)]
      let embedded = '', cursor = 0
      for (const match of matches) {
        const source = (match[1] ?? match[2] ?? match[3]).trim().replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, hex, char) => hex ? String.fromCodePoint(parseInt(hex, 16)) : char)
        embedded += css.slice(cursor, match.index) + `url(${JSON.stringify(await embed(source, base))})`
        cursor = match.index! + match[0].length
      }
      embedded += css.slice(cursor)
      cssBytes += embedded.length
      if (cssBytes > maxBytes) throw new Error('网页字体素材超过 64 MiB，请减少字体后重试。')
      output.push(embedded)
    }
    return output.join('\n')
  }
  catch (error) {
    if (controller.signal.aborted) throw new Error('网页字体素材读取超时，请检查网络后重试。')
    throw error instanceof Error && /网页字体/.test(error.message) ? error : new Error('网页字体素材无法完整读取，未生成字体被替换的快照。')
  }
  finally {
    clearTimeout(timer)
    controller.abort()
  }
}
