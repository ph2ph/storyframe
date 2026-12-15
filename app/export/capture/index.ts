/*
 * Build entry of the converter for the catalog page: esbuild bundles it into an IIFE, the builder injects it
 * into the tab and calls `window.__storyframeCapture.capture(selector, name)`.
 */

import { CONTENT_ROOT } from './types.ts'
import { captureElement, stageRect, visibleOverlays, type ICaptureResult } from './walk.ts'

declare global {
  interface Window {
    __storyframeCapture: {
      capture(selector: string, name: string): ICaptureResult
      find(selector: string): Element | null
      /** Layers of the story outside its root that draw something; only the story content has them. */
      overlays(selector: string): Element[]
      /** Box of the root together with its overlays in page coordinates: the area of the reference screenshot. */
      bounds(selector: string): DOMRect | null
    }
  }
}

/** Roots Storybook renders into: the story and the docs page. */
const STORYBOOK_ROOTS = ['storybook-root', 'storybook-docs', 'root']

/**
 * Story content without wrappers: from the Storybook root downwards while the element has exactly one visible
 * child. Depends neither on the catalog decorator nor on the component library.
 */
function contentRoot(doc: Document): Element | null {
  let element: Element = doc.getElementById('storybook-root') ?? doc.getElementById('root') ?? doc.body
  for (;;) {
    const visible = [...element.children].filter((child) => {
      if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(child.tagName)) return false
      const rect = child.getBoundingClientRect()
      return rect.width > 0 || rect.height > 0
    })
    if (visible.length !== 1) return element
    element = visible[0]
  }
}

function find(selector: string): Element | null {
  return selector === CONTENT_ROOT ? contentRoot(document) : document.querySelector(selector)
}

/**
 * Layers a story draws outside its root: component libraries render tooltips, menus and dialogs through a
 * portal into `body`. Every other child of `body` counts, except the Storybook roots and its own screens
 * (`sb-wrapper`: "preparing", "no preview", the error display). A component set has no overlays: its root is
 * the component itself, wherever it is rendered.
 */
function overlays(selector: string): Element[] {
  if (selector !== CONTENT_ROOT) return []
  const candidates = [...document.body.children].filter(
    (child) =>
      !['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK', 'NOSCRIPT'].includes(child.tagName) &&
      !STORYBOOK_ROOTS.includes(child.id) &&
      !child.id.startsWith('storybook-') &&
      !child.classList.contains('sb-wrapper'),
  )
  return visibleOverlays(window, candidates)
}

window.__storyframeCapture = {
  find,
  overlays,
  bounds(selector) {
    const root = find(selector)
    return root ? stageRect(window, root, overlays(selector)) : null
  },
  capture(selector, name) {
    const root = find(selector)
    if (!root) throw new Error(`No element ${selector}`)
    return captureElement(window, root, name, overlays(selector))
  },
}
