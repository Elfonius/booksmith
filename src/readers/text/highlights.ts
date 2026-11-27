/**
 * Text highlights: from `annotation_list` rows filters only those carrying a `type:'text'`
 * locator (the PDF locator stays in `pdf/highlights.ts`).
 * The store is untrusted input; a broken row is silently skipped.
 */
import type { AnnotationSummary } from '../../ipc';
import { parseTextLocatorJson, type TextLocator } from './locator';

export interface LoadedTextHighlight {
  summary: AnnotationSummary;
  locator: TextLocator;
}

export function textHighlightsFromAnnotations(
  annotations: readonly AnnotationSummary[],
): LoadedTextHighlight[] {
  const loaded: LoadedTextHighlight[] = [];
  for (const summary of annotations) {
    if (summary.kind !== 'highlight') continue;
    const locator = parseTextLocatorJson(summary.locator_json);
    if (locator === null) continue;
    loaded.push({ summary, locator });
  }
  return loaded;
}
