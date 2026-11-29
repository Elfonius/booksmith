/**
 * Opens the reader engine by format (the single dispatch point).
 *
 * `Reader` and the library metadata queue get the engine from here; none of them imports a
 * format's engine module directly. Engine modules are loaded dynamically: the library
 * does not download PDF.js or an image engine on first paint.
 *
 * Adding a format: a row in `READER_FORMATS` + a branch in `openReaderEngine`
 * (`docs/architecture.md` "Format-addition pattern"). Which extensions can be opened is
 * in `BOOK_PICKER_EXTENSIONS` (`src/ipc/index.ts`) and Rust `SUPPORTED_EXT`.
 */

import type { Ipc } from '../ipc';
import { ReaderEngineError, bsassetAssetUrl, type ReaderEngine, type ReaderKind } from './engine';

/** `books.format` values that have a reader, and the engine family (locator type). */
export const READER_FORMATS: Readonly<Record<string, ReaderKind>> = {
  pdf: 'pdf',
  epub: 'epub',
  cbz: 'comic',
  // CBR uses the same comic engine; Rust recognizes from the signature whether the archive is ZIP/RAR.
  cbr: 'comic',
  // TXT, MD and DOCX carry the same `books.format = 'text'` value; `text_info.markdown`
  // says which render path to use (DOCX is converted to Markdown in Rust).
  text: 'text',
};

/** Is there a reader engine for the `books.format` value? */
export function hasReader(format: string): boolean {
  return Object.hasOwn(READER_FORMATS, format);
}

/** Engine family (locator `type`); `null` for a format with no reader. */
export function readerKindOf(format: string): ReaderKind | null {
  return Object.hasOwn(READER_FORMATS, format) ? (READER_FORMATS[format] ?? null) : null;
}

export interface OpenableBook {
  id: string;
  format: string;
}

/** The IPC face the engine needs (only `call`). */
export type EngineIpc = Pick<Ipc, 'call'>;

/**
 * Opens the book with the engine suited to its format. A format with no reader
 * throws a `ReaderEngineError` with code `unsupported-format` (no silent swallowing).
 */
export async function openReaderEngine(book: OpenableBook, ipc: EngineIpc): Promise<ReaderEngine> {
  switch (readerKindOf(book.format)) {
    case 'pdf': {
      const { openPdf } = await import('./pdf/engine');
      return openPdf(book.id);
    }
    case 'epub': {
      // Rust resolves OPF/spine/nav; chapter XHTML arrives one at a time.
      const info = await ipc.call('epub_info', { bookId: book.id });
      const { openEpub } = await import('./epub/engine');
      return openEpub(
        book.id,
        info,
        async (spine) => {
          const chapter = await ipc.call('epub_chapter', { bookId: book.id, spine });
          return chapter;
        },
        {
          // The book's own CSS file comes via `bsasset`; an error = no publisher style.
          loadStyle: async (assetId) => {
            const response = await fetch(bsassetAssetUrl(book.id, assetId));
            return response.ok ? await response.text() : '';
          },
        },
      );
    }
    case 'comic': {
      // Rust recognizes the archive (page count, ComicInfo); page bytes stream from the protocol.
      const info = await ipc.call('comic_info', { bookId: book.id });
      const { openComic } = await import('./comic/engine');
      const { startComicDiagnostics } = await import('./comic/diagnostics');
      // Page/heap measurements go to the local log; the session marker is cleared on a clean close.
      const diagnostics = startComicDiagnostics(ipc);
      const opened = openComic(book.id, info, undefined, {
        onPageMetrics: (metrics) => diagnostics.onPageMetrics(metrics),
      });
      return {
        ...opened,
        close: async () => {
          diagnostics.stop();
          await opened.close();
        },
      };
    }
    case 'text': {
      // Rust recognizes the file once; page text arrives one at a time over typed IPC.
      const info = await ipc.call('text_info', { bookId: book.id });
      const { openText } = await import('./text/engine');
      return openText(book.id, info, async (page) => {
        const result = await ipc.call('text_page', { bookId: book.id, page });
        return result.text;
      });
    }
    default:
      throw new ReaderEngineError('unsupported-format', 'This format cannot be opened yet.');
  }
}
