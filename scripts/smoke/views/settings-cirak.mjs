// The settings-cirak screen (library data with synthetic books; unregistered surfaces are captured in the empty state).
import { defineView } from '../view-registry.mjs';
import { openScreen } from './_screen.mjs';

export default defineView({
  id: 'settings-cirak',
  nsQuery: 'view=settings&tab=cirak',
  data: 'seeded',
  async prepare(ctx) {
    await openScreen(ctx, 'view=settings&tab=cirak', null);
  },
});
