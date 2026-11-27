/**
 * A small, safe, dependency-free Markdown converter (TXT/MD slice).
 *
 * **Security boundary:** Raw HTML is not interpreted; every character is
 * written as a text node. The DOM is built only with `createElement` + `textContent`/`createTextNode`
 * — there is no `innerHTML`, no `href`/`src` is written, no event attributes.
 * So `<script>`, `onerror=`, `javascript:` and `<iframe>` do not
 * produce a live node; they appear on screen as plain text.
 *
 * Images are not loaded: the alt text is written as plain text `[image: alt]`.
 * Links are non-clickable text: label + address in parentheses.
 *
 * The conversion output carries a **plain text** and its node mapping; the text
 * engine computes selection/highlight/search offsets from this mapping (in-page UTF-16).
 */

export interface TextSpan {
  /** The DOM text node carrying characters of the page's plain text. */
  readonly node: Text;
  /** UTF-16 start within `RenderedText.text` (inclusive). */
  readonly start: number;
  /** UTF-16 end within `RenderedText.text` (exclusive). */
  readonly end: number;
}

export interface RenderedText {
  /** Root of the formatted blocks (the caller adds this to the page). */
  readonly root: HTMLDivElement;
  /** The visible plain text; the single source of locator/search offsets. */
  readonly text: string;
  /** Plain text ↔ DOM text node mapping. */
  readonly spans: readonly TextSpan[];
}

const IMAGE_MARKER = '[image';
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
// Built from a character code so a backtick in a regex literal does not confuse the lexer.
const FENCE = new RegExp(`^\\s*(${String.fromCharCode(96)}{3,}|~{3,})`);
const QUOTE = /^\s*>\s?(.*)$/;

class TextBuilder {
  readonly root = document.createElement('div');
  private content = '';
  private readonly spanList: TextSpan[] = [];

  get text(): string {
    return this.content;
  }

  get spans(): readonly TextSpan[] {
    return this.spanList;
  }

  /** A single line break between blocks (no DOM node). */
  separate(count = 1): void {
    if (this.content.length === 0) return;
    this.content += '\n'.repeat(count);
  }

  /** Opens a new block; puts a line break between it and the previous block. */
  block(tag: string): HTMLElement {
    this.separate();
    const element = document.createElement(tag);
    this.root.append(element);
    return element;
  }

  /** Writes the text safely and adds it to the offset mapping. */
  appendText(parent: Node, value: string): Text {
    const node = document.createTextNode(value);
    parent.appendChild(node);
    const start = this.content.length;
    this.content += value;
    this.spanList.push({ node, start, end: this.content.length });
    return node;
  }
}

/**
 * Converts Markdown source to a safe DOM. Supported blocks: heading,
 * paragraph, code block, list, quote, horizontal rule; inline: bold, italic,
 * inline code, link text and image alt text.
 */
export function renderMarkdown(source: string): RenderedText {
  const builder = new TextBuilder();
  const lines = source.split('\n');
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      index += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? '```';
      index += 1;
      const code: string[] = [];
      while (index < lines.length) {
        const current = lines[index] ?? '';
        if (current.trimStart().startsWith(marker.charAt(0).repeat(3))) break;
        code.push(current);
        index += 1;
      }
      if (index < lines.length) index += 1; // closing fence
      const pre = builder.block('pre');
      pre.className = 'bs-text-pre';
      const codeElement = document.createElement('code');
      codeElement.className = 'bs-text-codeblock';
      pre.append(codeElement);
      builder.appendText(codeElement, code.join('\n'));
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading !== null) {
      const level = Math.min(6, Math.max(1, (heading[1] ?? '#').length));
      const element = builder.block(`h${level}`);
      element.className = 'bs-text-heading';
      renderInline(builder, element, heading[2] ?? '');
      index += 1;
      continue;
    }

    if (RULE.test(line)) {
      builder.separate();
      builder.root.append(document.createElement('hr'));
      index += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length) {
        const current = lines[index] ?? '';
        const match = QUOTE.exec(current);
        if (match === null) break;
        quoted.push(match[1] ?? '');
        index += 1;
      }
      const blockquote = builder.block('blockquote');
      blockquote.className = 'bs-text-quote';
      const paragraph = document.createElement('p');
      blockquote.append(paragraph);
      renderInline(builder, paragraph, quoted.join('\n'));
      continue;
    }

    const list = BULLET.exec(line);
    if (list !== null) {
      const ordered = /^\s*\d/.test(line);
      const listElement = builder.block(ordered ? 'ol' : 'ul');
      listElement.className = 'bs-text-list';
      while (index < lines.length) {
        const current = lines[index] ?? '';
        const item = BULLET.exec(current);
        if (item === null) break;
        const li = document.createElement('li');
        listElement.append(li);
        renderInline(builder, li, item[1] ?? '');
        index += 1;
      }
      continue;
    }

    // Paragraph: until a blank line or a new block.
    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? '';
      if (
        current.trim() === '' ||
        HEADING.test(current) ||
        FENCE.test(current) ||
        RULE.test(current) ||
        QUOTE.test(current) ||
        BULLET.test(current)
      ) {
        break;
      }
      paragraphLines.push(current);
      index += 1;
    }
    const paragraph = builder.block('p');
    paragraph.className = 'bs-text-paragraph';
    renderInline(builder, paragraph, paragraphLines.join('\n'));
  }

  return { root: builder.root, text: builder.text, spans: builder.spans };
}

