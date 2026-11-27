// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { renderMarkdown, renderPlainText } from './markdown';

const textCss = readFileSync(resolve(process.cwd(), 'src/readers/text/text.css'), 'utf8');
const readerCss = readFileSync(resolve(process.cwd(), 'src/styles/reader.css'), 'utf8');

describe('renderMarkdown: güvenli biçimlendirme', () => {
  it('başlık, paragraf, kalın/italik, kod, liste, alıntı ve çizgi üretir', () => {
    const rendered = renderMarkdown(
      [
        '# Başlık',
        '',
        'Düz **kalın** ve *italik* ile `kod`.',
        '',
        '- bir',
        '- iki',
        '',
        '> alıntı',
        '',
        '---',
        '',
        '```',
        'satır 1',
        'satır 2',
        '```',
      ].join('\n'),
    );
    const root = rendered.root;
    expect(root.querySelector('h1')?.textContent).toBe('Başlık');
    expect(root.querySelector('strong')?.textContent).toBe('kalın');
    expect(root.querySelector('em')?.textContent).toBe('italik');
    expect(root.querySelector('code')?.textContent).toBe('kod');
    expect([...root.querySelectorAll('li')].map((node) => node.textContent)).toEqual([
      'bir',
      'iki',
    ]);
    expect(root.querySelector('blockquote')?.textContent).toContain('alıntı');
    expect(root.querySelector('hr')).not.toBeNull();
    expect(root.querySelector('pre')?.textContent).toContain('satır 1');
    expect(rendered.text).toContain('Düz kalın ve italik ile kod.');
  });

  it('bağlantıyı tıklanamaz metin + adres olarak yazar, görseli alt metinle gösterir', () => {
    const rendered = renderMarkdown(
      '[BookSmith](https://example.com/a?b=1) ve ![kapak](http://example.com/x.png)',
    );
    expect(rendered.root.querySelector('a')).toBeNull();
    expect(rendered.text).toContain('BookSmith (https://example.com/a?b=1)');
    expect(rendered.text).toContain('[image: kapak]');
    expect(rendered.root.querySelector('img')).toBeNull();
  });

  it('script, onerror, javascript: ve iframe çalışan düğüm üretmez', () => {
    const rendered = renderMarkdown(
      [
        '# Zararlı',
        '',
        '<script>alert(1)</script>',
        '<img src=x onerror="alert(2)">',
        '[tıkla](javascript:alert(3))',
        '<iframe src="https://evil.example"></iframe>',
        '<div onclick="alert(4)">düz metin</div>',
      ].join('\n'),
    );
    const root = rendered.root;
    expect(root.querySelector('script, iframe, img, a, object, embed, style, link')).toBeNull();
    for (const element of root.querySelectorAll('*')) {
      for (const attribute of element.attributes) {
        expect(attribute.name.startsWith('on'), attribute.name).toBe(false);
      }
    }
    expect(rendered.text).toContain('<script>alert(1)</script>');
    expect(rendered.text).toContain('onerror=');
    expect(rendered.text).toContain('javascript:alert(3)');
    expect(rendered.text).toContain('<iframe');
    expect(root.textContent).not.toContain('alert(1) çağrıldı');
  });

  it('ham HTML etiketi metin olarak görünür', () => {
    const rendered = renderMarkdown('<b>kalın değil</b> ve <span>düz</span>');
    expect(rendered.root.querySelector('b')).toBeNull();
    expect(rendered.root.querySelector('span.bs-text-link')).toBeNull();
    expect(rendered.text).toContain('<b>kalın değil</b>');
  });
});

describe('renderPlainText', () => {
  it('paragrafları korur ve sayfa metnine birebir eşlenir', () => {
    const source = 'Birinci paragraf.\n\nİkinci paragraf.';
    const rendered = renderPlainText(source);
    expect(rendered.text).toBe(source);
    expect([...rendered.root.querySelectorAll('p')].map((node) => node.textContent)).toEqual([
      'Birinci paragraf.',
      'İkinci paragraf.',
    ]);
    expect(rendered.spans.length).toBe(2);
  });

  it('tek satır sonlarını ve Türkçe karakterleri korur', () => {
    const rendered = renderPlainText('Işık\nİĞŞ');
    expect(rendered.text).toBe('Işık\nİĞŞ');
  });
});

