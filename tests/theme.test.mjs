import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
const styleSource = html.match(/<style>([\s\S]*?)<\/style>/)[1]
const demoStyle = html.match(/<style id="demo-theme-tokens">([\s\S]*?)<\/style>/)[1]
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/themes.json', import.meta.url), 'utf8'),
)

const PLUGIN_TONES = {
  light: { ok: '#166534', warn: '#854d0e', green: '#15803d' },
  dark: { ok: '#86efac', warn: '#fbbf24', green: '#22c55e' },
}

function relativeLuminance(hex) {
  const value = hex.replace('#', '')
  const channels = [0, 2, 4]
    .map((index) => parseInt(value.slice(index, index + 2), 16) / 255)
    .map((channel) =>
      channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4),
    )
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function contrastRatio(a, b) {
  const first = relativeLuminance(a)
  const second = relativeLuminance(b)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

function mixHex(foreground, background, alpha) {
  const fg = foreground.replace('#', '')
  const bg = background.replace('#', '')
  let mixed = '#'
  for (const index of [0, 2, 4]) {
    const fgChannel = parseInt(fg.slice(index, index + 2), 16)
    const bgChannel = parseInt(bg.slice(index, index + 2), 16)
    const channel = Math.round(alpha * fgChannel + (1 - alpha) * bgChannel)
    mixed += channel.toString(16).padStart(2, '0')
  }
  return mixed
}

function tokenBlock(source, startText) {
  const start = source.indexOf(startText)
  assert.notEqual(start, -1, `${startText} block exists`)
  const open = source.indexOf('{', start)
  const close = source.indexOf('}', open)
  assert.notEqual(open, -1)
  assert.notEqual(close, -1)
  return source.slice(open + 1, close)
}

function declarations(block) {
  const result = {}
  for (const declaration of block.split(';')) {
    const match = declaration.match(/--([a-z0-9-]+)\s*:\s*([^;]+)$/)
    if (match) result['--' + match[1]] = match[2].trim()
  }
  return result
}

test('every --sf-* definition reads an --orca- token with a fallback except the three plugin tones', () => {
  const light = declarations(tokenBlock(styleSource, ':root'))
  const dark = declarations(tokenBlock(styleSource, 'html.dark'))
  const sfLight = Object.keys(light).filter((name) => name.startsWith('--sf-'))
  const sfDark = Object.keys(dark).filter((name) => name.startsWith('--sf-'))
  assert.ok(sfLight.length >= 20)
  assert.deepEqual(sfDark.sort(), sfLight.sort())
  for (const [themeName, tokens] of [
    ['light', light],
    ['dark', dark],
  ]) {
    for (const name of sfLight) {
      const value = tokens[name]
      if (name === '--sf-ok' || name === '--sf-warn' || name === '--sf-green') {
        assert.equal(value, PLUGIN_TONES[themeName][name.slice(5)], `${name} is the plugin tone`)
        continue
      }
      assert.match(
        value,
        /^var\(--orca-[a-z0-9-]+,\s*.+\)$/,
        `${themeName} ${name} reads an --orca- token with a fallback`,
      )
    }
  }
  assert.doesNotMatch(html, /--sf-mint|--sf-alert/)
  assert.doesNotMatch(html, /var\(--(?:foreground|background|primary|card|border|muted-foreground)\b/)
})

test('no rule colours text with --orca-primary and linked text never uses it', () => {
  const blocks = Array.from(styleSource.matchAll(/([^{}]+)\{([^{}]*)\}/g)).map((match) => ({
    selector: match[1].trim(),
    body: match[2],
  }))
  for (const block of blocks) {
    assert.doesNotMatch(
      block.body,
      /(?:^|[;{\s])color\s*:\s*var\(--(?:sf|orca)-primary(?![a-z-])/,
      `no text uses primary as a colour: ${block.selector}`,
    )
    if (
      !/^(:root|html\.dark)$/.test(block.selector) &&
      /var\(--(?:sf|orca)-primary(?![a-z-])/.test(block.body)
    ) {
      assert.match(block.body, /background\s*:\s*var\(--sf-primary\)/, block.selector)
      assert.match(block.body, /color\s*:\s*var\(--sf-primary-text\)/, block.selector)
    }
  }
  const linkBlock = tokenBlock(styleSource, 'button.link {')
  assert.match(linkBlock, /color:\s*var\(--sf-text\)/)
  assert.match(linkBlock, /text-decoration:\s*none/)
  assert.match(styleSource, /button\.link:hover[\s\S]*?text-decoration:\s*underline/)
})

test('every text and background pair the page uses reaches 4.5 to 1 in all four themes', () => {
  const disabled = tokenBlock(styleSource, 'button:disabled')
  const opacityMatch = disabled.match(/opacity:\s*([0-9.]+)/)
  const opacity = opacityMatch ? Number(opacityMatch[1]) : 1
  assert.ok(opacity > 0 && opacity <= 1)
  assert.match(disabled, /color:\s*var\(--sf-muted\)/)
  assert.match(disabled, /background:\s*var\(--sf-bg\)/)

  for (const theme of fixture.themes) {
    assert.ok(theme.comment && theme.comment.length > 0, `${theme.name} names its source`)
    const tokens = theme.tokens
    const dark = theme.name.endsWith('dark')
    const style = dark ? 'html.dark' : ':root'
    const sf = declarations(tokenBlock(styleSource, style))
    const pairs = []

    function resolved(name) {
      const value = sf[name]
      if (value.startsWith('#')) return value
      const match = value.match(/^var\((--orca-[a-z0-9-]+),\s*(#[0-9a-fA-F]{6})\)$/)
      assert.ok(match, `${theme.name} resolves ${name}`)
      return tokens[match[1]] || match[2]
    }

    const bg = resolved('--sf-bg')
    const text = resolved('--sf-text')
    const muted = resolved('--sf-muted')
    const card = resolved('--sf-card')
    const cardText = resolved('--sf-card-text')
    const cardMuted = resolved('--sf-card-muted')
    const hover = resolved('--sf-hover')
    const hoverText = resolved('--sf-hover-text')
    const primary = resolved('--sf-primary')
    const primaryText = resolved('--sf-primary-text')
    const danger = resolved('--sf-danger')
    const ok = resolved('--sf-ok')
    const warn = resolved('--sf-warn')

    assert.equal(bg, tokens['--orca-background'], `${theme.name} background token`)
    assert.equal(text, tokens['--orca-foreground'], `${theme.name} foreground token`)
    assert.equal(muted, tokens['--orca-muted-foreground'], `${theme.name} muted token`)
    assert.equal(card, tokens['--orca-card'], `${theme.name} card token`)
    if (dark) {
      assert.equal(cardMuted, muted, `${theme.name} card muted uses the muted token in dark themes`)
    } else {
      assert.equal(cardMuted, cardText, `${theme.name} card muted falls back to card text in light themes`)
    }
    assert.equal(hover, tokens['--orca-accent'], `${theme.name} hover token`)
    assert.equal(danger, tokens['--orca-destructive'], `${theme.name} danger token`)

    function pair(label, foreground, background) {
      pairs.push({ label, foreground, background })
    }

    pair('body text', text, bg)
    pair('card text', cardText, card)
    pair('links on the canvas', text, bg)
    pair('links on a card', text, card)
    pair('card muted text on a card', cardMuted, card)
    pair('question muted text on a card', cardMuted, card)
    pair('question waiting time on a card', cardMuted, card)
    pair('card muted text on a hover or selected card', cardMuted, hover)
    pair('muted text', muted, bg)
    pair('hover and selected row text', hoverText, hover)
    pair('hover row link', text, hover)
    pair('primary button', primaryText, primary)
    pair('success tone on the canvas', ok, bg)
    pair('success tone on a card', ok, card)
    pair('success tone on a hover row', ok, hover)
    pair('warning tone on the canvas', warn, bg)
    pair('warning tone on a card', warn, card)
    pair('warning tone on a hover row', warn, hover)
    pair('danger tone on the canvas', danger, bg)
    pair('danger tone on a card', danger, card)
    pair('danger tone on a hover row', danger, hover)
    pair('badge text', hoverText, hover)
    pair('out of date muted row', muted, bg)
    pair('out of date row on hover', hoverText, hover)
    pair('session title on the page', text, bg)
    pair('sessions muted message on the page', muted, bg)
    pair('session facts on a session card', cardText, card)
    pair('session muted note on a session card', cardMuted, card)
    pair('session warning message on a session card', warn, card)
    pair('session open button text', text, card)
    pair('session open button hover text', hoverText, hover)
    pair('review title on the page', text, bg)
    pair('review muted message on the page', muted, bg)
    pair('review verdict line on the page', text, bg)
    pair('review entry text on a review card', cardText, card)
    pair('review entry muted note on a review card', cardMuted, card)
    pair('review success word on the page', ok, bg)
    pair('review warning word on the page', warn, bg)
    pair('review danger word on the page', danger, bg)
    pair('review moved on warning on the page', warn, bg)
    pair('review title on the page', text, bg)
    pair('review muted message on the page', muted, bg)
    pair('review verdict line on the page', text, bg)
    pair('review entry text on a review card', cardText, card)
    pair('review entry muted note on a review card', cardMuted, card)
    pair('review success word on the page', ok, bg)
    pair('review warning word on the page', warn, bg)
    pair('review danger word on the page', danger, bg)
    pair('review moved on warning on the page', warn, bg)
    pair('step word Done on the page', ok, bg)
    pair('step word Now on the page', warn, bg)
    pair('step word To come on the page', muted, bg)
    pair('step word Not known on the page', muted, bg)
    pair('check word Pass on the page', ok, bg)
    pair('check word Fail on the page', danger, bg)
    pair('check word Pending on the page', warn, bg)
    pair('settings sentence on the page', text, bg)
    const disabledForeground = mixHex(muted, bg, opacity)
    const disabledBackground = mixHex(bg, bg, opacity)
    pair('disabled button', disabledForeground, disabledBackground)

    for (const item of pairs) {
      const ratio = contrastRatio(item.foreground, item.background)
      assert.ok(
        ratio >= 4.5,
        `${theme.name} ${item.label} (${item.foreground} on ${item.background}) is ${ratio.toFixed(2)} to 1`,
      )
    }
  }
})

test('focus outlines and card hover borders reach at least 3 to 1 against all four fills in all four themes', () => {
  const focusBlock = tokenBlock(styleSource, 'button:focus-visible')
  assert.match(focusBlock, /outline:\s*2px solid var\(--sf-text\)/)
  assert.doesNotMatch(focusBlock, /--sf-ring/)
  const hoverSelectedBlock = styleSource.match(
    /\.card:hover,\s*\.card\.selected\s*\{([^}]*)\}/s,
  )
  assert.ok(hoverSelectedBlock, 'hover and selected card rule is present')
  assert.match(hoverSelectedBlock[1], /border-color:\s*var\(--sf-hover-text\)/)
  assert.doesNotMatch(hoverSelectedBlock[1], /--sf-ring/)

  for (const theme of fixture.themes) {
    const dark = theme.name.endsWith('dark')
    const style = dark ? 'html.dark' : ':root'
    const sf = declarations(tokenBlock(styleSource, style))
    function hexFor(name) {
      const value = sf[name]
      if (value.startsWith('#')) return value
      const match = value.match(/^var\((--orca-[a-z0-9-]+),\s*(#[0-9a-fA-F]{6})\)$/)
      assert.ok(match, `${theme.name} resolves ${name}`)
      return theme.tokens[match[1]] || match[2]
    }
    const fills = [
      ['page', hexFor('--sf-bg')],
      ['card', hexFor('--sf-card')],
      ['hover', hexFor('--sf-hover')],
      ['selected', hexFor('--sf-hover')],
    ]
    for (const [fillLabel, fill] of fills) {
      const focusRatio = contrastRatio(hexFor('--sf-text'), fill)
      assert.ok(
        focusRatio >= 3,
        `${theme.name} focus outline (--sf-text) on the ${fillLabel} fill is ${focusRatio.toFixed(2)} to 1`,
      )
      const borderRatio = contrastRatio(hexFor('--sf-hover-text'), fill)
      assert.ok(
        borderRatio >= 3,
        `${theme.name} card hover border (--sf-hover-text) on the ${fillLabel} fill is ${borderRatio.toFixed(2)} to 1`,
      )
    }
  }
})

function definedSfTokens(pageHtml) {
  const names = new Set()
  for (const block of pageHtml.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
    const css = block[1].replace(/\/\*[\s\S]*?\*\//g, '')
    for (const match of css.matchAll(/(?:^|[{};])\s*(--sf-[\w-]+)\s*:/g)) {
      names.add(match[1])
    }
  }
  return Array.from(names)
}

function assertNoUnusedSfTokens(pageHtml) {
  const pageStyle = pageHtml.match(/<style>([\s\S]*?)<\/style>/)[1]
  // --sf-mono is the reserved monospace family; it stays defined even though no rule reads it yet.
  const allowedUnused = ['--sf-mono']
  const light = declarations(tokenBlock(pageStyle, ':root'))
  const dark = declarations(tokenBlock(pageStyle, 'html.dark'))
  const sfLight = Object.keys(light).filter((name) => name.startsWith('--sf-'))
  const sfDark = Object.keys(dark).filter((name) => name.startsWith('--sf-'))
  assert.deepEqual(sfDark.sort(), sfLight.sort())
  assert.doesNotMatch(pageStyle, /--sf-ring/)
  const readablePage = pageHtml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const isRead = (name) =>
    readablePage.includes(`var(${name})`) || readablePage.includes(`var(${name},`)
  for (const name of definedSfTokens(pageHtml)) {
    if (allowedUnused.includes(name)) continue
    assert.ok(isRead(name), `${name} is defined but never read`)
  }
  for (const name of allowedUnused) {
    assert.ok(sfLight.includes(name), `${name} is still defined in :root`)
    assert.ok(!isRead(name), `${name} is no longer unused, remove it from the allow-list`)
  }
}

test('the panel defines no unused --sf-* token except the documented --sf-mono family', () => {
  assertNoUnusedSfTokens(html)
})

test('the unused token check catches a digit token defined in both themes and never read', () => {
  const pageHtml = `<style>
  :root { --sf-mono: var(--orca-font-mono, monospace); --sf-text: var(--orca-foreground, #000); --sf-space-2: 8px; }
  html.dark { --sf-mono: var(--orca-font-mono, monospace); --sf-text: var(--orca-foreground, #fff); --sf-space-2: 8px; }
</style>
<p style="color: var(--sf-text)">x</p>`
  assert.throws(
    () => assertNoUnusedSfTokens(pageHtml),
    /--sf-space-2 is defined but never read/,
  )
})

function unusedTokenPage(extraStyle) {
  return `<style>
  :root { --sf-mono: var(--orca-font-mono, monospace); --sf-text: var(--orca-foreground, #000); }
  html.dark { --sf-mono: var(--orca-font-mono, monospace); --sf-text: var(--orca-foreground, #fff); }
  ${extraStyle}
</style>
<p style="color: var(--sf-text)">x</p>`
}

test('the unused token check catches a token defined outside the theme blocks and never read', () => {
  for (const extraStyle of [
    'body { --sf-gap: 4px }',
    '@media (min-width: 1px) { body { --sf-gap: 4px } }',
    'body { /* gap */ --sf-gap: 4px }',
    'body { --sf-gap: 4px } /* var(--sf-gap) */',
  ]) {
    assert.throws(
      () => assertNoUnusedSfTokens(unusedTokenPage(extraStyle)),
      /--sf-gap is defined but never read/,
      extraStyle,
    )
  }
  const secondBlock = `<style>
  :root { --sf-mono: var(--orca-font-mono, monospace); --sf-text: var(--orca-foreground, #000); }
  html.dark { --sf-mono: var(--orca-font-mono, monospace); --sf-text: var(--orca-foreground, #fff); }
</style>
<style id="extra-tokens">body { --sf-gap: 4px }</style>
<p style="color: var(--sf-text)">x</p>`
  assert.throws(
    () => assertNoUnusedSfTokens(secondBlock),
    /--sf-gap is defined but never read/,
  )
})

test('the unused token check accepts a token defined outside the theme blocks when it is read', () => {
  assert.doesNotThrow(() =>
    assertNoUnusedSfTokens(unusedTokenPage('body { --sf-gap: 4px; gap: var(--sf-gap) }')),
  )
  assert.doesNotThrow(() =>
    assertNoUnusedSfTokens(unusedTokenPage('body { /* --sf-gap: 4px; */ }')),
  )
})

function splitSelectorList(text) {
  const parts = []
  let depth = 0
  let current = ''
  for (const char of text) {
    if (char === '(' || char === '[') depth += 1
    if (char === ')' || char === ']') depth -= 1
    if (char === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

function parseRules(source) {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = []
  let index = 0
  function parseList() {
    while (index < css.length) {
      while (index < css.length && /\s/.test(css[index])) index += 1
      if (index >= css.length) return
      if (css[index] === '}') {
        index += 1
        return
      }
      const start = index
      while (index < css.length && css[index] !== '{' && css[index] !== '}') index += 1
      if (css[index] !== '{') {
        index += 1
        continue
      }
      const prelude = css.slice(start, index).trim()
      index += 1
      if (prelude.startsWith('@')) {
        parseList()
        continue
      }
      const bodyStart = index
      while (index < css.length && css[index] !== '}') index += 1
      const body = css.slice(bodyStart, index)
      index += 1
      for (const selector of splitSelectorList(prelude)) {
        rules.push({ selector, body, order: rules.length })
      }
    }
  }
  parseList()
  return rules
}

function tokenizeSelector(selector) {
  const tokens = []
  let index = 0
  let sawSpace = false
  while (index < selector.length) {
    const char = selector[index]
    if (/\s/.test(char)) {
      sawSpace = true
      index += 1
      continue
    }
    if (char === '>') {
      tokens.push('>')
      sawSpace = false
      index += 1
      continue
    }
    if (tokens.length > 0 && sawSpace && tokens[tokens.length - 1] !== '>') {
      tokens.push(' ')
    }
    const start = index
    let depth = 0
    while (index < selector.length) {
      const next = selector[index]
      if (next === '(' || next === '[') depth += 1
      if (next === ')' || next === ']') depth -= 1
      if (depth === 0 && (/\s/.test(next) || next === '>')) break
      index += 1
    }
    tokens.push(selector.slice(start, index).trim())
    sawSpace = false
  }
  return tokens
}

function compileSelector(selector) {
  const tokens = tokenizeSelector(selector)
  const compounds = []
  const combinators = []
  let pending = null
  for (const token of tokens) {
    if (token === '>' || token === ' ') {
      pending = token
      continue
    }
    if (compounds.length > 0) combinators.push(pending || ' ')
    compounds.push(token)
    pending = null
  }
  return { compounds, combinators }
}

function readIdentifier(text, start) {
  let index = start
  while (index < text.length && /[A-Za-z0-9_-]/.test(text[index])) index += 1
  return { name: text.slice(start, index), next: index }
}

function matchingParen(text, openIndex) {
  let depth = 0
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1
    if (text[index] === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function matchesCompound(compound, element) {
  let index = 0
  while (index < compound.length) {
    const char = compound[index]
    if (char === '*') {
      index += 1
      continue
    }
    if (char === '.') {
      const identifier = readIdentifier(compound, index + 1)
      if (!identifier.name || !element.classes.has(identifier.name)) return false
      index = identifier.next
      continue
    }
    if (char === '#') {
      const identifier = readIdentifier(compound, index + 1)
      if (!identifier.name || element.id !== identifier.name) return false
      index = identifier.next
      continue
    }
    if (char === '[') {
      const close = compound.indexOf(']', index)
      if (close === -1) return false
      const content = compound.slice(index + 1, close)
      const match = content.match(/^([\w-]+)(?:=(?:'([^']*)'|"([^"]*)"|([^\]]*)))?$/)
      if (!match) return false
      const name = match[1]
      const expected = match[2] ?? match[3] ?? match[4]
      if (!Object.prototype.hasOwnProperty.call(element.attrs, name)) return false
      if (expected !== undefined && element.attrs[name] !== expected) return false
      index = close + 1
      continue
    }
    if (char === ':') {
      if (compound[index + 1] === ':') return false
      const identifier = readIdentifier(compound, index + 1)
      if (!identifier.name) return false
      index = identifier.next
      let args = null
      if (compound[index] === '(') {
        const close = matchingParen(compound, index)
        if (close === -1) return false
        args = compound.slice(index + 1, close)
        index = close + 1
      }
      if (identifier.name === 'not') {
        if (args === null) return false
        for (const part of splitSelectorList(args)) {
          if (matchesCompound(part, element)) return false
        }
        continue
      }
      if (identifier.name === 'hover' || identifier.name === 'focus' || identifier.name === 'focus-visible' || identifier.name === 'disabled') {
        if (!element.states.has(identifier.name)) return false
        continue
      }
      return false
    }
    if (/[A-Za-z]/.test(char)) {
      const identifier = readIdentifier(compound, index)
      if (element.tag.toLowerCase() !== identifier.name.toLowerCase()) return false
      index = identifier.next
      continue
    }
    return false
  }
  return true
}

function selectorSpecificity(selector) {
  const result = [0, 0, 0]
  for (const compound of compileSelector(selector).compounds) {
    let index = 0
    while (index < compound.length) {
      const char = compound[index]
      if (char === '*') {
        index += 1
        continue
      }
      if (char === '.') {
        const identifier = readIdentifier(compound, index + 1)
        result[1] += 1
        index = identifier.next
        continue
      }
      if (char === '#') {
        const identifier = readIdentifier(compound, index + 1)
        result[0] += 1
        index = identifier.next
        continue
      }
      if (char === '[') {
        const close = compound.indexOf(']', index)
        result[1] += 1
        index = close === -1 ? compound.length : close + 1
        continue
      }
      if (char === ':') {
        if (compound[index + 1] === ':') {
          result[2] += 1
          const identifier = readIdentifier(compound, index + 2)
          index = identifier.next
          if (compound[index] === '(') {
            const close = matchingParen(compound, index)
            index = close === -1 ? compound.length : close + 1
          }
          continue
        }
        const identifier = readIdentifier(compound, index + 1)
        index = identifier.next
        let args = null
        if (compound[index] === '(') {
          const close = matchingParen(compound, index)
          args = close === -1 ? '' : compound.slice(index + 1, close)
          index = close === -1 ? compound.length : close + 1
        }
        if (identifier.name === 'not') {
          if (args) {
            let best = [0, 0, 0]
            for (const part of splitSelectorList(args)) {
              const inner = selectorSpecificity(part)
              if (inner.join(',') > best.join(',')) best = inner
            }
            result[0] += best[0]
            result[1] += best[1]
            result[2] += best[2]
          }
        } else {
          result[1] += 1
        }
        continue
      }
      if (/[A-Za-z]/.test(char)) {
        const identifier = readIdentifier(compound, index)
        result[2] += 1
        index = identifier.next
        continue
      }
      index += 1
    }
  }
  return result
}

function propertyDeclarations(body) {
  const result = {}
  for (const part of body.split(';')) {
    const colon = part.indexOf(':')
    if (colon === -1) continue
    const property = part.slice(0, colon).trim().toLowerCase()
    const value = part.slice(colon + 1).trim()
    if (property === 'color') result.color = value
    else if (property === 'background' || property === 'background-color') result.background = value
    else if (property === 'border') {
      const styleMatch = value.match(/\b(solid|dashed|dotted|double|none)\b/)
      if (styleMatch) result['border-style'] = styleMatch[1]
      const colorMatch = value.match(/var\(--[a-z-]+\)|#[0-9a-fA-F]{3,8}/)
      if (colorMatch) result['border-color'] = colorMatch[0]
    } else if (property === 'border-color') result['border-color'] = value
    else if (property === 'border-style') result['border-style'] = value
    else if (property === 'box-shadow') result['box-shadow'] = value
    else if (property === 'transform') result.transform = value
    else if (property === 'transition') result.transition = value
  }
  return result
}

const compiledStyleRules = parseRules(styleSource).map((rule) => ({
  ...compileSelector(rule.selector),
  declarations: propertyDeclarations(rule.body),
  specificity: selectorSpecificity(rule.selector),
  order: rule.order,
}))

function matchesCompiledSelector(rule, element) {
  function matchFrom(index, node) {
    if (!node) return false
    if (!matchesCompound(rule.compounds[index], node)) return false
    if (index === 0) return true
    const combinator = rule.combinators[index - 1]
    if (combinator === '>') return matchFrom(index - 1, node.parent)
    let parent = node.parent
    while (parent) {
      if (matchFrom(index - 1, parent)) return true
      parent = parent.parent
    }
    return false
  }
  return matchFrom(rule.compounds.length - 1, element)
}

function compareCascade(a, b) {
  for (let index = 0; index < 3; index += 1) {
    if (a.specificity[index] !== b.specificity[index]) {
      return a.specificity[index] - b.specificity[index]
    }
  }
  return a.order - b.order
}

function computedStyle(element) {
  const matched = []
  for (const rule of compiledStyleRules) {
    if (!matchesCompiledSelector(rule, element)) continue
    for (const [property, value] of Object.entries(rule.declarations)) {
      matched.push({ property, value, specificity: rule.specificity, order: rule.order })
    }
  }
  matched.sort(compareCascade)
  let color = null
  let background = null
  let borderColor = null
  let borderStyle = null
  let boxShadow = null
  let transform = null
  let transition = null
  for (const declaration of matched) {
    if (declaration.property === 'color') color = declaration.value
    else if (declaration.property === 'background') background = declaration.value
    else if (declaration.property === 'border-color') borderColor = declaration.value
    else if (declaration.property === 'border-style') borderStyle = declaration.value
    else if (declaration.property === 'box-shadow') boxShadow = declaration.value
    else if (declaration.property === 'transform') transform = declaration.value
    else if (declaration.property === 'transition') transition = declaration.value
  }
  let computedColor = color
  if (!computedColor || computedColor === 'inherit') {
    computedColor = element.parent ? computedStyle(element.parent).color : 'var(--sf-text)'
  }
  let computedBackground
  if (background && background !== 'transparent' && background !== 'none') {
    computedBackground = background
  } else if (element.parent) {
    computedBackground = computedStyle(element.parent).background
  } else {
    computedBackground = 'var(--sf-bg)'
  }
  return {
    color: computedColor,
    background: computedBackground,
    borderColor: borderColor || 'none',
    borderStyle: borderStyle || 'none',
    boxShadow: boxShadow || 'none',
    transform: transform || 'none',
    transition: transition || 'none',
  }
}

function scenarioElements() {
  const scenarios = []
  function node(tag, classes, parent, options = {}) {
    return {
      tag: tag.toUpperCase(),
      classes: new Set(classes),
      states: new Set(options.states || []),
      attrs: options.attrs || {},
      parent: parent || null,
    }
  }
  function add(label, element) {
    scenarios.push({ label, element })
  }

  for (const stale of [false, true]) {
    const prefix = stale ? 'stale-card ' : ''
    const body = node('body', stale ? ['stale-data'] : [], null)
    const header = node('header', [], body)
    add(`${prefix}heading`, node('h1', [], header))
    add(`${prefix}last updated`, node('p', ['last-updated'], header))
    add(`${prefix}status reading`, node('p', ['status'], header))
    add(`${prefix}status ok`, node('p', ['status'], header, { attrs: { 'data-state': 'ok' } }))
    add(`${prefix}status warning`, node('p', ['status'], header, { attrs: { 'data-state': 'warning' } }))
    add(`${prefix}status error`, node('p', ['status'], header, { attrs: { 'data-state': 'error' } }))

    const banner = node('div', ['banner'], body)
    add(`${prefix}banner`, node('p', [], banner))
    const staleNotice = node('div', ['notice', 'notice-stale', 'stale'], body)
    add(`${prefix}stale notice`, node('p', [], staleNotice))
    const offNotice = node('div', ['notice', 'notice-off'], body)
    add(`${prefix}off notice`, node('p', [], offNotice))
    const unknownNotice = node('div', ['notice', 'notice-unknown'], body)
    add(`${prefix}unknown notice`, node('p', [], unknownNotice))
    const neutralNotice = node('div', ['notice', 'notice-neutral'], body)
    add(`${prefix}neutral notice`, node('p', [], neutralNotice))
    const notInstalled = node('div', ['notice', 'notice-not-installed'], body)
    add(`${prefix}not installed notice`, node('p', [], notInstalled))

    const filterRow = node('div', ['filter-row'], body)
    add(`${prefix}filter label`, node('label', [], filterRow))
    add(`${prefix}repository select`, node('select', [], filterRow))

    const backButton = node('button', ['back-button'], body)
    add(`${prefix}quiet button`, backButton)
    add(`${prefix}quiet button hover`, node('button', ['back-button'], body, { states: ['hover'] }))
    add(`${prefix}primary button`, node('button', ['primary-button'], body))
    add(`${prefix}primary button hover`, node('button', ['primary-button'], body, { states: ['hover'] }))
    add(`${prefix}disabled button`, node('button', ['primary-button'], body, { states: ['disabled'] }))
    add(`${prefix}disabled button hover`, node('button', ['primary-button'], body, { states: ['disabled', 'hover'] }))
    add(
      `${prefix}aria-disabled button`,
      node('button', ['primary-button'], body, { attrs: { 'aria-disabled': 'true' } }),
    )
    add(
      `${prefix}aria-disabled button hover`,
      node('button', ['primary-button'], body, {
        states: ['hover'],
        attrs: { 'aria-disabled': 'true' },
      }),
    )
    add(`${prefix}link on canvas`, node('button', ['link'], body))
    add(`${prefix}link on canvas hover`, node('button', ['link'], body, { states: ['hover'] }))

    const nav = node('nav', stale ? ['line', 'muted'] : ['line'], body)
    const stepList = node('ol', ['steps'], nav)
    for (const hover of [false, true]) {
      const step = node('li', ['step', 'step-active'], stepList, { states: hover ? ['hover'] : [] })
      const label = `${prefix}step${hover ? ' hover' : ''} `
      add(`${label}box`, step)
      add(`${label}name`, node('span', ['step-name'], step))
      add(`${label}count`, node('span', ['step-count'], step))
      add(`${label}keys`, node('span', ['step-keys'], step))
    }

    const groupSection = node('section', ['group'], body)
    const headingRow = node('div', ['group-heading-row'], groupSection)
    add(`${prefix}group heading`, node('h2', ['group-heading'], headingRow))
    add(`${prefix}owner group heading`, node('h2', ['group-heading', 'tone-owner'], headingRow))
    add(`${prefix}alert group heading`, node('h2', ['group-heading', 'tone-alert'], headingRow))
    add(`${prefix}count badge`, node('span', ['count-badge'], headingRow))
    const detailsElement = node('details', ['group'], groupSection)
    add(`${prefix}done summary`, node('summary', [], detailsElement))
    add(`${prefix}filter note`, node('p', ['muted', 'small', 'filter-note'], groupSection))

    const mergeSection = node('section', ['merge-line'], body)
    add(`${prefix}merge line heading`, node('h2', ['group-heading'], mergeSection))
    add(`${prefix}merge line repo heading`, node('h3', ['merge-line-repo'], mergeSection))
    add(`${prefix}merge line note`, node('p', ['muted', 'small', 'merge-line-note'], mergeSection))
    add(`${prefix}merge line message`, node('p', ['merge-line-message', 'muted'], mergeSection))
    add(
      `${prefix}merge line unknown message`,
      node('p', ['merge-line-message', 'merge-line-unknown'], mergeSection),
    )
    add(`${prefix}merge line place`, node('span', ['place'], mergeSection))
    add(`${prefix}merge line waiting`, node('p', ['waiting'], mergeSection))

    const tickets = node('ul', stale ? ['tickets', 'muted'] : ['tickets'], body)
    for (const state of ['normal', 'hover', 'selected']) {
      const hover = state === 'hover'
      const selected = state === 'selected'
      const card = node('li', selected ? ['card', 'card-working', 'selected'] : ['card', 'card-working'], tickets, {
        states: hover ? ['hover'] : [],
      })
      const stateLabel = `${prefix}card ${state} `
      const top = node('div', ['card-top'], card)
      add(`${stateLabel}top`, top)
      add(`${stateLabel}title`, node('button', ['title'], card))
      add(`${stateLabel}muted title`, node('button', ['title', 'muted'], card))
      add(`${stateLabel}key link`, node('button', ['link'], top))
      add(`${stateLabel}fallback muted link`, node('span', ['muted'], top))
      add(`${stateLabel}meta`, node('p', ['meta'], top))
      add(`${stateLabel}default word`, node('span', ['status-word'], top))
      add(`${stateLabel}owner word`, node('span', ['status-word', 'tone-owner'], top))
      add(`${stateLabel}alert word`, node('span', ['status-word', 'tone-alert'], top))
      add(`${stateLabel}role line`, node('p', ['role-line'], top))
      add(`${stateLabel}merge line place`, node('span', ['place'], top))
      add(`${stateLabel}merge line waiting`, node('p', ['waiting'], top))
      add(`${stateLabel}merge line repo`, node('h3', ['merge-line-repo'], card))
      add(`${stateLabel}merge line message`, node('p', ['merge-line-message', 'muted'], card))
      add(
        `${stateLabel}merge line unknown message`,
        node('p', ['merge-line-message', 'merge-line-unknown'], card),
      )
      add(`${stateLabel}merge line column note`, node('p', ['column-note', 'muted', 'small'], card))
      add(
        `${stateLabel}merge line column unknown`,
        node('p', ['column-note', 'merge-line-unknown'], card),
      )
    }

    const content = node('main', [], body)
    const panelBoard = node('div', ['panel-board'], content)
    const details = node('div', ['details'], content)
    add(`${prefix}details meta`, node('p', ['details-meta'], details))
    add(`${prefix}details title`, node('h2', ['details-title'], details))
    add(`${prefix}details muted title`, node('h2', ['details-title', 'muted'], details))
    const ownerBox = node('div', ['owner-box', 'needs-owner'], details)
    add(`${prefix}owner action`, node('p', ['owner-action'], ownerBox))
    add(`${prefix}owner box fallback muted link`, node('span', ['muted'], ownerBox))
    add(`${prefix}owner box link`, node('button', ['link'], ownerBox))
    add(`${prefix}role label`, node('span', ['role-label'], details))
    add(`${prefix}role time`, node('span', ['role-time'], details))
    add(`${prefix}earlier total`, node('p', ['earlier-total'], details))
    add(`${prefix}role note`, node('p', ['muted', 'small', 'role-note'], details))
    add(`${prefix}workspace line`, node('p', [], details))
    const detailsQuestions = node('section', ['details-questions'], details)
    add(`${prefix}details question text`, node('p', ['question-text', 'muted'], detailsQuestions))
    add(
      `${prefix}details question waiting`,
      node('span', ['waiting', 'question-waiting'], detailsQuestions),
    )
    add(
      `${prefix}details question fallback`,
      node('p', ['question-fallback', 'muted', 'small'], detailsQuestions),
    )
    const board = node('div', ['board'], panelBoard)
    const boardColumn = node('section', ['board-column', 'board-column-planning'], board)
    add(`${prefix}board column heading`, node('h2', ['column-heading'], boardColumn, {
      attrs: { tabindex: '-1', 'data-focus-heading': '', 'data-focus-id': 'column-heading|planning' },
    }))
    add(`${prefix}panel board group heading`, node('h2', ['group-heading'], panelBoard, {
      attrs: { tabindex: '-1', 'data-focus-heading': '', 'data-focus-id': 'group-heading|working' },
    }))
    add(`${prefix}board column count badge`, node('span', ['count-badge'], boardColumn))
    add(`${prefix}board column empty text`, node('p', ['column-empty', 'muted', 'small'], boardColumn))
    add(`${prefix}board column note`, node('p', ['column-note', 'muted', 'small'], boardColumn))
    add(
      `${prefix}board column unknown note`,
      node('p', ['column-note', 'merge-line-unknown'], boardColumn),
    )
    const boardTickets = node('ul', stale ? ['tickets', 'muted'] : ['tickets'], boardColumn)
    const boardCard = node('li', ['card', 'card-working'], boardTickets)
    const boardTop = node('div', ['card-top'], boardCard)
    add(`${prefix}board card inside column title`, node('button', ['title'], boardCard))
    add(`${prefix}board card inside column meta`, node('p', ['meta'], boardTop))
    add(`${prefix}board card inside column word`, node('span', ['status-word'], boardTop))
    add(`${prefix}board card inside column place`, node('span', ['place'], boardTop))
    add(`${prefix}board card inside column waiting`, node('p', ['waiting'], boardTop))

    const stateMessage = node('div', ['state-message'], content)
    add(`${prefix}state message`, node('p', [], stateMessage))
    add(`${prefix}state message muted`, node('p', ['muted', 'small'], stateMessage))
    add(`${prefix}footer note`, node('p', ['muted', 'small', 'footer'], content))
    add(`${prefix}wide tab message`, node('p', ['wide-tab-message'], content))
    add(
      `${prefix}wide tab error`,
      node('p', ['wide-tab-message'], content, { attrs: { 'data-state': 'error' } }),
    )
  }
  return scenarios
}

const derivedScenarios = scenarioElements()

test('contrast pairs derived from the page styles cover muted text on card, hover, selected and out of date fills', () => {
  assert.ok(derivedScenarios.length >= 100, 'derived scenarios cover the page states')
  for (const theme of fixture.themes) {
    const dark = theme.name.endsWith('dark')
    const style = dark ? 'html.dark' : ':root'
    const sf = declarations(tokenBlock(styleSource, style))
    function hexFor(name) {
      const value = sf[name]
      if (value.startsWith('#')) return value
      const match = value.match(/^var\((--orca-[a-z0-9-]+),\s*(#[0-9a-fA-F]{6})\)$/)
      assert.ok(match, `${theme.name} resolves ${name}`)
      return theme.tokens[match[1]] || match[2]
    }
    function resolveRaw(raw, label) {
      const match = raw.match(/^var\((--sf-[a-z-]+)\)$/)
      assert.ok(match, `${theme.name} ${label} resolves ${raw}`)
      return hexFor(match[1])
    }
    for (const scenario of derivedScenarios) {
      const styleValues = computedStyle(scenario.element)
      if (styleValues.color === 'var(--sf-muted)') {
        assert.equal(
          styleValues.background,
          'var(--sf-bg)',
          `${theme.name} ${scenario.label} puts muted text on ${styleValues.background}`,
        )
      }
      const ratio = contrastRatio(
        resolveRaw(styleValues.color, scenario.label),
        resolveRaw(styleValues.background, scenario.label),
      )
      assert.ok(
        ratio >= 4.5,
        `${theme.name} ${scenario.label} (${styleValues.color} on ${styleValues.background}) is ${ratio.toFixed(2)} to 1`,
      )
    }
  }
})

test('button[aria-disabled="true"] is styled like a disabled button in all four themes', () => {
  const elementsByLabel = new Map(derivedScenarios.map((scenario) => [scenario.label, scenario.element]))
  for (const [disabledLabel, ariaLabel] of [
    ['disabled button', 'aria-disabled button'],
    ['disabled button hover', 'aria-disabled button hover'],
  ]) {
    const disabled = elementsByLabel.get(disabledLabel)
    const ariaDisabled = elementsByLabel.get(ariaLabel)
    assert.ok(disabled, `${disabledLabel} exists`)
    assert.ok(ariaDisabled, `${ariaLabel} exists`)
    assert.deepEqual(computedStyle(ariaDisabled), computedStyle(disabled), ariaLabel)
  }
  assert.match(styleSource, /button\[aria-disabled="true"\]/)
})

test('a stale card differs from a fresh one in rest, hover and selected states in all four themes', () => {
  const elementsByLabel = new Map(derivedScenarios.map((scenario) => [scenario.label, scenario.element]))
  function cardFor(prefix, state) {
    const title = elementsByLabel.get(`${prefix}card ${state} title`)
    assert.ok(title && title.parent, `${prefix}card ${state} title exists`)
    return title.parent
  }
  for (const theme of fixture.themes) {
    const dark = theme.name.endsWith('dark')
    const style = dark ? 'html.dark' : ':root'
    const sf = declarations(tokenBlock(styleSource, style))
    function hexFor(name) {
      const value = sf[name]
      if (value.startsWith('#')) return value
      const match = value.match(/^var\((--orca-[a-z0-9-]+),\s*(#[0-9a-fA-F]{6})\)$/)
      assert.ok(match, `${theme.name} resolves ${name}`)
      return theme.tokens[match[1]] || match[2]
    }
    function resolveValue(raw) {
      if (!raw || raw === 'none') return raw
      const match = raw.match(/^var\((--sf-[a-z-]+)\)$/)
      assert.ok(match, `${theme.name} resolves ${raw}`)
      return hexFor(match[1])
    }
    function visual(element) {
      const computed = computedStyle(element)
      return {
        color: resolveValue(computed.color),
        background: resolveValue(computed.background),
        borderColor: resolveValue(computed.borderColor),
        borderStyle: computed.borderStyle,
        boxShadow: computed.boxShadow,
      }
    }
    for (const state of ['normal', 'hover', 'selected']) {
      const fresh = visual(cardFor('', state))
      const stale = visual(cardFor('stale-card ', state))
      assert.notDeepEqual(
        stale,
        fresh,
        `${theme.name} stale ${state} card differs from a fresh ${state} card`,
      )
      assert.equal(stale.borderStyle, 'dashed', `${theme.name} stale ${state} card has a dashed border`)
      const borderContrast = contrastRatio(stale.borderColor, stale.background)
      assert.ok(
        borderContrast >= 3,
        `${theme.name} stale ${state} card border (${stale.borderColor} on ${stale.background}) is ${borderContrast.toFixed(2)} to 1`,
      )
    }
    const staleRest = visual(cardFor('stale-card ', 'normal'))
    const staleHover = visual(cardFor('stale-card ', 'hover'))
    const staleSelected = visual(cardFor('stale-card ', 'selected'))
    assert.notDeepEqual(staleHover, staleRest, `${theme.name} stale hover is distinct from stale rest`)
    assert.notDeepEqual(staleSelected, staleRest, `${theme.name} stale selected is distinct from stale rest`)
    assert.notDeepEqual(staleSelected, staleHover, `${theme.name} stale selected is distinct from stale hover`)
  }
})

test('card text uses card and hover tones instead of muted text on card fills', () => {
  const elementsByLabel = new Map(derivedScenarios.map((scenario) => [scenario.label, scenario.element]))
  function styleFor(label) {
    const element = elementsByLabel.get(label)
    assert.ok(element, `derived scenario ${label} exists`)
    return computedStyle(element)
  }
  for (const label of [
    'card normal top',
    'card normal muted title',
    'card normal fallback muted link',
    'card normal meta',
    'card normal default word',
    'stale-card card normal top',
    'stale-card card normal muted title',
    'stale-card card normal fallback muted link',
    'details question text',
    'details question waiting',
    'details question fallback',
    'stale-card details question text',
    'stale-card details question waiting',
    'stale-card details question fallback',
  ]) {
    assert.equal(styleFor(label).color, 'var(--sf-card-muted)', `${label} uses the card muted tone`)
  }
  for (const label of [
    'card normal key link',
    'card normal title',
  ]) {
    assert.equal(styleFor(label).color, 'var(--sf-card-text)', `${label} uses the card text tone`)
  }
  for (const label of [
    'card hover top',
    'card hover muted title',
    'card hover fallback muted link',
    'card hover meta',
    'card hover default word',
    'card hover key link',
    'card hover title',
    'card selected top',
    'card selected muted title',
    'card selected fallback muted link',
    'card selected meta',
    'card selected default word',
    'card selected key link',
    'card selected title',
    'stale-card card hover muted title',
    'stale-card card selected muted title',
  ]) {
    assert.equal(styleFor(label).color, 'var(--sf-hover-text)', `${label} uses the hover text tone`)
  }
  assert.equal(styleFor('card normal owner word').color, 'var(--sf-warn)')
  assert.equal(styleFor('card normal alert word').color, 'var(--sf-danger)')
  assert.equal(styleFor('card hover owner word').color, 'var(--sf-warn)')
  assert.equal(styleFor('card selected alert word').color, 'var(--sf-danger)')
})

test('derived styles find muted fallback text on card fills, row hover, selected and stale step hover', () => {
  const labels = derivedScenarios.map((scenario) => scenario.label)
  for (const label of [
    'card normal fallback muted link',
    'card hover fallback muted link',
    'card selected fallback muted link',
    'owner box fallback muted link',
    'stale-card card hover fallback muted link',
    'stale-card card selected fallback muted link',
    'stale-card step hover name',
    'stale-card step hover count',
    'stale-card step hover keys',
  ]) {
    assert.ok(labels.includes(label), `derived scenarios include ${label}`)
  }
})

test('wide layout uses one full width region and board columns keep readable tokens', () => {
  const wide = tokenBlock(styleSource, '.wide-layout {')
  assert.match(wide, /grid-template-columns:\s*minmax\(0,\s*1fr\)/)
  assert.doesNotMatch(wide, /minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/)
  assert.match(wide, /width:\s*100%/)
  const panelBoard = tokenBlock(styleSource, '.panel-board {')
  assert.match(panelBoard, /width:\s*100%/)
  assert.match(panelBoard, /min-width:\s*0/)
  const board = tokenBlock(styleSource, '.board {')
  assert.match(board, /display:\s*grid/)
  assert.match(board, /grid-auto-flow:\s*column/)
  assert.match(board, /grid-auto-columns:\s*minmax\(220px,\s*1fr\)/)
  assert.match(board, /overflow-x:\s*auto/)
  const column = tokenBlock(styleSource, '.board-column {')
  assert.match(column, /min-width:\s*0/)
  assert.match(column, /background:\s*var\(--sf-bg\)/)
  assert.match(column, /color:\s*var\(--sf-text\)/)
  const heading = tokenBlock(styleSource, '.column-heading {')
  assert.match(heading, /color:\s*var\(--sf-text\)/)
  assert.match(heading, /overflow-wrap:\s*anywhere/)
  assert.match(tokenBlock(styleSource, '.column-empty {'), /color:\s*var\(--sf-muted\)/)
})

test('demo theme token blocks match the fixture for Orca and Tokyo Night in light and dark', () => {
  for (const theme of fixture.themes) {
    const [id, shade] = theme.name.split('-')
    const selector = `${id === 'orca' ? 'orca' : 'tokyo'}.${shade}`
    const block = tokenBlock(demoStyle, `html[data-demo-theme='${id}'].${shade}`)
    const pageTokens = declarations(block)
    for (const [name, value] of Object.entries(theme.tokens)) {
      assert.equal(
        pageTokens[name]?.toLowerCase(),
        value.toLowerCase(),
        `${theme.name} ${name} matches the fixture for ${selector}`,
      )
    }
    assert.ok(pageTokens['--orca-radius'])
    assert.ok(pageTokens['--orca-font-sans'])
    assert.ok(pageTokens['--orca-font-mono'])
  }
  assert.doesNotMatch(demoStyle, /(^|\})\s*:root\s*\{/)
  assert.doesNotMatch(styleSource, /--orca-background:/)
})

test('places segments reach 3 to 1 against each other and the needs you border uses warn in all four themes', () => {
  const filled = tokenBlock(styleSource, '.capacity-slot-filled {')
  const empty = tokenBlock(styleSource, '.capacity-slot-empty {')
  assert.match(filled, /background:\s*var\(--sf-text\)/)
  assert.match(empty, /background:\s*var\(--sf-border\)/)
  const proportional = tokenBlock(styleSource, '.capacity-fill {')
  assert.match(proportional, /background:\s*var\(--sf-text\)/)
  const proportionalTrack = tokenBlock(styleSource, '.capacity-bar-proportional {')
  assert.match(proportionalTrack, /background:\s*var\(--sf-border\)/)
  const needsYou = styleSource.match(/\.card\.card-needs-you\s*\{([^}]*)\}/s)
  assert.ok(needsYou, 'the needs you card rule is present')
  assert.match(needsYou[1], /border-color:\s*var\(--sf-warn\)/)
  for (const theme of fixture.themes) {
    const dark = theme.name.endsWith('dark')
    const style = dark ? 'html.dark' : ':root'
    const sf = declarations(tokenBlock(styleSource, style))
    function hexFor(name) {
      const value = sf[name]
      if (value.startsWith('#')) return value
      const match = value.match(/^var\((--orca-[a-z0-9-]+),\s*(#[0-9a-fA-F]{6})\)$/)
      assert.ok(match, `${theme.name} resolves ${name}`)
      return theme.tokens[match[1]] || match[2]
    }
    const segmentContrast = contrastRatio(hexFor('--sf-text'), hexFor('--sf-border'))
    assert.ok(
      segmentContrast >= 3,
      `${theme.name} filled and empty places segments are ${segmentContrast.toFixed(2)} to 1`,
    )
    const borderContrast = contrastRatio(hexFor('--sf-warn'), hexFor('--sf-bg'))
    assert.ok(
      borderContrast >= 3,
      `${theme.name} needs you border on the page is ${borderContrast.toFixed(2)} to 1`,
    )
    const cardBorderContrast = contrastRatio(hexFor('--sf-warn'), hexFor('--sf-card'))
    assert.ok(
      cardBorderContrast >= 3,
      `${theme.name} needs you border on a card is ${cardBorderContrast.toFixed(2)} to 1`,
    )
  }
})

test('rules outside the theme token blocks use no fixed colour, font or corner size', () => {
  for (const rule of parseRules(styleSource)) {
    if (rule.selector === ':root' || rule.selector === 'html.dark') continue
    const declarationsList = rule.body
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
    for (const declaration of declarationsList) {
      const colon = declaration.indexOf(':')
      if (colon === -1) continue
      const property = declaration.slice(0, colon).trim().toLowerCase()
      const value = declaration.slice(colon + 1).trim()
      if (['color', 'background', 'background-color', 'border-color', 'border'].includes(property)) {
        assert.doesNotMatch(
          value,
          /#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\(/,
          `${rule.selector} ${property} uses no fixed colour`,
        )
      }
      if (property === 'font-family') {
        assert.fail(`${rule.selector} sets a fixed font-family`)
      }
      if (property === 'border-radius') {
        assert.ok(
          value === '0' ||
            value === 'var(--sf-radius)' ||
            /^calc\(var\(--sf-radius\)[^;]*\)$/.test(value),
          `${rule.selector} border-radius is 0, --sf-radius or a calc based on --sf-radius, got ${value}`,
        )
      }
    }
  }
})

test('the interactive board states use theme tokens and reach the contrast rules in all four themes', () => {
  const drop = tokenBlock(styleSource, '.board-column-drop-ready {')
  assert.match(drop, /border:\s*2px dashed var\(--sf-warn\)/)
  assert.match(tokenBlock(styleSource, '.column-drop-words {'), /color:\s*var\(--sf-warn\)/)
  assert.match(tokenBlock(styleSource, '.card.card-dragging {'), /background:\s*var\(--sf-hover\)/)
  assert.match(tokenBlock(styleSource, '.card.card-dragging {'), /color:\s*var\(--sf-hover-text\)/)
  assert.match(tokenBlock(styleSource, '.card-drag-words {'), /color:\s*var\(--sf-warn\)/)
  assert.match(tokenBlock(styleSource, '.board-move-message {'), /color:\s*var\(--sf-warn\)/)
  const fold = tokenBlock(styleSource, '.column-fold {')
  assert.match(fold, /color:\s*var\(--sf-text\)/)
  assert.match(tokenBlock(styleSource, '.column-fold:hover {'), /background:\s*var\(--sf-hover\)/)
  const handle = tokenBlock(styleSource, '.card-move-handle {')
  assert.match(handle, /color:\s*var\(--sf-text\)/)
  assert.match(handle, /background:\s*var\(--sf-bg\)/)
  assert.match(handle, /border:\s*1px solid var\(--sf-border\)/)
  assert.match(handle, /border-radius:\s*var\(--sf-radius\)/)
  assert.match(tokenBlock(styleSource, '.card-move-handle:hover {'), /background:\s*var\(--sf-hover\)/)
  const runningCard = tokenBlock(styleSource, '.card.card-running {')
  assert.match(runningCard, /background:\s*color-mix\(in srgb,\s*var\(--sf-card-color\) 8%,\s*var\(--sf-bg\)\)/)
  assert.match(
    runningCard,
    /border-color:\s*color-mix\(in srgb,\s*var\(--sf-card-color\) 65%,\s*var\(--sf-border\)\)/,
  )
  assert.match(runningCard, /--sf-card-muted:\s*var\(--sf-card-text\)/)
  assert.match(tokenBlock(styleSource, '.card-running-bar {'), /background:\s*var\(--sf-border\)/)
  assert.match(tokenBlock(styleSource, '.card-running-fill {'), /var\(--sf-card-color\)/)
  assert.match(tokenBlock(styleSource, '.card-worker {'), /background:\s*var\(--sf-card-color\)/)
  assert.match(tokenBlock(styleSource, '.card-worker::after {'), /background:\s*var\(--sf-bg\)/)
  assert.match(tokenBlock(styleSource, '.role-dot {'), /background:\s*var\(--sf-card-color/)
  const progressWords = styleSource.match(
    /(?:^|\n)\s*\.card-progress-words\s*\{([^}]*)\}/s,
  )
  assert.ok(progressWords, 'the card progress words rule is present')
  assert.match(progressWords[1], /color:\s*var\(--sf-card-muted\)/)
  assert.match(tokenBlock(styleSource, '.card-color-a {'), /--sf-card-color:\s*var\(--sf-chart-a\)/)
  assert.match(tokenBlock(styleSource, '.card-color-b {'), /--sf-card-color:\s*var\(--sf-chart-b\)/)
  assert.match(tokenBlock(styleSource, '.card-color-c {'), /--sf-card-color:\s*var\(--sf-chart-c\)/)
  assert.match(tokenBlock(styleSource, '.column-dot-working {'), /background:\s*var\(--sf-chart-a\)/)
  assert.match(tokenBlock(styleSource, '.column-dot-ready {'), /background:\s*var\(--sf-chart-d\)/)
  assert.match(tokenBlock(styleSource, '.column-dot-merging {'), /background:\s*var\(--sf-green\)/)

  for (const theme of fixture.themes) {
    const dark = theme.name.endsWith('dark')
    const style = dark ? 'html.dark' : ':root'
    const sf = declarations(tokenBlock(styleSource, style))
    function hexFor(name) {
      const value = sf[name]
      if (value.startsWith('#')) return value
      const match = value.match(/^var\((--orca-[a-z0-9-]+),\s*(#[0-9a-fA-F]{6})\)$/)
      assert.ok(match, `${theme.name} resolves ${name}`)
      return theme.tokens[match[1]] || match[2]
    }
    const pairs = [
      ['drop words on the canvas', hexFor('--sf-warn'), hexFor('--sf-bg'), 4.5],
      ['drop marking outline on the canvas', hexFor('--sf-warn'), hexFor('--sf-bg'), 3],
      ['picked up card text on hover', hexFor('--sf-hover-text'), hexFor('--sf-hover'), 4.5],
      ['picked up card border on hover', hexFor('--sf-hover-text'), hexFor('--sf-hover'), 3],
      ['picked up words on hover', hexFor('--sf-warn'), hexFor('--sf-hover'), 4.5],
      ['folded heading on the canvas', hexFor('--sf-text'), hexFor('--sf-bg'), 4.5],
      ['folded heading on hover', hexFor('--sf-hover-text'), hexFor('--sf-hover'), 4.5],
      ['move handle text on the page', hexFor('--sf-text'), hexFor('--sf-bg'), 4.5],
      ['move handle hover', hexFor('--sf-hover-text'), hexFor('--sf-hover'), 4.5],
      ['move failure words on a card', hexFor('--sf-warn'), hexFor('--sf-card'), 4.5],
      ['progress words on a card', hexFor('--sf-card-muted'), hexFor('--sf-card'), 4.5],
      ['progress words on hover', hexFor('--sf-hover-text'), hexFor('--sf-hover'), 4.5],
    ]
    for (const [label, foreground, background, minimum] of pairs) {
      const ratio = contrastRatio(foreground, background)
      assert.ok(
        ratio >= minimum,
        `${theme.name} ${label} (${foreground} on ${background}) is ${ratio.toFixed(2)} to 1`,
      )
    }
  }
})

test('each card color and the running card tint keep text and accents readable in all four themes', () => {
  for (const theme of fixture.themes) {
    const dark = theme.name.endsWith('dark')
    const style = dark ? 'html.dark' : ':root'
    const sf = declarations(tokenBlock(styleSource, style))
    function hexFor(name) {
      const value = sf[name]
      if (value.startsWith('#')) return value
      const match = value.match(/^var\((--orca-[a-z0-9-]+),\s*(#[0-9a-fA-F]{6})\)$/)
      assert.ok(match, `${theme.name} resolves ${name}`)
      return theme.tokens[match[1]] || match[2]
    }
    const bg = hexFor('--sf-bg')
    const cardText = hexFor('--sf-card-text')
    const warn = hexFor('--sf-warn')
    const danger = hexFor('--sf-danger')
    const ok = hexFor('--sf-ok')
    for (const name of ['--sf-chart-a', '--sf-chart-b', '--sf-chart-c']) {
      const accent = hexFor(name)
      const tint = mixHex(accent, bg, 0.08)
      for (const [label, foreground] of [
        ['card text on the tint', cardText],
        ['warning words on the tint', warn],
        ['danger words on the tint', danger],
        ['success words on the tint', ok],
      ]) {
        const ratio = contrastRatio(foreground, tint)
        assert.ok(
          ratio >= 4.5,
          `${theme.name} ${name} ${label} (${foreground} on ${tint}) is ${ratio.toFixed(2)} to 1`,
        )
      }
      for (const [label, background] of [
        ['on the page', bg],
        ['on its tint', tint],
      ]) {
        const ratio = contrastRatio(accent, background)
        assert.ok(
          ratio >= 3,
          `${theme.name} ${name} accent ${label} (${accent} on ${background}) is ${ratio.toFixed(2)} to 1`,
        )
      }
      const eyes = contrastRatio(bg, accent)
      assert.ok(
        eyes >= 3,
        `${theme.name} ${name} worker eyes (${bg} on ${accent}) are ${eyes.toFixed(2)} to 1`,
      )
    }
  }
})

test('all board movement sits inside prefers-reduced-motion no-preference', () => {
  const marker = '@media (prefers-reduced-motion: no-preference)'
  const start = styleSource.indexOf(marker)
  assert.notEqual(start, -1)
  let index = styleSource.indexOf('{', start)
  let depth = 0
  let end = -1
  for (; index < styleSource.length; index += 1) {
    if (styleSource[index] === '{') depth += 1
    else if (styleSource[index] === '}') {
      depth -= 1
      if (depth === 0) {
        end = index + 1
        break
      }
    }
  }
  assert.ok(end > start)
  const motion = styleSource.slice(start, end)
  const still = styleSource.slice(0, start) + styleSource.slice(end)
  assert.doesNotMatch(still, /@keyframes|animation\s*:|transform\s*:|transition\s*:/)
  assert.match(motion, /@keyframes card-glide-in/)
  assert.match(motion, /\.card-moved\s*\{[^}]*animation:/s)
  assert.match(motion, /\.card:hover\s*\{[^}]*transform:\s*translateY\(-1px\)/s)
  assert.match(motion, /\.board \.card:hover\s*\{[^}]*transform:\s*translateY\(-2px\) rotate\(-0\.6deg\)/s)
  assert.match(motion, /\.board \.card\.card-dragging\s*\{[^}]*transform:[^}]*rotate\(2deg\)/s)
  assert.match(motion, /\.board \.card\.card-dragging\s*\{[^}]*transition:\s*none/s)
  assert.match(motion, /(?:^|\n)\s*\.card\s*\{[^}]*transition:/s)
  assert.match(motion, /@keyframes card-bar-sheen/)
  assert.match(motion, /\.card-running-fill\s*\{[^}]*animation:/s)
  assert.match(motion, /@keyframes card-worker-bob/)
  assert.match(motion, /\.card-worker\s*\{[^}]*animation:/s)
  assert.match(motion, /@keyframes ticket-panel-slide-in/)
})

test('the board dragging transform wins over the hover tilt while the card stays hovered', () => {
  const board = { tag: 'DIV', classes: new Set(['board']), states: new Set(), attrs: {}, parent: null }
  const hovered = {
    tag: 'LI',
    classes: new Set(['card', 'card-grab']),
    states: new Set(['hover']),
    attrs: {},
    parent: board,
  }
  const dragged = {
    tag: 'LI',
    classes: new Set(['card', 'card-grab', 'card-dragging']),
    states: new Set(['hover']),
    attrs: {},
    parent: board,
  }
  assert.match(
    computedStyle(hovered).transform,
    /translateY\(-2px\) rotate\(-0\.6deg\)/,
  )
  const draggedStyle = computedStyle(dragged)
  assert.match(
    draggedStyle.transform,
    /translate\(var\(--sf-drag-dx, 0px\), var\(--sf-drag-dy, 0px\)\) rotate\(2deg\)/,
  )
  assert.doesNotMatch(draggedStyle.transform, /translateY\(-2px\)/)
  assert.equal(draggedStyle.transition, 'none')
})

test('the whole-card grab target turns off text selection', () => {
  const grab = styleSource.match(/\.card-grab\s*\{([^}]*)\}/s)
  assert.ok(grab, 'card-grab rule is present')
  assert.match(grab[1], /user-select:\s*none/)
  assert.match(grab[1], /-webkit-user-select:\s*none/)
})

test('the running row leaves room for the worker antenna and its bob above the progress row', () => {
  function pixelValue(block, property) {
    const match = block.match(new RegExp('(?:^|;)\\s*' + property + '\\s*:\\s*(-?[0-9.]+)px'))
    assert.ok(match, `${property} is a pixel value`)
    return Number(match[1])
  }
  const rowPadding = pixelValue(tokenBlock(styleSource, '.card-running-row {'), 'padding-top')
  const progressMargin = pixelValue(tokenBlock(styleSource, '.card-progress {'), 'margin-top')
  const antennaOffset = Math.abs(
    pixelValue(tokenBlock(styleSource, '.card-worker::before {'), 'top'),
  )
  const bobBlock = tokenBlock(styleSource, '@keyframes card-worker-bob {')
  const bobMatch = bobBlock.match(/translateY\(\s*(-?[0-9.]+)px\s*\)/)
  assert.ok(bobMatch, 'the worker bob moves by a pixel amount')
  const bobDistance = Math.abs(Number(bobMatch[1]))
  assert.ok(
    rowPadding + progressMargin >= antennaOffset + bobDistance,
    `running row room ${rowPadding + progressMargin}px covers antenna ${antennaOffset}px plus bob ${bobDistance}px`,
  )
})

test('the column heading takes the free room so the name sits next to the dot and the count stays right', () => {
  const rules = parseRules(styleSource)
  function bodyFor(selector) {
    const matches = rules.filter((rule) => rule.selector === selector)
    assert.ok(matches.length > 0, `${selector} rule exists`)
    return matches.map((rule) => rule.body).join(';')
  }
  const headingRow = bodyFor('.column-heading-row')
  assert.doesNotMatch(headingRow, /justify-content:\s*space-between/)
  const heading = bodyFor('.column-heading')
  assert.match(heading, /flex:\s*1 1 0/)
  assert.match(heading, /min-width:\s*0/)
  const batchBar = bodyFor('.column-heading-row .batch-entry-bar')
  assert.match(batchBar, /flex:\s*1 0 100%/)
  for (const rule of rules) {
    if (rule.selector === '.group-heading-row .batch-entry-bar') {
      assert.doesNotMatch(rule.body, /flex:\s*1 0 100%/)
    }
  }
})

test('the release column text and background pairs reach 4.5 to 1 in all four themes', () => {
  for (const theme of fixture.themes) {
    const dark = theme.name.endsWith('dark')
    const style = dark ? 'html.dark' : ':root'
    const sf = declarations(tokenBlock(styleSource, style))
    function hexFor(name) {
      const value = sf[name]
      if (value.startsWith('#')) return value
      const match = value.match(/^var\((--orca-[a-z0-9-]+),\s*(#[0-9a-fA-F]{6})\)$/)
      assert.ok(match, `${theme.name} resolves ${name}`)
      return theme.tokens[match[1]] || match[2]
    }
    const pairs = [
      ['release count on the column', hexFor('--sf-text'), hexFor('--sf-bg')],
      ['release message on the column', hexFor('--sf-muted'), hexFor('--sf-bg')],
      ['release reading note on the column', hexFor('--sf-muted'), hexFor('--sf-bg')],
      ['release result on its card', hexFor('--sf-card-text'), hexFor('--sf-card')],
      ['release ok result on its card', hexFor('--sf-ok'), hexFor('--sf-card')],
      ['release warn result on its card', hexFor('--sf-warn'), hexFor('--sf-card')],
      ['release question on a card', hexFor('--sf-card-muted'), hexFor('--sf-card')],
      ['release question on a hover card', hexFor('--sf-hover-text'), hexFor('--sf-hover')],
      ['release blockers on a card', hexFor('--sf-card-muted'), hexFor('--sf-card')],
      ['release blockers on a hover card', hexFor('--sf-hover-text'), hexFor('--sf-hover')],
      ['release filter label on the column', hexFor('--sf-muted'), hexFor('--sf-bg')],
    ]
    for (const [label, foreground, background] of pairs) {
      const ratio = contrastRatio(foreground, background)
      assert.ok(
        ratio >= 4.5,
        `${theme.name} ${label} (${foreground} on ${background}) is ${ratio.toFixed(2)} to 1`,
      )
    }
  }
})

test('line count colours and the Shipped dot use existing tokens and reach their contrast rules in all four themes', () => {
  const rules = parseRules(styleSource)
  function bodyFor(selector) {
    const match = rules.find((rule) => rule.selector === selector)
    assert.ok(match, `${selector} rule exists`)
    return match.body
  }
  function bodiesIncluding(selectorPart) {
    return rules
      .filter((rule) => rule.selector.split(',').some((part) => part.trim() === selectorPart))
      .map((rule) => rule.body)
      .join(';')
  }
  assert.match(bodyFor('.line-counts'), /white-space:\s*nowrap/)
  assert.match(bodyFor('.line-counts-added'), /color:\s*var\(--sf-ok\)/)
  assert.match(bodyFor('.line-counts-removed'), /color:\s*var\(--sf-danger\)/)
  assert.match(bodiesIncluding('.card:hover .line-counts-added'), /color:\s*var\(--sf-hover-text\)/)
  assert.match(bodiesIncluding('.card.selected .line-counts-added'), /color:\s*var\(--sf-hover-text\)/)
  assert.match(bodiesIncluding('.card:hover .line-counts-removed'), /color:\s*var\(--sf-hover-text\)/)
  assert.match(bodiesIncluding('.card.selected .line-counts-removed'), /color:\s*var\(--sf-hover-text\)/)
  assert.match(
    bodiesIncluding('body.stale-data .tickets .card .line-counts-added'),
    /color:\s*var\(--sf-card-muted\)/,
  )
  assert.match(
    bodiesIncluding('body.stale-data .tickets .card .line-counts-removed'),
    /color:\s*var\(--sf-card-muted\)/,
  )
  assert.match(
    bodiesIncluding('body.stale-data .tickets .card:hover .line-counts-added'),
    /color:\s*var\(--sf-hover-text\)/,
  )
  assert.match(
    bodiesIncluding('body.stale-data .tickets .card.selected .line-counts-removed'),
    /color:\s*var\(--sf-hover-text\)/,
  )
  assert.match(
    bodiesIncluding('.card.card-dragging .line-counts-added'),
    /color:\s*var\(--sf-hover-text\)/,
  )
  assert.match(
    bodiesIncluding('.card.card-dragging .line-counts-removed'),
    /color:\s*var\(--sf-hover-text\)/,
  )
  assert.match(bodyFor('.column-dot-shipped'), /background:\s*var\(--sf-ok\)/)

  for (const theme of fixture.themes) {
    const dark = theme.name.endsWith('dark')
    const style = dark ? 'html.dark' : ':root'
    const sf = declarations(tokenBlock(styleSource, style))
    function hexFor(name) {
      const value = sf[name]
      if (value.startsWith('#')) return value
      const match = value.match(/^var\((--orca-[a-z0-9-]+),\s*(#[0-9a-fA-F]{6})\)$/)
      assert.ok(match, `${theme.name} resolves ${name}`)
      return theme.tokens[match[1]] || match[2]
    }
    const ok = hexFor('--sf-ok')
    const danger = hexFor('--sf-danger')
    const card = hexFor('--sf-card')
    const hover = hexFor('--sf-hover')
    const hoverText = hexFor('--sf-hover-text')
    const cardMuted = hexFor('--sf-card-muted')
    const bg = hexFor('--sf-bg')
    const pairs = [
      ['additions on a card', ok, card],
      ['deletions on a card', danger, card],
      ['additions on a hover or selected card', hoverText, hover],
      ['deletions on a hover or selected card', hoverText, hover],
      ['additions on an out of date card', cardMuted, card],
      ['deletions on an out of date card', cardMuted, card],
      ['additions on an out of date hover or selected card', hoverText, hover],
      ['deletions on an out of date hover or selected card', hoverText, hover],
    ]
    for (const [label, foreground, background] of pairs) {
      const ratio = contrastRatio(foreground, background)
      assert.ok(
        ratio >= 4.5,
        `${theme.name} ${label} (${foreground} on ${background}) is ${ratio.toFixed(2)} to 1`,
      )
    }
    for (const name of ['--sf-chart-a', '--sf-chart-b', '--sf-chart-c', '--sf-chart-d']) {
      const tint = mixHex(hexFor(name), bg, 0.08)
      for (const [label, foreground] of [
        ['additions on a running card', ok],
        ['deletions on a running card', danger],
      ]) {
        const ratio = contrastRatio(foreground, tint)
        assert.ok(
          ratio >= 4.5,
          `${theme.name} ${name} ${label} (${foreground} on ${tint}) is ${ratio.toFixed(2)} to 1`,
        )
      }
    }
    const dotRatio = contrastRatio(ok, bg)
    assert.ok(
      dotRatio >= 3,
      `${theme.name} Shipped dot (${ok} on ${bg}) is ${dotRatio.toFixed(2)} to 1`,
    )
  }
})
