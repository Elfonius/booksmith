// Matrix view: the Filters menu open. Rules: rect-overlap (with the open-layer exemption), blank-control.
import { defineView } from '../view-registry.mjs';
import { libraryMenuPrepare } from './_state.mjs';

export default defineView({
  id: 'library-menu-filters',
  nsQuery: 'view=library&menu=filters',
  data: 'seeded',
  geometries: 'all',
  prepare: libraryMenuPrepare('filters'),
});
