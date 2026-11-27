// Matrix view: selected text in the dark theme. Rule: selected-distinct (selection color vs page fit).
import { defineView } from '../view-registry.mjs';
import { readingThemePrepare } from './_state.mjs';

export default defineView({
  id: 'reader-theme-selection-dark',
  nsQuery: 'view=reader&rt=dark&sel=1',
  data: 'seeded',
  prepare: readingThemePrepare('dark', { selection: true }),
});
