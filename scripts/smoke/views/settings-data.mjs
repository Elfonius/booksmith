// The settings-data screen (library data with synthetic books; unregistered surfaces are captured in the empty state).
import { defineView } from '../view-registry.mjs';
import { openScreen } from './_screen.mjs';

export default defineView({
  id: 'settings-data',
  nsQuery: 'view=settings&tab=data',
  data: 'seeded',
  async prepare(ctx) {
    await openScreen(ctx, 'view=settings&tab=data', null);
  },
});
