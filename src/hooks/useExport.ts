import { createVNode, render, computed, ref, nextTick } from 'vue'
import { storeToRefs } from 'pinia'
import { saveAs } from 'file-saver'
import pptxgen from 'pptxgenjs'
import tinycolor from 'tinycolor2'
import { toPng, toJpeg } from 'html-to-image'
import { useSlidesStore } from '@/store'
import type { PPTElementOutline, PPTElementShadow, PPTElementLink, PPTImageElement, Slide } from '@/types/slides'
import { getElementRange, getLineElementPath, getTableSubThemeColor } from '@/utils/element'
import { type AST, toAST } from '@/utils/htmlParser'
import { type SvgPoints, toPoints } from '@/utils/svgPathParser'
import { svg2Base64 } from '@/utils/svg2Base64'
import message from '@/utils/message'
import { downloadLocalDocument } from '@/services/localDocument'
import { getAudioExtension } from '@/utils/nativeAudio'
import { getVideoExtension } from '@/utils/nativeVideo'
import { embedMediaSources } from '@/utils/nativeMedia'
import { preparePptxImageSource } from '@/utils/pptxImage'
import { decodeTextEntities, pptxFontFace, preserveTextLines } from '@/utils/pptxText'
import { preparePptxImageShadow } from '@/utils/pptxImageShadow'
import { assertExportImagesReady } from '@/utils/exportImageReadiness'
import { preparePptxInlineMathText } from '@/utils/inlineMathExport'
import { t } from '@/i18n'

import BaseLatexElement from '@/views/components/element/LatexElement/BaseLatexElement.vue'
import BaseShapeElement from '@/views/components/element/ShapeElement/BaseShapeElement.vue'

interface ExportImageConfig {
  quality: number
  width: number
  fontEmbedCSS?: string
}

