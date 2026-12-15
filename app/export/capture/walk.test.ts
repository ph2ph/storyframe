// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { descendToContent, layerName, signatureOf, syncGeneratedClasses, textRuns } from './walk.ts'

function element(classes: string): Element {
  const node = document.createElement('div')
  node.className = classes
  return node
}

afterEach(() => {
  document.head.innerHTML = ''
  syncGeneratedClasses(document)
})

describe('generated classes', () => {
  it('drops the default CSS-in-JS and CSS Modules classes from the signature', () => {
    expect(signatureOf(element('MuiButton-root css-1x2y3z Button_root__a1B2c btn'))).toEqual(['MuiButton-root', 'btn'])
  })

  it('keeps a class with an unknown prefix until an Emotion cache with that key is on the page', () => {
    const node = element('MuiButton-root sb-1irh09w')
    expect(signatureOf(node)).toEqual(['MuiButton-root', 'sb-1irh09w'])

    const style = document.createElement('style')
    style.setAttribute('data-emotion', 'sb 1irh09w jm5m7y')
    document.head.append(style)
    syncGeneratedClasses(document)

    expect(signatureOf(node)).toEqual(['MuiButton-root'])
  })

  it('names a layer by the semantic class, past the hash of a custom Emotion cache', () => {
    const style = document.createElement('style')
    style.setAttribute('data-emotion', 'sb')
    document.head.append(style)
    syncGeneratedClasses(document)

    expect(layerName(element('sb-jm5m7y MuiDialogTitle-root'), 'div')).toBe('DialogTitle')
    expect(layerName(element('sb-jm5m7y'), 'div')).toBe('div')
  })
})

describe('content root of a story', () => {
  /** jsdom lays nothing out: every element of the fixture is given a box, except the ones marked as empty. */
  function mount(html: string): Element {
    const root = document.createElement('div')
    root.innerHTML = html
    for (const node of [root, ...root.querySelectorAll('*')]) {
      const size = node.hasAttribute('data-empty') ? 0 : 10
      node.getBoundingClientRect = () => ({ width: size, height: size }) as DOMRect
    }
    return root
  }

  it('goes down through wrappers with a single visible child', () => {
    const root = mount('<div id="decorator"><div id="stack"><p>One</p><p>Two</p></div><style></style></div>')
    expect(descendToContent(root).id).toBe('stack')
  })

  it('stops at an element with text of its own: a button is not a wrapper of its press wave', () => {
    const root = mount('<div><button id="button">Save<span class="ripple"></span></button></div>')
    expect(descendToContent(root).id).toBe('button')
  })

  it('whitespace between tags is not text, an invisible child is not a child', () => {
    const root = mount('<div id="a">\n  <div id="b"><i data-empty></i><span id="c">Text</span></div>\n</div>')
    expect(descendToContent(root).id).toBe('c')
  })
})

describe('text runs of an element', () => {
  function runsOf(build: (element: HTMLElement) => void) {
    const element = document.createElement('button')
    build(element)
    return textRuns(element).map((run) => ({ raw: run.raw, first: run.first.textContent, last: run.last.textContent }))
  }

  it('contiguous text nodes are one run: the space between `{label} popper` stays', () => {
    const runs = runsOf((element) => element.append('Show', ' popper', document.createElement('span')))
    expect(runs).toEqual([{ raw: 'Show popper', first: 'Show', last: ' popper' }])
  })

  it('an element splits the runs, a comment of server rendering does not', () => {
    const runs = runsOf((element) => {
      const back = document.createElement('button')
      const next = document.createElement('button')
      element.append(back, '2', document.createComment(''), ' / ', '5', next, 'after')
    })
    expect(runs).toEqual([
      { raw: '2 / 5', first: '2', last: '5' },
      { raw: 'after', first: 'after', last: 'after' },
    ])
  })

  it('blank runs are left out, blank nodes at the edges of a run are not its ends', () => {
    const runs = runsOf((element) => element.append('\n  ', document.createElement('i'), ' ', 'Label', '\n'))
    expect(runs).toEqual([{ raw: ' Label\n', first: 'Label', last: 'Label' }])
  })
})
