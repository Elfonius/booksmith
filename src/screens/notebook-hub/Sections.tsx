/**
 * Section selector strip of the Notebook pages screen: Book pages · Reading log · Linked
 * pages. Book pages and the log are DERIVED views (filled even when the Apprentice is off); linked pages
 * are the linked pages the Apprentice/user writes. The selection stays on screen; it is not written to the address.
 */

import type { ReactNode } from 'react';

import { t, type MessageKey } from '../../i18n';
import '../../styles/notebook.css';

export const NOTEBOOK_SECTIONS = ['books', 'journal', 'linked'] as const;
export type NotebookSection = (typeof NOTEBOOK_SECTIONS)[number];

const LABEL: Record<NotebookSection, MessageKey> = {
  books: 'nb.section.books',
  journal: 'nb.section.journal',
  linked: 'nb.section.linked',
};

export function SectionBar({
  section,
  onSection,
}: {
  section: NotebookSection;
  onSection: (next: NotebookSection) => void;
}): ReactNode {
  return (
    <div className="bs-seg bs-nbd-sections" role="group" aria-label={t('nb.section.label')}>
      {NOTEBOOK_SECTIONS.map((value) => (
        <button
          key={value}
          type="button"
          className="bs-chip"
          aria-pressed={section === value ? 'true' : 'false'}
          data-section={value}
          onClick={() => onSection(value)}
        >
          {t(LABEL[value])}
        </button>
      ))}
    </div>
  );
}
