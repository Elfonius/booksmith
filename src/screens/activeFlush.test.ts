import { describe, expect, it } from 'vitest';

import { flushAll, registerFlush } from './activeFlush';

describe('flushAll (A13)', () => {
  it('kayıt yokken hemen çözülür', async () => {
    await expect(flushAll()).resolves.toBeUndefined();
  });

  it('kayıtlı saver bitene kadar bekler', async () => {
    let finish: () => void = () => undefined;
    let done = false;
    const unregister = registerFlush(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const flushing = flushAll().then(() => {
      done = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(done, 'saver bitmeden flushAll dönmemeli').toBe(false);
    finish();
    await flushing;
    expect(done).toBe(true);
    unregister();
  });

  it('kaydı silinen saver artık çağrılmaz', async () => {
    let calls = 0;
    const unregister = registerFlush(async () => {
      calls += 1;
    });
    await flushAll();
    unregister();
    await flushAll();
    expect(calls).toBe(1);
  });

  it('hata yutulmaz ama diğer saverlar yine de boşaltılır', async () => {
    let otherFlushed = false;
    const offBad = registerFlush(() => Promise.reject(new Error('disk full')));
    const offGood = registerFlush(async () => {
      otherFlushed = true;
    });
    await expect(flushAll()).rejects.toThrow('disk full');
    expect(otherFlushed).toBe(true);
    offBad();
    offGood();
  });

  it('eşzamanlı fırlatan saver da reddedilen söz olur', async () => {
    const off = registerFlush(() => {
      throw new Error('sync boom');
    });
    await expect(flushAll()).rejects.toThrow('sync boom');
    off();
  });
});
