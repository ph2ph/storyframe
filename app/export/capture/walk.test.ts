// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { layerName, signatureOf, syncGeneratedClasses } from './walk.ts'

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
