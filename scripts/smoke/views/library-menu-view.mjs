// Matrix view: the View menu open (density/scene). Rules: rect-overlap, blank-control.
import { defineView } from '../view-registry.mjs';
import { libraryMenuPrepare } from './_state.mjs';

export default defineView({
  id: 'library-menu-view',
  nsQuery: 'view=library&menu=view',
  data: 'seeded',
  geometries: 'all',
  prepare: libraryMenuPrepare('view'),
});
