// The notes screen (library data with synthetic books; unregistered surfaces are captured in the empty state).
import { defineView } from '../view-registry.mjs';
import { openScreen } from './_screen.mjs';

export default defineView({
  id: 'notes',
  nsQuery: 'view=notes',
  data: 'seeded',
  async prepare(ctx) {
    await openScreen(ctx, 'view=notes', 'notebook');
  },
});
