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
  light: { ok: '#166534', warn: '#854d0e' },
  dark: { ok: '#86efac', warn: '#fbbf24' },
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
    const match = declaration.match(/--([a-z-]+)\s*:\s*([^;]+)$/)
    if (match) result['--' + match[1]] = match[2].trim()
  }
  return result
}

test('every --sf-* definition reads an --orca- token with a fallback except the two plugin tones', () => {
  const light = declarations(tokenBlock(styleSource, ':root'))
  const dark = declarations(tokenBlock(styleSource, 'html.dark'))
  const sfLight = Object.keys(light).filter((name) => name.startsWith('--sf-'))
  const sfDark = Object.keys(dark).filter((name) => name.startsWith('--sf-'))
  assert.ok(sfLight.length >= 15)
  assert.deepEqual(sfDark.sort(), sfLight.sort())
  for (const [themeName, tokens] of [
    ['light', light],
    ['dark', dark],
  ]) {
    for (const name of sfLight) {
      const value = tokens[name]
      if (name === '--sf-ok' || name === '--sf-warn') {
        assert.equal(value, PLUGIN_TONES[themeName][name.slice(5)], `${name} is the plugin tone`)
        continue
      }
      assert.match(
        value,
        /^var\(--orca-[a-z-]+,\s*.+\)$/,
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
      const match = value.match(/^var\((--orca-[a-z-]+),\s*(#[0-9a-fA-F]{6})\)$/)
      assert.ok(match, `${theme.name} resolves ${name}`)
      return tokens[match[1]] || match[2]
    }

    const bg = resolved('--sf-bg')
    const text = resolved('--sf-text')
    const muted = resolved('--sf-muted')
    const card = resolved('--sf-card')
    const cardText = resolved('--sf-card-text')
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
    assert.equal(hover, tokens['--orca-accent'], `${theme.name} hover token`)
    assert.equal(danger, tokens['--orca-destructive'], `${theme.name} danger token`)

    function pair(label, foreground, background) {
      pairs.push({ label, foreground, background })
    }

    pair('body text', text, bg)
    pair('card text', cardText, card)
    pair('links on the canvas', text, bg)
    pair('links on a card', text, card)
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
