// Matrix view: reading theme "dark". Rule: page-theme.
import { defineView } from '../view-registry.mjs';
import { readingThemePrepare } from './_state.mjs';

export default defineView({
  id: 'reader-theme-dark',
  nsQuery: 'view=reader&rt=dark',
  data: 'seeded',
  prepare: readingThemePrepare('dark'),
});