describe('metin tipografisi', () => {
  it('H1 > H2 > H3 hiyerarşisini token ölçüleriyle kurar', () => {
    const rendered = renderMarkdown(['# Bir', '', '## İki', '', '### Üç'].join('\n'));
    expect([...rendered.root.querySelectorAll('h1, h2, h3')].map((node) => node.tagName)).toEqual([
      'H1',
      'H2',
      'H3',
    ]);
    // Every heading scales by the same font-size multiplier; bases are tokens.
    expect(textCss).toMatch(
      /\.bs-text-article h1\s*\{[^}]*var\(--bs-font-size-headline\)[\s\S]{0,120}?var\(--bs-text-font-scale/s,
    );
    expect(textCss).toMatch(
      /\.bs-text-article h2\s*\{[^}]*var\(--bs-font-size-title\)[\s\S]{0,120}?var\(--bs-text-font-scale/s,
    );
    expect(textCss).toMatch(
      /\.bs-text-article h3\s*\{[^}]*var\(--bs-font-size-reading\)[\s\S]{0,120}?var\(--bs-text-font-scale/s,
    );
    expect(textCss).toMatch(/\.bs-text-article\s*\{[^}]*--bs-text-font-scale:\s*1/s);
  });

  it('gövde okuma puntosu, satır aralığı ve başlık ritmi token tabanlıdır', () => {
    expect(textCss).toMatch(
      /\.bs-text-article\s*\{[^}]*font:\s*var\(--bs-font-weight-regular\)[^}]*var\(--bs-font-size-reading\)[^}]*var\(--bs-text-lh\)[^}]*var\(--bs-font-reading\)/s,
    );
    // Line spacing, measure and margin come from tokenized variables (default Balanced).
    expect(textCss).toMatch(/--bs-text-lh:\s*var\(--bs-line-height-reading\)/);
    expect(textCss).toMatch(/--bs-text-measure:\s*var\(--bs-size-reading-measure\)/);
    expect(textCss).toMatch(
      /\.bs-text-article\[data-bs-lines='relaxed'\]\s*\{[^}]*var\(--bs-line-height-reading-loose\)/s,
    );
    expect(textCss).toMatch(
      /\.bs-text-article\[data-bs-font='sans'\]\s*\{[^}]*--bs-font-reading:\s*var\(--bs-font-ui\)/s,
    );
    expect(textCss).toMatch(/\.bs-text-article h2\s*\{[^}]*margin-block:\s*1\.5em 0\.5em/s);
    expect(textCss).toMatch(/\.bs-text-article :is\(p, li, blockquote\)\s*\{[^}]*margin-block:/s);
    expect(textCss).toMatch(
      /\.bs-text-heading:first-child[\s\S]{0,120}?\{[^}]*margin-block-start:\s*0/s,
    );
  });

  it('kod bloğu ve uzun satırlar sayfayı taşırmadan kendi içinde kayar', () => {
    expect(textCss).toMatch(/\.bs-text-pre\s*\{[^}]*overflow-x:\s*auto;[^}]*white-space:\s*pre/s);
  });

  it('akışkan sayfa (TXT/MD/EPUB) dikeyde ortalanmaz; tek ortak kural üstten başlatır', () => {
    expect(readerCss).toMatch(
      /\.bs-rd\[data-bs-reflow='1'\] \.bs-rd-zoom-surface\s*\{[^}]*align-self:\s*flex-start;[^}]*margin-block:\s*0/s,
    );
    // The same rule does not cover the PDF/CBZ fixed-page surface: behavior is unchanged.
    expect(readerCss).not.toMatch(
      /\.bs-rd\[data-bs-kind='pdf'\] \.bs-rd-zoom-surface\s*\{[^}]*margin-block/s,
    );
    expect(readerCss).not.toMatch(
      /\.bs-rd\[data-bs-kind='comic'\] \.bs-rd-zoom-surface\s*\{[^}]*margin-block/s,
    );
  });
});

// Render contract of DOCX → Markdown output (Rust `docx.rs`): escaped markers stay
// text, bold+italic is written `__*x*__`, an image without alt text becomes `[image]`.
describe('renderMarkdown: DOCX çıktısı sözleşmesi', () => {
  it('kaçırılmış * _ ` [ ] ve satır başı işaretleri düz metin kalır', () => {
    const source = String.raw`\# başlık değil

\- liste değil

\1. numara değil

a \*yıldız\* \_alt\_ \`tık\` \[x\](y) back\\slash`;
    const rendered = renderMarkdown(source);
    expect(rendered.root.querySelector('h1')).toBeNull();
    expect(rendered.root.querySelector('ul, ol')).toBeNull();
    expect(rendered.root.querySelector('em, strong, code')).toBeNull();
    expect(rendered.text).toBe(
      '# başlık değil\n- liste değil\n1. numara değil\na *yıldız* _alt_ `tık` [x](y) back\\slash',
    );
  });

  it('kaçırılmış yıldız italiğin kapanışı sayılmaz', () => {
    const rendered = renderMarkdown(String.raw`*a\*b* ve **x\***`);
    expect(rendered.root.querySelector('em')?.textContent).toBe('a*b');
    expect(rendered.root.querySelector('strong')?.textContent).toBe('x*');
  });

  it('kalın+italik __*x*__ iç içe strong ve em üretir', () => {
    const rendered = renderMarkdown('önce __*ikisi*__ sonra');
    const strong = rendered.root.querySelector('strong');
    expect(strong?.querySelector('em')?.textContent).toBe('ikisi');
    expect(rendered.text).toBe('önce ikisi sonra');
  });

  it('alt metinsiz görsel [image] yazar; alt metinli eskisi gibi kalır', () => {
    const rendered = renderMarkdown('Şekil: ![](x)\n\n![kedi](x)');
    expect(rendered.text).toContain('Şekil: [image]');
    expect(rendered.text).toContain('[image: kedi]');
    expect(rendered.root.querySelector('img')).toBeNull();
  });

  it('ardışık liste satırları tek liste olur; sıralı liste ol, madde listesi ul', () => {
    const rendered = renderMarkdown('- elma\n  - kırmızı\n- armut\n\n1. bir\n1. iki');
    expect(rendered.root.querySelectorAll('ul')).toHaveLength(1);
    expect(rendered.root.querySelectorAll('ul > li')).toHaveLength(3);
    expect(rendered.root.querySelectorAll('ol > li')).toHaveLength(2);
  });

  it('tablo satırları okunur satırlar olarak tek paragrafta kalır', () => {
    const rendered = renderMarkdown('Ad | Yaş\nIşıl | 7');
    expect(rendered.root.querySelectorAll('p')).toHaveLength(1);
    expect(rendered.text).toBe('Ad | Yaş\nIşıl | 7');
  });
});
