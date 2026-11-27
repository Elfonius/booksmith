// Matrix view: reading theme "paper". Rule: page-theme (may be expected-green in the older build).
import { defineView } from '../view-registry.mjs';
import { readingThemePrepare } from './_state.mjs';

export default defineView({
  id: 'reader-theme-paper',
  nsQuery: 'view=reader&rt=paper',
  data: 'seeded',
  prepare: readingThemePrepare('paper'),
});
