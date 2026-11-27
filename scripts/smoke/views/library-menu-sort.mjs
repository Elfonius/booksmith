// Matrix view: the Sort menu open. Rules: rect-overlap, blank-control.
import { defineView } from '../view-registry.mjs';
import { libraryMenuPrepare } from './_state.mjs';

export default defineView({
  id: 'library-menu-sort',
  nsQuery: 'view=library&menu=sort',
  data: 'seeded',
  geometries: 'all',
  prepare: libraryMenuPrepare('sort'),
});