/**
 * Plain text (TXT): paragraphs are separated by blank lines; single line breaks are kept.
 * The output is identical to the page text (selection offsets map directly).
 */
export function renderPlainText(source: string): RenderedText {
  const builder = new TextBuilder();
  const paragraphs = source.split('\n\n');
  let first = true;
  for (const paragraph of paragraphs) {
    if (paragraph.trim() === '') continue;
    if (!first) builder.separate(2);
    first = false;
    const element = document.createElement('p');
    element.className = 'bs-text-paragraph';
    builder.root.append(element);
    builder.appendText(element, paragraph);
  }
  return { root: builder.root, text: builder.text, spans: builder.spans };
}

/** Converts inline formats to safe nodes. */
function renderInline(builder: TextBuilder, parent: HTMLElement, source: string): void {
  let index = 0;
  let buffer = '';
  const flush = (): void => {
    if (buffer.length > 0) {
      builder.appendText(parent, buffer);
      buffer = '';
    }
  };

  while (index < source.length) {
    const char = source.charAt(index);
    if (char === '\\' && index + 1 < source.length) {
      buffer += source.charAt(index + 1);
      index += 2;
      continue;
    }
    if (char === '`') {
      const close = source.indexOf('`', index + 1);
      if (close > index + 1) {
        flush();
        const code = document.createElement('code');
        code.className = 'bs-text-inline-code';
        parent.append(code);
        builder.appendText(code, source.slice(index + 1, close));
        index = close + 1;
        continue;
      }
    }
    if (char === '!' && source.startsWith('![', index)) {
      const parsed = parseBracket(source, index + 1);
      if (parsed !== null) {
        flush();
        const marker = document.createElement('span');
        marker.className = 'bs-text-image';
        parent.append(marker);
        // If there is no alt text (e.g. a DOCX image) the colon and space are not written.
        builder.appendText(
          marker,
          parsed.label.trim() === '' ? `${IMAGE_MARKER}]` : `${IMAGE_MARKER}: ${parsed.label}]`,
        );
        index = parsed.end;
        continue;
      }
    }
    if (char === '[') {
      const parsed = parseBracket(source, index);
      if (parsed !== null) {
        flush();
        const span = document.createElement('span');
        span.className = 'bs-text-link';
        parent.append(span);
        builder.appendText(span, `${parsed.label} (${parsed.target})`);
        index = parsed.end;
        continue;
      }
    }
    if (source.startsWith('**', index) || source.startsWith('__', index)) {
      const marker = source.slice(index, index + 2);
      const close = indexOfUnescaped(source, marker, index + 2);
      if (close > index + 2) {
        flush();
        const strong = document.createElement('strong');
        parent.append(strong);
        renderInline(builder, strong, source.slice(index + 2, close));
        index = close + 2;
        continue;
      }
    }
    if (char === '*' || char === '_') {
      const close = indexOfUnescaped(source, char, index + 1);
      if (close > index + 1) {
        flush();
        const em = document.createElement('em');
        parent.append(em);
        renderInline(builder, em, source.slice(index + 1, close));
        index = close + 1;
        continue;
      }
    }
    buffer += char;
    index += 1;
  }
  flush();
}

/**
 * The first unescaped position of `needle` after `from` (`\x` pairs are skipped); -1 if none.
 * So an escaped `\*` is not mistaken for a closer: DOCX output writes `*`/`_` characters in the text this way.
 */
function indexOfUnescaped(source: string, needle: string, from: number): number {
  let index = from;
  while (index < source.length) {
    if (source.charAt(index) === '\\') {
      index += 2;
      continue;
    }
    if (source.startsWith(needle, index)) return index;
    index += 1;
  }
  return -1;
}

interface BracketMatch {
  label: string;
  target: string;
  /** Index after the matching closer. */
  end: number;
}

function parseBracket(source: string, start: number): BracketMatch | null {
  if (source.charAt(start) !== '[') return null;
  const labelEnd = source.indexOf(']', start + 1);
  if (labelEnd < 0 || source.charAt(labelEnd + 1) !== '(') return null;
  const targetEnd = source.indexOf(')', labelEnd + 2);
  if (targetEnd < 0) return null;
  return {
    label: source.slice(start + 1, labelEnd),
    target: source.slice(labelEnd + 2, targetEnd),
    end: targetEnd + 1,
  };
}
