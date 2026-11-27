// Matrix view: the book card context menu open (the "..." button). Rules: rect-overlap, blank-control.
import { defineView } from '../view-registry.mjs';
import { libraryMenuPrepare } from './_state.mjs';

export default defineView({
  id: 'library-menu-card',
  nsQuery: 'view=library&menu=card',
  data: 'seeded',
  geometries: 'all',
  prepare: libraryMenuPrepare('card'),
});
