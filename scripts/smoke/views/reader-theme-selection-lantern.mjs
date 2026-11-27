// Matrix view: selected text in the Lantern theme. Rule: selected-distinct (selection color vs page fit).
import { defineView } from '../view-registry.mjs';
import { readingThemePrepare } from './_state.mjs';

export default defineView({
  id: 'reader-theme-selection-lantern',
  nsQuery: 'view=reader&rt=lantern&sel=1',
  data: 'seeded',
  prepare: readingThemePrepare('lantern', { selection: true }),
});
