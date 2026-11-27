/**
 * EPUB highlights: from `annotation_list` rows filters those carrying a `type:'epub'`
 * locator. The store is untrusted input; a broken row is silently skipped.
 */
import type { AnnotationSummary } from '../../ipc';
import { parseEpubLocatorJson, type EpubLocator } from './locator';

export interface LoadedEpubHighlight {
  summary: AnnotationSummary;
  locator: EpubLocator;
}

export function epubHighlightsFromAnnotations(
  annotations: readonly AnnotationSummary[],
): LoadedEpubHighlight[] {
  const loaded: LoadedEpubHighlight[] = [];
  for (const summary of annotations) {
    if (summary.kind !== 'highlight') continue;
    const locator = parseEpubLocatorJson(summary.locator_json);
    if (locator === null) continue;
    loaded.push({ summary, locator });
  }
  return loaded;
}
