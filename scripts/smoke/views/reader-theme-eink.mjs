// Matrix view: reading theme "eink". Rule: page-theme.
import { defineView } from '../view-registry.mjs';
import { readingThemePrepare } from './_state.mjs';

export default defineView({
  id: 'reader-theme-eink',
  nsQuery: 'view=reader&rt=eink',
  data: 'seeded',
  prepare: readingThemePrepare('eink'),
});
