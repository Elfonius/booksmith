// @vitest-environment jsdom
/**
 * `/Rotate` page: the text layer must have the same rotation as the canvas.
 *
 * Root cause (found by reading): PDF.js `TextLayer` places text in **unrotated** page
 * space (`rawDims`, `--rotate` without rotation) and writes only
 * `data-main-rotation="<degrees>"` on its container; the CSS that actually rotates the container
 * (`pdf_viewer.css`: `[data-main-rotation="90"] { transform: ... }`) was not
 * copied into the project. jsdom has no layout, so the two halves of the contract are
 * tested separately: does PDF.js write the attribute, and does the CSS turn that attribute into a rotation.
 */
import { TextLayer } from 'pdfjs-dist';
import { describe, expect, it } from 'vitest';

/**
 * Reads the CSS from disk, but without requiring `@types/node`: `tsc` compiles this file too
 * and no Node types are added to product source (a clean CI install has no `node:fs`
 * types). A `?raw` import cannot be used: Vitest turns CSS files
 * (including `?raw`) into an empty string by default. `process.getBuiltinModule`
 * exists in Node >= 22.3 (CI: Node 24); only the surface needed here is typed.
 */
interface FsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
}
interface UrlLike {
  fileURLToPath(url: string): string;
}
const nodeProcess = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } })
  .process;
const fs = nodeProcess?.getBuiltinModule?.('node:fs') as FsLike | undefined;
const url = nodeProcess?.getBuiltinModule?.('node:url') as UrlLike | undefined;
if (fs === undefined || url === undefined) {
  throw new Error('Node yerleşik modülleri okunamadı (Node >= 22.3 gerekir)');
}
// The sibling file address is built with string operations: in the jsdom environment the global `URL`
// maps the `file:` scheme under `http://localhost`.
const CSS = fs.readFileSync(
  url.fileURLToPath(import.meta.url.replace(/[^/]*$/, 'text-layer.css')),
  'utf8',
);
if (CSS.length === 0) throw new Error('text-layer.css boş okundu');

/** Extracts the `selector { ... }` body from the CSS text (comments are dropped). */
function ruleBody(selector: string): string | null {
  const stripped = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(stripped);
  return match === null ? null : (match[1] ?? '');
}

/**
 * The `PageViewport` class is not exported; the `TextLayer` constructor only reads these fields
 * (`setLayerDimensions` writes size only when `instanceof PageViewport`,
 * the attribute is always written). Raw size = unrotated page (`viewBox`).
 */
function viewportFor(rotation: number): ConstructorParameters<typeof TextLayer>[0]['viewport'] {
  return {
    scale: 1,
    rotation,
    rawDims: { pageWidth: 600, pageHeight: 800, pageX: 0, pageY: 0 },
  } as unknown as ConstructorParameters<typeof TextLayer>[0]['viewport']; // fake viewport: see the reason above
}

describe('metin katmanı dönüşü (A14)', () => {
  it.each([0, 90, 180, 270])('PDF.js TextLayer kabına data-main-rotation=%i yazar', (rotation) => {
    const container = document.createElement('div');
    // The constructor is enough: the attribute and raw (unrotated) size are written there.
    new TextLayer({
      textContentSource: { items: [], styles: {}, lang: null },
      container,
      viewport: viewportFor(rotation),
    });
    expect(container.getAttribute('data-main-rotation')).toBe(String(rotation));
  });

  it.each([
    ['90', 'rotate(90deg) translateY(-100%)'],
    ['180', 'rotate(180deg) translate(-100%, -100%)'],
    ['270', 'rotate(270deg) translateX(-100%)'],
  ])('CSS data-main-rotation=%s kabını döndürür', (turn, transform) => {
    const body = ruleBody(`.bs-text-layer[data-main-rotation='${turn}']`);
    expect(body).not.toBeNull();
    expect(body).toContain(`transform: ${transform}`);
  });

  it('0° için dönüş kuralı yoktur (kimlik dönüşümü)', () => {
    expect(ruleBody(`.bs-text-layer[data-main-rotation='0']`)).toBeNull();
  });
});