export default () => {
  const slidesStore = useSlidesStore()
  const { theme, viewportRatio, title, viewportSize } = storeToRefs(slidesStore)

  const defaultFontSize = 16

  const ratioPx2Inch = computed(() => {
    return 96 * (viewportSize.value / 960)
  })
  const ratioPx2Pt = computed(() => {
    return 96 / 72 * (viewportSize.value / 960)
  })

  const exporting = ref(false)

  const setPPTXLayout = (pptx: pptxgen) => {
    if (viewportRatio.value === 0.625) pptx.layout = 'LAYOUT_16x10'
    else if (viewportRatio.value === 0.75) pptx.layout = 'LAYOUT_4x3'
    else {
      const layoutName = 'PPTIST_CUSTOM_LAYOUT'
      pptx.defineLayout({
        name: layoutName,
        width: viewportSize.value / ratioPx2Inch.value,
        height: viewportSize.value * viewportRatio.value / ratioPx2Inch.value,
      })
      pptx.layout = layoutName
    }
  }

  const assertStaticSlides = (roots: Iterable<Element>) => {
    if (Array.from(roots).some(root => root.matches('.html-slide') || root.querySelector('.html-slide'))) {
      throw new Error(t('这份文稿包含交互网页，请使用 HTML 导出保留完整内容；需要 PDF 时可在导出的网页中打印。'))
    }
  }

  // 导出图片
  const exportImage = async (domRef: HTMLElement, format: string, quality: number, ignoreWebfont = true) => {
    if (exporting.value) return false
    exporting.value = true
    try {
      await nextTick()
      assertStaticSlides([domRef])
      await assertExportImagesReady([domRef])
      const toImage = format === 'png' ? toPng : toJpeg
      const foreignObjectSpans = domRef.querySelectorAll('foreignObject [xmlns]')
      foreignObjectSpans.forEach(spanRef => spanRef.removeAttribute('xmlns'))
      const config: ExportImageConfig = {
        quality,
        width: 1600,
      }

      if (ignoreWebfont) config.fontEmbedCSS = ''

      const dataUrl = await toImage(domRef, config)
      saveAs(dataUrl, `${title.value}.${format}`)
      return true
    }
    catch (error) {
      message.error(error instanceof Error ? error.message : t('导出图片失败'))
      return false
    }
    finally {
      exporting.value = false
    }
  }

  // 导出图片版PPTX
  const exportImagePPTX = async (pages: number[], mount: (page: number) => Promise<HTMLElement>, signal: AbortSignal) => {
    if (exporting.value || !pages.length) return false
    exporting.value = true
    try {
      const pptx = new pptxgen()
      setPPTXLayout(pptx)
      for (const page of pages) {
        signal.throwIfAborted()
        let data: string
        try {
          const node = await mount(page)
          assertStaticSlides([node])
          await assertExportImagesReady([node])
          await document.fonts.ready
          node.querySelectorAll('foreignObject [xmlns]').forEach(span => span.removeAttribute('xmlns'))
          // Only one slide, cloned DOM and output canvas in memory at a time.
          data = await toJpeg(node, { quality: 1, width: 1600 })
          if (!data.startsWith('data:image/jpeg;base64,')) throw new Error(t('导出图片失败'))
        }
        catch (error) {
          throw new Error(t('幻灯片 {pages} 导出失败，{error}', {
            pages: page, error: error instanceof Error ? error.message : t('导出图片失败'),
          }))
        }
        const pptxSlide = pptx.addSlide()
        pptxSlide.addImage({
          data, x: 0, y: 0,
          w: viewportSize.value / ratioPx2Inch.value,
          h: viewportSize.value * viewportRatio.value / ratioPx2Inch.value,
        })
      }
      signal.throwIfAborted()
      await pptx.writeFile({ fileName: `${title.value}.pptx` })
      return true
    }
    catch (error) {
      if (!signal.aborted) message.error(error instanceof Error ? error.message : t('导出失败'))
      return false
    }
    finally {
      exporting.value = false
    }
  }

  // 导出JSON文件
  const exportJSON = async () => {
    try {
      await downloadLocalDocument()
    }
    catch (error) {
      message.error(error instanceof Error ? error.message : '文稿下载失败，请重试。')
    }
  }

  // 格式化颜色值为 透明度 + HexString，供pptxgenjs使用
  const formatColor = (_color: string) => {
    if (!_color) {
      return {
        alpha: 0,
        color: '#000000',
      }
    }

    const c = tinycolor(_color)
    const alpha = c.getAlpha()
    const color = alpha === 0 ? '#ffffff' : c.setAlpha(1).toHexString()
    return {
      alpha,
      color,
    }
  }

  type FormatColor = ReturnType<typeof formatColor>

  // 将HTML字符串格式化为pptxgenjs所需的格式
  // 核心思路：将HTML字符串按样式分片平铺，每个片段需要继承祖先元素的样式信息，遇到块级元素需要换行
  const formatHTML = (html: string) => {
    const ast = toAST(html)
    let bulletFlag = false
    let indent = 0

    const slices: pptxgen.TextProps[] = []
    const parse = (obj: AST[], baseStyleObj: Record<string, string> = {}) => {

      for (const item of obj) {
        const isBlockTag = 'tagName' in item && ['div', 'li', 'p'].includes(item.tagName)

        if (isBlockTag && slices.length) {
          const lastSlice = slices[slices.length - 1]
          if (!lastSlice.options) lastSlice.options = {}
          lastSlice.options.breakLine = true
        }

        const styleObj = { ...baseStyleObj }
        const styleAttr = 'attributes' in item ? item.attributes.find(attr => attr.key === 'style') : null
        if (styleAttr && styleAttr.value) {
          let hasGradient = false
          // DOM serialization quotes family names as &quot;...&quot;. Decode
          // those entities before treating semicolons as CSS separators.
          const styleArr = decodeTextEntities(styleAttr.value).split(';')
          for (const styleItem of styleArr) {
            const match = styleItem.match(/([^:]+):\s*(.+)/)
            if (match) {
              const [key, value] = [match[1].trim(), match[2].trim()]
              if (key && value) {
                if (key === 'background' && value.includes('linear-gradient')) {
                  hasGradient = true
                  const colorMatches = value.match(/#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3}|rgba?\([^)]+\)/g)
                  if (colorMatches && colorMatches.length > 0) {
                    const colors = colorMatches.map(c => tinycolor(c))
                    const avgColor = colors.reduce((acc, c) => {
                      const rgb = c.toRgb()
                      return {
                        r: acc.r + rgb.r / colors.length,
                        g: acc.g + rgb.g / colors.length,
                        b: acc.b + rgb.b / colors.length,
                      }
                    }, { r: 0, g: 0, b: 0 })
                    styleObj['color'] = tinycolor(avgColor).toHexString()
                  }
                }
                else if (hasGradient && (key === 'background-clip' || key === '-webkit-background-clip' || (key === 'color' && value === 'transparent'))) {
                  continue
                }
                else styleObj[key] = value
              }
            }
          }
        }

        if ('tagName' in item) {
          if (item.tagName === 'em') {
            styleObj['font-style'] = 'italic'
          }
          if (item.tagName === 'strong') {
            styleObj['font-weight'] = 'bold'
          }
          if (item.tagName === 'sup') {
            styleObj['vertical-align'] = 'super'
          }
          if (item.tagName === 'sub') {
            styleObj['vertical-align'] = 'sub'
          }
          if (item.tagName === 'a') {
            const attr = item.attributes.find(attr => attr.key === 'href')
            styleObj['href'] = decodeTextEntities(attr?.value || '')
          }
          if (item.tagName === 'ul') {
            styleObj['list-type'] = 'ul'
          }
          if (item.tagName === 'ol') {
            styleObj['list-type'] = 'ol'
          }
          if (item.tagName === 'li') {
            bulletFlag = true
          }
          if (item.tagName === 'p') {
            if ('attributes' in item) {
              const dataIndentAttr = item.attributes.find(attr => attr.key === 'data-indent')
              if (dataIndentAttr && dataIndentAttr.value) indent = +dataIndentAttr.value
            }
          }
        }

        if ('tagName' in item && item.tagName === 'br') {
          slices.push({ text: '', options: { breakLine: true } })
        }
        else if ('content' in item) {
          const text = decodeTextEntities(item.content).replace(/\n/g, '')
          const options: pptxgen.TextPropsOptions = {}

          if (styleObj['font-size']) {
            const size = parseFloat(styleObj['font-size'])
            if (Number.isFinite(size) && size > 0) options.fontSize = size / ratioPx2Pt.value
          }
          if (styleObj['color']) {
            options.color = formatColor(styleObj['color']).color
          }
          if (styleObj['background-color']) {
            options.highlight = formatColor(styleObj['background-color']).color
          }
          if (styleObj['text-decoration-line']) {
            if (styleObj['text-decoration-line'].indexOf('underline') !== -1) {
              options.underline = {
                color: options.color || '#000000',
                style: 'sng',
              }
            }
            if (styleObj['text-decoration-line'].indexOf('line-through') !== -1) {
              options.strike = 'sngStrike'
            }
          }
          if (styleObj['text-decoration']) {
            if (styleObj['text-decoration'].indexOf('underline') !== -1) {
              options.underline = {
                color: options.color || '#000000',
                style: 'sng',
              }
            }
            if (styleObj['text-decoration'].indexOf('line-through') !== -1) {
              options.strike = 'sngStrike'
            }
          }
          if (styleObj['vertical-align']) {
            if (styleObj['vertical-align'] === 'super') options.superscript = true
            if (styleObj['vertical-align'] === 'sub') options.subscript = true
          }
          if (styleObj['text-align']) options.align = styleObj['text-align'] as pptxgen.HAlign
          if (styleObj['font-weight']) options.bold = styleObj['font-weight'] === 'bold' || Number(styleObj['font-weight']) >= 600
          if (styleObj['font-style']) options.italic = styleObj['font-style'] === 'italic'
          if (styleObj['font-family']) options.fontFace = styleObj['font-family']
          if (styleObj['href']) options.hyperlink = { url: styleObj['href'] }

          if (bulletFlag && styleObj['list-type'] === 'ol') {
            options.bullet = { type: 'number', indent: (options.fontSize || defaultFontSize) * 1.25 }
            options.paraSpaceBefore = 0.1
            bulletFlag = false
          }
          if (bulletFlag && styleObj['list-type'] === 'ul') {
            options.bullet = { indent: (options.fontSize || defaultFontSize) * 1.25 }
            options.paraSpaceBefore = 0.1
            bulletFlag = false
          }
          if (indent) {
            options.indentLevel = indent
            indent = 0
          }

          slices.push({ text, options })
        }
        else if ('children' in item) parse(item.children, styleObj)
      }
    }
    parse(ast)
    return slices
  }

  type Points = Array<
    | { x: number; y: number; moveTo?: boolean }
    | { x: number; y: number; curve: { type: 'arc'; hR: number; wR: number; stAng: number; swAng: number } }
    | { x: number; y: number; curve: { type: 'quadratic'; x1: number; y1: number } }
    | { x: number; y: number; curve: { type: 'cubic'; x1: number; y1: number; x2: number; y2: number } }
    | { close: true }
  >

  // 将SVG路径信息格式化为pptxgenjs所需要的格式
  const formatPoints = (points: SvgPoints, scale = { x: 1, y: 1 }): Points => {
    return points.map(point => {
      if (point.close !== undefined) {
        return { close: true }
      }
      else if (point.type === 'M') {
        return {
          x: point.x / ratioPx2Inch.value * scale.x,
          y: point.y / ratioPx2Inch.value * scale.y,
          moveTo: true,
        }
      }
      else if (point.curve) {
        if (point.curve.type === 'cubic') {
          return {
            x: point.x / ratioPx2Inch.value * scale.x,
            y: point.y / ratioPx2Inch.value * scale.y,
            curve: {
              type: 'cubic',
              x1: (point.curve.x1 as number) / ratioPx2Inch.value * scale.x,
              y1: (point.curve.y1 as number) / ratioPx2Inch.value * scale.y,
              x2: (point.curve.x2 as number) / ratioPx2Inch.value * scale.x,
              y2: (point.curve.y2 as number) / ratioPx2Inch.value * scale.y,
            },
          }
        }
        else if (point.curve.type === 'quadratic') {
          return {
            x: point.x / ratioPx2Inch.value * scale.x,
            y: point.y / ratioPx2Inch.value * scale.y,
            curve: {
              type: 'quadratic',
              x1: (point.curve.x1 as number) / ratioPx2Inch.value * scale.x,
              y1: (point.curve.y1 as number) / ratioPx2Inch.value * scale.y,
            },
          }
        }
      }
      return {
        x: point.x / ratioPx2Inch.value * scale.x,
        y: point.y / ratioPx2Inch.value * scale.y,
      }
    })
  }

  // 获取阴影配置
  const getShadowOption = (shadow: PPTElementShadow): pptxgen.ShadowProps => {
    const c = formatColor(shadow.color)
    const { h, v } = shadow

    const direction = (Math.atan2(v, h) * 180 / Math.PI + 360) % 360
    // PptxGenJS rounds directions to integer degrees and treats 0 as 270.
    const angle = Math.min(359, Math.max(1, Math.round(direction)))
    // Its image writer also replaces numeric zero with defaults. These positive
    // values survive that fallback, then round back to zero in the generated XML.
    const zero = 1e-8
    const offset = Math.hypot(h, v) / ratioPx2Pt.value || zero

    return {
      type: 'outer',
      color: c.color.replace('#', ''),
      opacity: c.alpha || zero,
      blur: shadow.blur / ratioPx2Pt.value || zero,
      offset,
      angle,
    }
  }

  const dashTypeMap = {
    'solid': 'solid',
    'dashed': 'dash',
    'dotted': 'sysDot',
  }

  // 获取边框配置
  const getOutlineOption = (outline: PPTElementOutline): pptxgen.ShapeLineProps => {
    const c = formatColor(outline?.color || '#000000')

    return {
      color: c.color,
      transparency: (1 - c.alpha) * 100,
      width: (outline.width || 1) / ratioPx2Pt.value,
      dashType: outline.style ? dashTypeMap[outline.style] as 'solid' | 'dash' | 'sysDot' : 'solid',
    }
  }

  // 判断是否为Base64图片地址
  const isBase64Image = (url: string) => {
    const regex = /^data:image\/[^;]+;base64,/
    return url.match(regex) !== null
  }

  // 判断是否为SVG图片地址
  const isSVGImage = (url: string) => {
    const isSVGBase64 = /^data:image\/svg\+xml;base64,/.test(url)
    const isSVGUrl = /\.svg$/.test(url)
    return isSVGBase64 || isSVGUrl
  }

  // Only native elements are converted. Embedded HTML is deliberately ignored;
  // adding every slide first preserves blank placeholders and slide numbering.
  const buildPPTX = async (_slides: Slide[], masterOverwrite: boolean, ignoreMedia: boolean, pages?: number[]) => {
    if (!ignoreMedia) {
      _slides = JSON.parse(JSON.stringify(_slides)) as Slide[]
      await embedMediaSources({ slides: _slides })
    }
    // Internal relationships refer to positions in the exported subset.
    const destinations = new Map(_slides.map((slide, i) => [slide.id, i + 1]))
    const getLinkOption = (link: PPTElementLink, image = true): pptxgen.HyperlinkProps | null => {
      if (!link.target) return null
      if (link.type === 'web') {
        // PptxGenJS 3.12 escapes text and shape links, but writes the image
        // Target attribute verbatim (including & in a URL query string).
        const url = image ? link.target.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : link.target
        return { url }
      }
      const slide = destinations.get(link.target)
      return link.type === 'slide' && slide ? { slide } : null
    }
    const preparedImages = new Map<PPTImageElement | string, string>()
    for (const [slideIndex, slide] of _slides.entries()) {
      const sources: { source: string; label: string; element?: PPTImageElement }[] = slide.elements.filter((element): element is PPTImageElement => element.type === 'image').map(element => ({ source: element.src, label: element.id, element }))
      for (const element of slide.elements) {
        if (element.type === 'shape' && element.pattern) sources.push({ source: element.pattern, label: element.id })
      }
      if (slide.background?.image?.src) sources.push({ source: slide.background.image.src, label: 'background' })
      for (const { source, label, element } of sources) {
        const key = element || source
        if (preparedImages.has(key)) continue
        try {
          const [start, end] = element?.clip?.range || [[0, 0], [100, 100]]
          const viewport = element ? { width: element.width / ((end[0] - start[0]) / 100), height: element.height / ((end[1] - start[1]) / 100) } : undefined
          if (viewport && (![viewport.width, viewport.height].every(value => Number.isFinite(value) && value > 0))) {
            throw new Error(t('图片裁剪范围无效。'))
          }
          preparedImages.set(key, await preparePptxImageSource(source, viewport))
        }
        catch (error) {
          throw new Error(t('第 {page} 页图片 {label}：{error}', {
            page: pages?.[slideIndex] ?? slideIndex + 1,
            label,
            error: error instanceof Error ? error.message : t('无法读取图片。'),
          }))
        }
      }
    }
    const pptx = new pptxgen()
    setPPTXLayout(pptx)

    if (masterOverwrite) {
      const { color: bgColor, alpha: bgAlpha } = formatColor(theme.value.backgroundColor)
      pptx.defineSlideMaster({
        title: 'PPTIST_MASTER',
        background: { color: bgColor, transparency: (1 - bgAlpha) * 100 },
      })
    }

    for (const slide of _slides) {
      const pptxSlide = pptx.addSlide()

      if (slide.background) {
        const background = slide.background
        if (background.type === 'image' && background.image) {
          const source = preparedImages.get(background.image.src) || background.image.src
          if (isSVGImage(source)) {
            pptxSlide.addImage({
              data: source,
              x: 0,
              y: 0,
              w: viewportSize.value / ratioPx2Inch.value,
              h: viewportSize.value * viewportRatio.value / ratioPx2Inch.value,
            })
          }
          else if (isBase64Image(source)) {
            pptxSlide.background = { data: source }
          }
          else {
            pptxSlide.background = { path: source }
          }
        }
        else if (background.type === 'solid' && background.color) {
          const c = formatColor(background.color)
          pptxSlide.background = { color: c.color, transparency: (1 - c.alpha) * 100 }
        }
        else if (background.type === 'gradient' && background.gradient) {
          const colors = background.gradient.colors
          const color1 = colors[0].color
          const color2 = colors[colors.length - 1].color
          const color = tinycolor.mix(color1, color2).toHexString()
          const c = formatColor(color)
          pptxSlide.background = { color: c.color, transparency: (1 - c.alpha) * 100 }
        }
      }
      if (slide.remark) {
        const doc = new DOMParser().parseFromString(slide.remark, 'text/html')
        const pList = doc.body.querySelectorAll('p')
        const text = []
        for (const p of pList) {
          const textContent = p.textContent
          text.push(textContent || '')
        }
        pptxSlide.addNotes(text.join('\n'))
      }

      if (!slide.elements) continue

      for (const el of slide.elements) {
        if (el.type === 'text') {
          if (el.autoPageNumber?.hidden) continue
          const inlineMathText = await preparePptxInlineMathText(el)
          if (inlineMathText) {
            const options: pptxgen.ImageProps = {
              data: inlineMathText.dataUrl,
              x: inlineMathText.left / ratioPx2Inch.value,
              y: inlineMathText.top / ratioPx2Inch.value,
              w: inlineMathText.width / ratioPx2Inch.value,
              h: inlineMathText.height / ratioPx2Inch.value,
              rotate: inlineMathText.rotate,
            }
            if (el.link) {
              const linkOption = getLinkOption(el.link)
              if (linkOption) options.hyperlink = linkOption
            }
            pptxSlide.addImage(options)
            continue
          }
          const textProps = formatHTML(el.content)
          const inset = el.inset || [10, 10, 10, 10]

          const options: pptxgen.TextPropsOptions = {
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
            fontSize: defaultFontSize / ratioPx2Pt.value,
            fontFace: '微软雅黑',
            color: '#000000',
            valign: el.fixedHeight ? el.vAlign || 'top' : 'top',
            margin: [inset[3], inset[1], inset[2], inset[0]].map(item => item / ratioPx2Pt.value) as [number, number, number, number],
            paraSpaceBefore: 5 / ratioPx2Pt.value,
            lineSpacingMultiple: 1.5 / 1.25,
          }
          if (el.rotate) options.rotate = el.rotate
          if (el.wordSpace) options.charSpacing = el.wordSpace / ratioPx2Pt.value
          if (el.lineHeight) options.lineSpacingMultiple = el.lineHeight / 1.25
          if (el.fill) {
            const c = formatColor(el.fill)
            const opacity = el.opacity === undefined ? 1 : el.opacity
            options.fill = { color: c.color, transparency: (1 - c.alpha * opacity) * 100 }
          }
          if (el.defaultColor) options.color = formatColor(el.defaultColor).color
          if (el.defaultFontName) options.fontFace = el.defaultFontName
          if (el.shadow) options.shadow = getShadowOption(el.shadow)
          if (el.outline?.width) options.line = getOutlineOption(el.outline)
          if (el.opacity !== undefined) options.transparency = (1 - el.opacity) * 100
          if (el.paragraphSpace !== undefined) options.paraSpaceBefore = el.paragraphSpace / ratioPx2Pt.value
          if (el.vertical) options.vert = 'eaVert'
          pptxSlide.addText(await preserveTextLines(textProps, options, ratioPx2Pt.value), options)
        }

        else if (el.type === 'image') {
          const shadowLayer = await preparePptxImageShadow(el)
          if (shadowLayer) {
            pptxSlide.addImage({
              data: shadowLayer.dataUrl,
              x: shadowLayer.left / ratioPx2Inch.value,
              y: shadowLayer.top / ratioPx2Inch.value,
              w: shadowLayer.width / ratioPx2Inch.value,
              h: shadowLayer.height / ratioPx2Inch.value,
              rotate: shadowLayer.rotate,
              flipH: shadowLayer.flipH,
              flipV: shadowLayer.flipV,
            })
          }
          const source = preparedImages.get(el) || el.src
          const options: pptxgen.ImageProps = {
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
          }
          if (isBase64Image(source)) options.data = source
          else options.path = source

          if (el.flipH) options.flipH = el.flipH
          if (el.flipV) options.flipV = el.flipV
          if (el.rotate) options.rotate = el.rotate
          if (el.shadow && !shadowLayer) options.shadow = getShadowOption(el.shadow)
          if (el.link) {
            const linkOption = getLinkOption(el.link)
            if (linkOption) options.hyperlink = linkOption
          }
          if (el.filters?.opacity) options.transparency = 100 - parseInt(el.filters?.opacity)
          if (el.clip) {
            if (el.clip.shape === 'ellipse') options.rounding = true

            const [start, end] = el.clip.range
            const [startX, startY] = start
            const [endX, endY] = end

            // Crop coordinates are percentages of the original image. Only
            // the visible rectangle is in slide pixels, regardless of DPI.
            const w = el.width / ratioPx2Inch.value
            const h = el.height / ratioPx2Inch.value
            const originalW = w * 100 / (endX - startX)
            const originalH = h * 100 / (endY - startY)
            // PptxGenJS treats numbers >= 100 as EMUs. A narrow crop can
            // exceed this threshold even on a ten-inch slide.
            const length = (inches: number) => inches < 100 ? inches : Math.round(inches * 914400)
            options.w = length(originalW)
            options.h = length(originalH)

            options.sizing = {
              type: 'crop',
              x: length(startX / 100 * originalW),
              y: length(startY / 100 * originalH),
              w: length(w), h: length(h),
            }
          }

          pptxSlide.addImage(options)
        }

        else if (el.type === 'shape') {
          if (el.special) {
            const container = document.createElement('div')
            const vm = createVNode(BaseShapeElement, { elementInfo: el }, null)
            render(vm, container)
            const svgRef = container.querySelector('svg')
            const base64SVG = svgRef ? svg2Base64(svgRef) : ''
            render(null, container)

            if (!base64SVG) continue

            const options: pptxgen.ImageProps = {
              data: base64SVG,
              x: el.left / ratioPx2Inch.value,
              y: el.top / ratioPx2Inch.value,
              w: el.width / ratioPx2Inch.value,
              h: el.height / ratioPx2Inch.value,
            }
            if (el.rotate) options.rotate = el.rotate
            if (el.flipH) options.flipH = el.flipH
            if (el.flipV) options.flipV = el.flipV
            if (el.link) {
              const linkOption = getLinkOption(el.link)
              if (linkOption) options.hyperlink = linkOption
            }

            pptxSlide.addImage(options)
          }
          else {
            const scale = {
              x: el.width / el.viewBox[0],
              y: el.height / el.viewBox[1],
            }
            const points = formatPoints(toPoints(el.path), scale)

            let fillColor = formatColor(el.fill)
            if (el.gradient) {
              const colors = el.gradient.colors
              const color1 = colors[0].color
              const color2 = colors[colors.length - 1].color
              const color = tinycolor.mix(color1, color2).toHexString()
              fillColor = formatColor(color)
            }
            if (el.pattern) fillColor = formatColor('#00000000')
            const opacity = el.opacity === undefined ? 1 : el.opacity

            const options: pptxgen.ShapeProps = {
              x: el.left / ratioPx2Inch.value,
              y: el.top / ratioPx2Inch.value,
              w: el.width / ratioPx2Inch.value,
              h: el.height / ratioPx2Inch.value,
              fill: { color: fillColor.color, transparency: (1 - fillColor.alpha * opacity) * 100 },
              points,
            }
            if (el.flipH) options.flipH = el.flipH
            if (el.flipV) options.flipV = el.flipV
            if (el.shadow) options.shadow = getShadowOption(el.shadow)
            if (el.outline?.width) options.line = getOutlineOption(el.outline)
            if (el.rotate) options.rotate = el.rotate
            if (el.link) {
              const linkOption = getLinkOption(el.link, false)
              if (linkOption) options.hyperlink = linkOption
            }

            pptxSlide.addShape('custGeom' as pptxgen.ShapeType, options)
          }
          if (el.text) {
            const inlineMathText = await preparePptxInlineMathText(el)
            if (inlineMathText) {
              const options: pptxgen.ImageProps = {
                data: inlineMathText.dataUrl,
                x: inlineMathText.left / ratioPx2Inch.value,
                y: inlineMathText.top / ratioPx2Inch.value,
                w: inlineMathText.width / ratioPx2Inch.value,
                h: inlineMathText.height / ratioPx2Inch.value,
                rotate: inlineMathText.rotate,
              }
              if (el.link) {
                const linkOption = getLinkOption(el.link)
                if (linkOption) options.hyperlink = linkOption
              }
              pptxSlide.addImage(options)
            }
            else {
              const textProps = formatHTML(el.text.content)
              const inset = el.text.inset || [10, 10, 10, 10]

              const options: pptxgen.TextPropsOptions = {
                x: el.left / ratioPx2Inch.value,
                y: el.top / ratioPx2Inch.value,
                w: el.width / ratioPx2Inch.value,
                h: el.height / ratioPx2Inch.value,
                fontSize: defaultFontSize / ratioPx2Pt.value,
                fontFace: '微软雅黑',
                color: '#000000',
                paraSpaceBefore: (el.text.paragraphSpace ?? 5) / ratioPx2Pt.value,
                lineSpacingMultiple: (el.text.lineHeight || 1.5) / 1.25,
                charSpacing: (el.text.wordSpace || 0) / ratioPx2Pt.value,
                margin: [inset[3], inset[1], inset[2], inset[0]].map(item => item / ratioPx2Pt.value) as [number, number, number, number],
                valign: el.text.align,
              }
              if (el.rotate) options.rotate = el.rotate
              if (el.text.defaultColor) options.color = formatColor(el.text.defaultColor).color
              if (el.text.defaultFontName) options.fontFace = el.text.defaultFontName

              pptxSlide.addText(await preserveTextLines(textProps, options, ratioPx2Pt.value), options)
            }
          }
          if (el.pattern) {
            const source = preparedImages.get(el.pattern) || el.pattern
            const options: pptxgen.ImageProps = {
              x: el.left / ratioPx2Inch.value,
              y: el.top / ratioPx2Inch.value,
              w: el.width / ratioPx2Inch.value,
              h: el.height / ratioPx2Inch.value,
            }
            if (isBase64Image(source)) options.data = source
            else options.path = source

            if (el.flipH) options.flipH = el.flipH
            if (el.flipV) options.flipV = el.flipV
            if (el.rotate) options.rotate = el.rotate
            if (el.link) {
              const linkOption = getLinkOption(el.link)
              if (linkOption) options.hyperlink = linkOption
            }

            pptxSlide.addImage(options)
          }
        }

        else if (el.type === 'line') {
          const path = getLineElementPath(el)
          const points = formatPoints(toPoints(path))
          const { minX, maxX, minY, maxY } = getElementRange(el)
          const c = formatColor(el.color)

          const options: pptxgen.ShapeProps = {
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: (maxX - minX) / ratioPx2Inch.value,
            h: (maxY - minY) / ratioPx2Inch.value,
            line: {
              color: c.color,
              transparency: (1 - c.alpha) * 100,
              width: el.width / ratioPx2Pt.value,
              dashType: dashTypeMap[el.style] as 'solid' | 'dash' | 'sysDot',
              beginArrowType: el.points[0] ? 'arrow' : 'none',
              endArrowType: el.points[1] ? 'arrow' : 'none',
            },
            points,
          }
          if (el.shadow) options.shadow = getShadowOption(el.shadow)

          pptxSlide.addShape('custGeom' as pptxgen.ShapeType, options)
        }

        else if (el.type === 'chart') {
          const chartData = []
          for (let i = 0; i < el.data.series.length; i++) {
            const item = el.data.series[i]
            chartData.push({
              name: t('系列 {number}', { number: i + 1 }),
              labels: el.data.labels,
              values: item,
            })
          }

          let chartColors: string[] = []
          if (el.themeColors.length === 10) chartColors = el.themeColors.map(color => formatColor(color).color)
          else if (el.themeColors.length === 1) chartColors = tinycolor(el.themeColors[0]).analogous(10).map(color => formatColor(color.toHexString()).color)
          else {
            const len = el.themeColors.length
            const supplement = tinycolor(el.themeColors[len - 1]).analogous(10 + 1 - len).map(color => color.toHexString())
            chartColors = [...el.themeColors.slice(0, len - 1), ...supplement].map(color => formatColor(color).color)
          }

          const options: pptxgen.IChartOpts = {
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
            chartColors: (el.chartType === 'pie' || el.chartType === 'ring') ? chartColors : chartColors.slice(0, el.data.series.length),
          }

          const textColor = formatColor(el.textColor || '#000000').color
          options.catAxisLabelColor = textColor
          options.valAxisLabelColor = textColor

          const fontSize = 14 / ratioPx2Pt.value
          options.catAxisLabelFontSize = fontSize
          options.valAxisLabelFontSize = fontSize

          if (el.fill || el.outline) {
            const plotArea: pptxgen.IChartPropsFillLine = {}
            if (el.fill) {
              plotArea.fill = { color: formatColor(el.fill).color }
            }
            if (el.outline) {
              plotArea.border = {
                pt: el.outline.width! / ratioPx2Pt.value,
                color: formatColor(el.outline.color!).color,
              }
            }
            options.plotArea = plotArea
          }

          if ((el.data.series.length > 1 && el.chartType !== 'scatter') || el.chartType === 'pie' || el.chartType === 'ring') {
            options.showLegend = true
            options.legendPos = 'b'
            options.legendColor = textColor
            options.legendFontSize = fontSize
          }

          let type = pptx.ChartType.bar
          if (el.chartType === 'bar') {
            type = pptx.ChartType.bar
            options.barDir = 'col'
            if (el.options?.stack) options.barGrouping = 'stacked'
          }
          else if (el.chartType === 'column') {
            type = pptx.ChartType.bar
            options.barDir = 'bar'
            if (el.options?.stack) options.barGrouping = 'stacked'
          }
          else if (el.chartType === 'line') {
            type = pptx.ChartType.line
            if (el.options?.lineSmooth) options.lineSmooth = true
          }
          else if (el.chartType === 'area') {
            type = pptx.ChartType.area
          }
          else if (el.chartType === 'radar') {
            type = pptx.ChartType.radar
          }
          else if (el.chartType === 'scatter') {
            type = pptx.ChartType.scatter
            options.lineSize = 0
          }
          else if (el.chartType === 'pie') {
            type = pptx.ChartType.pie
          }
          else if (el.chartType === 'ring') {
            type = pptx.ChartType.doughnut
            options.holeSize = 60
          }

          pptxSlide.addChart(type, chartData, options)
        }

        else if (el.type === 'table') {
          const hiddenCells = []
          for (let i = 0; i < el.data.length; i++) {
            const rowData = el.data[i]

            for (let j = 0; j < rowData.length; j++) {
              const cell = rowData[j]
              if (cell.colspan > 1 || cell.rowspan > 1) {
                for (let row = i; row < i + cell.rowspan; row++) {
                  for (let col = row === i ? j + 1 : j; col < j + cell.colspan; col++) hiddenCells.push(`${row}_${col}`)
                }
              }
            }
          }

          const tableData = []

          const theme = el.theme
          let themeColor: FormatColor | null = null
          let subThemeColors: FormatColor[] = []
          if (theme) {
            themeColor = formatColor(theme.color)
            subThemeColors = getTableSubThemeColor(theme.color).map(item => formatColor(item))
          }

          for (let i = 0; i < el.data.length; i++) {
            const row = el.data[i]
            const _row = []

            for (let j = 0; j < row.length; j++) {
              const cell = row[j]
              const cellOptions: pptxgen.TableCellProps = {
                colspan: cell.colspan,
                rowspan: cell.rowspan,
                bold: cell.style?.bold || false,
                italic: cell.style?.em || false,
                underline: { style: cell.style?.underline ? 'sng' : 'none' },
                align: cell.style?.align || 'left',
                valign: 'middle',
                fontFace: pptxFontFace(cell.style?.fontname || '微软雅黑'),
                fontSize: (cell.style?.fontsize ? parseInt(cell.style?.fontsize) : 14) / ratioPx2Pt.value,
              }
              let fillColor: FormatColor | null = null
              if (theme && themeColor) {
                let c: FormatColor
                if (i % 2 === 0) c = subThemeColors[1]
                else c = subThemeColors[0]

                if (theme.rowHeader && i === 0) c = themeColor
                else if (theme.rowFooter && i === el.data.length - 1) c = themeColor
                else if (theme.colHeader && j === 0) c = themeColor
                else if (theme.colFooter && j === row.length - 1) c = themeColor

                fillColor = c
              }
              if (cell.style?.backcolor) fillColor = formatColor(cell.style.backcolor)
              if (fillColor) {
                const { color, alpha } = fillColor
                cellOptions.fill = theme && alpha < 1
                  ? { color: tinycolor.mix('#ffffff', color, alpha * 100).toHexString() }
                  : { color, transparency: (1 - alpha) * 100 }
              }
              if (cell.style?.color) cellOptions.color = formatColor(cell.style.color).color

              if (!hiddenCells.includes(`${i}_${j}`)) {
                _row.push({
                  text: cell.text,
                  options: cellOptions,
                })
              }
            }
            if (_row.length) tableData.push(_row)
          }

          const options: pptxgen.TableProps = {
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
            colW: el.colWidths.map(item => el.width * item / ratioPx2Inch.value),
          }
          if (el.rowHeights?.length && tableData.length === el.data.length) {
            const rowHeights = el.rowHeights
            options.rowH = el.data.map((_, rowIndex) => (rowHeights[rowIndex] || el.cellMinHeight) / ratioPx2Inch.value)
          }
          if (el.theme) options.fill = { color: '#ffffff' }
          if (el.outline.width && el.outline.color) {
            options.border = {
              type: el.outline.style === 'solid' ? 'solid' : 'dash',
              pt: el.outline.width / ratioPx2Pt.value,
              color: formatColor(el.outline.color).color,
            }
          }

          pptxSlide.addTable(tableData, options)
        }

        else if (el.type === 'latex') {
          const container = document.createElement('div')
          const vm = createVNode(BaseLatexElement, { elementInfo: el }, null)
          render(vm, container)
          const svgRef = container.querySelector('svg')
          const base64SVG = svgRef ? svg2Base64(svgRef) : ''
          render(null, container)

          if (!base64SVG) continue

          const options: pptxgen.ImageProps = {
            data: base64SVG,
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
          }
          if (el.rotate) options.rotate = el.rotate
          if (el.link) {
            const linkOption = getLinkOption(el.link)
            if (linkOption) options.hyperlink = linkOption
          }

          pptxSlide.addImage(options)
        }

        else if (!ignoreMedia && (el.type === 'video' || el.type === 'audio')) {
          const options: pptxgen.MediaProps = {
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
            path: el.src,
            type: el.type,
          }
          if (el.type === 'video' && el.poster) options.cover = el.poster

          if (el.src.startsWith('data:')) {
            options.data = el.src
            delete options.path
          }

          const extMatch = el.src.match(/\.([a-zA-Z0-9]+)(?:[\?#]|$)/)
          if (extMatch && extMatch[1]) options.extn = extMatch[1]
          else if (el.ext) options.extn = el.ext
          if (el.type === 'audio') options.extn = getAudioExtension(el.src, el.ext)
          else options.extn = getVideoExtension(el.src, el.ext)

          const videoExts = ['avi', 'mp4', 'm4v', 'mov', 'wmv']
          const audioExts = ['mp3', 'm4a', 'mp4', 'wav', 'wma']
          if (options.extn && [...videoExts, ...audioExts].includes(options.extn)) {
            pptxSlide.addMedia(options)
          }
        }
      }
    }

    return pptx
  }

  // 导出PPTX文件
  const exportPPTX = async (_slides: Slide[], masterOverwrite: boolean, ignoreMedia: boolean, pages?: number[]) => {
    if (exporting.value) return false
    exporting.value = true
    try {
      const pptx = await buildPPTX(_slides, masterOverwrite, ignoreMedia, pages)
      await pptx.writeFile({ fileName: `${title.value}.pptx` })
      return true
    }
    catch (error) {
      message.error(t('PPTX 导出失败：{error}', { error: error instanceof Error ? error.message : t('无法生成文件。') }))
      return false
    }
    finally {
      exporting.value = false
    }
  }

  return {
    exporting,
    exportImage,
    exportImagePPTX,
    exportJSON,
    exportPPTX,
  }
}
