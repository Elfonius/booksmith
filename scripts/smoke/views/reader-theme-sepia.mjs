// Matrix view: reading theme "sepia". Rule: page-theme.
import { defineView } from '../view-registry.mjs';
import { readingThemePrepare } from './_state.mjs';

export default defineView({
  id: 'reader-theme-sepia',
  nsQuery: 'view=reader&rt=sepia',
  data: 'seeded',
  prepare: readingThemePrepare('sepia'),
});
