import type pptxgen from 'pptxgenjs'
import { parseFontFamilies } from './portableFonts'

const entities: Record<string, string> = { nbsp: '\u00a0', gt: '>', lt: '<', amp: '&', quot: '"', apos: "'" }
export const decodeTextEntities = (value: string) => value.replace(/&(nbsp|gt|lt|amp|quot|apos|#\d+|#x[\da-f]+);/gi, (whole, key: string) => {
  if (!key.startsWith('#')) return entities[key.toLowerCase()] || whole
  const code = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1))
  return code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole
})

// DrawingML takes one typeface, not a CSS fallback list. PptxGenJS 3.x
// interpolates the value directly into XML attributes, including for tables.
// Family names from bundledFontMetadata, without shipping the coverage tables.
const fontNames: Record<string, string> = {
  SourceHanSans: 'Source Han Sans CN VF', SourceHanSerif: 'Source Han Serif CN VF',
  DeYiHei: 'Smiley Sans', LXGWWenKai: 'LXGW WenKai GB Screen', LXGWNeoXiHei: 'LXGW Neo XiHei',
  LXGWNeoZhiSong: 'LXGW Neo ZhiSong', WenDingPLKaiTi: 'AR PL KaitiM GB', WenDingPLSongTi: 'AR PL SungtiL GB',
  ZhuQueFangSong: 'Zhuque Fangsong (technical preview)', Literata: 'Literata Book',
  SourceSerif4: 'Source Serif 4', JetBrainsMono: 'JetBrains Mono', OpenSans: 'Open Sans', SourceSansPro: 'Source Sans Pro',
  'system-ui': 'Arial', '-apple-system': 'Arial', 'sans-serif': 'Arial', serif: 'Times New Roman', monospace: 'Courier New',
}
export const pptxFontFace = (css: string) => {
  const family = parseFontFamilies(css)[0] || 'Arial'
  const name = Object.prototype.hasOwnProperty.call(fontNames, family) ? fontNames[family] : family
  return name.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// A text node may span several visual lines. Find the first character of
// each new line by bisection instead of measuring every glyph of a long talk.
const splitLines = (nodes: Text[], runs: pptxgen.TextProps[]) => {
  const range = document.createRange()
  const result: pptxgen.TextProps[] = []
  let previous: DOMRect | undefined
  for (const [index, node] of nodes.entries()) {
    const run = runs[index]
    let start = 0
    const rectAt = (offset: number) => {
      range.setStart(node, offset)
      range.setEnd(node, offset + 1)
      return range.getBoundingClientRect()
    }
    const nextLine = (a: DOMRect, b: DOMRect) => b.top + b.height / 2 > a.bottom
    while (start < node.length) {
      const first = rectAt(start)
      const softBreakBefore = !!previous && nextLine(previous, first)
      let end = node.length
      if (nextLine(first, rectAt(end - 1))) {
        let low = start
        while (low + 1 < end) {
          const mid = Math.floor((low + end) / 2)
          if (nextLine(first, rectAt(mid))) end = mid
          else low = mid
        }
      }
      const options = { ...run.options, softBreakBefore, breakLine: end === node.length && run.options?.breakLine }
      result.push({ text: node.data.slice(start, end), options })
      previous = first
      start = end
    }
    if (!node.length) result.push(run)
    if (run.options?.breakLine) previous = undefined
  }
  return result
}

/** Keep a single editable PowerPoint text box. Measure browser wrapping at
 * document scale, then supply explicit soft breaks so a font substitution
 * cannot push a caption down another line or resize its frame. */
export const preserveTextLines = async (runs: pptxgen.TextProps[], box: pptxgen.TextPropsOptions, pxPerPoint: number) => {
  let output = runs
  const margin = box.margin
  const width = (Number(box.w) * 72 - (Array.isArray(margin) ? margin[0] + margin[1] : 0)) * pxPerPoint
  // Let Office lay out lists, vertical text and indented paragraphs itself.
  if (typeof document !== 'undefined' && width > 0 && runs.length && !box.vert &&
    !runs.some(({ options }) => options?.bullet || options?.indentLevel || options?.align === 'justify' || options?.subscript || options?.superscript)) {
    const host = document.createElement('div')
    host.className = 'ProseMirror-static'
    host.setAttribute('aria-hidden', 'true')
    host.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;'
    host.style.width = width + 'px'
    host.style.fontFamily = box.fontFace || ''
    host.style.lineHeight = String((box.lineSpacingMultiple || 1) * 1.25)
    host.style.letterSpacing = (box.charSpacing || 0) * pxPerPoint + 'px'
    const nodes = runs.map(({ text, options }) => {
      const span = document.createElement('span')
      span.style.fontFamily = options?.fontFace || ''
      span.style.fontSize = (options?.fontSize || box.fontSize || 0) * pxPerPoint + 'px'
      if (options?.bold) span.style.fontWeight = 'bold'
      if (options?.italic) span.style.fontStyle = 'italic'
      const node = document.createTextNode(text || '')
      span.appendChild(node)
      host.appendChild(span)
      if (options?.breakLine) host.appendChild(document.createElement('br'))
      return node
    })
    document.body.appendChild(host)
    try {
      await document.fonts.ready
      output = splitLines(nodes, runs)
      box.wrap = false
    }
    finally {
      host.remove()
    }
  }
  // A percentage in PowerPoint depends on the receiving font's metrics.
  // For uniform paragraphs the original CSS line height is known in points.
  let start = 0
  for (const [index, run] of output.entries()) {
    if (!run.options?.breakLine && index !== output.length - 1) continue
    const paragraph = output.slice(start, index + 1)
    const size = paragraph[0].options?.fontSize || box.fontSize
    if (size && box.lineSpacingMultiple && !box.vert && paragraph.every(({ options }) =>
      !options?.superscript && !options?.subscript && (options?.fontSize || box.fontSize) === size)) {
      for (const item of paragraph) {
        item.options ||= {}
        item.options.lineSpacing = size * box.lineSpacingMultiple * 1.25
      }
    }
    start = index + 1
  }
  if (box.fontFace) box.fontFace = pptxFontFace(box.fontFace)
  for (const { options } of output) {
    if (options?.fontFace) options.fontFace = pptxFontFace(options.fontFace)
  }
  return output
}
