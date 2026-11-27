// Matrix view: reading theme "lantern". Rule: page-theme.
import { defineView } from '../view-registry.mjs';
import { readingThemePrepare } from './_state.mjs';

export default defineView({
  id: 'reader-theme-lantern',
  nsQuery: 'view=reader&rt=lantern',
  data: 'seeded',
  prepare: readingThemePrepare('lantern'),
});
