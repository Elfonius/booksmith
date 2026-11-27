import { describe, expect, it } from 'vitest';

import { createMockIpc } from './index';
import generatedRootsJobStatus from './generated/RootsJobStatus.ts?raw';
import generatedScanSummary from './generated/ScanSummary.ts?raw';
import generatedRestorePreview from './generated/RestorePreview.ts?raw';
import generatedRelinkSuggestion from './generated/RelinkSuggestion.ts?raw';
import generatedLibraryRootInfo from './generated/LibraryRootInfo.ts?raw';
import portableRust from '../../crates/booksmith-core/src/portable.rs?raw';

describe('Taşınabilir oda mock ve sözleşme (ADR-059)', () => {
  it('tarama işi iskeletten özete, onaydan sonra içe aktarmadan bitişe ilerler', async () => {
    const ipc = createMockIpc();
    const started = await ipc.call('roots_scan_start', { grant: 'C:\\Kitaplar', rootId: null });
    expect(started.phase).toBe('scanning');
    expect((await ipc.call('roots_job_status', { jobId: started.job_id })).phase).toBe('scanning');
    const ready = await ipc.call('roots_job_status', { jobId: started.job_id });
    expect(ready.phase).toBe('ready');
    expect(ready.summary?.found).toBe(
      (ready.summary?.new ?? 0) +
        (ready.summary?.known ?? 0) +
        (ready.summary?.duplicates ?? 0) +
        (ready.summary?.moved ?? 0) +
        (ready.summary?.corrupt ?? 0),
    );
    expect(await ipc.call('roots_list')).toEqual([]);
    await ipc.call('roots_scan_import', { jobId: started.job_id });
    await ipc.call('roots_job_status', { jobId: started.job_id });
    const done = await ipc.call('roots_job_status', { jobId: started.job_id });
    expect(done.phase).toBe('done');
    expect((await ipc.call('roots_list')).length).toBe(1);
  });

  it('içe aktarma özet hazır olmadan reddedilir; ağ yolu ve göreli yol G/Ç öncesi reddedilir', async () => {
    const ipc = createMockIpc();
    const started = await ipc.call('roots_scan_start', { grant: 'C:\\K', rootId: null });
    await expect(ipc.call('roots_scan_import', { jobId: started.job_id })).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    await expect(
      ipc.call('roots_scan_start', { grant: '\\\\sunucu\\pay', rootId: null }),
    ).rejects.toMatchObject({ code: 'network-path' });
    await expect(
      ipc.call('roots_scan_start', { grant: 'kitaplar', rootId: null }),
    ).rejects.toMatchObject({
      code: 'not-absolute',
    });
  });

  it('üretilmiş TS tipleri Rust alanlarıyla birebir (tek kaynak)', () => {
    expect(generatedRootsJobStatus).toContain('phase: string');
    expect(generatedRootsJobStatus).toContain('total: number | null');
    expect(generatedScanSummary).toContain('duplicates: number');
    expect(generatedScanSummary).toContain('truncated: boolean');
    expect(generatedRestorePreview).toContain('needs_migration: boolean');
    expect(generatedRelinkSuggestion).toContain('path: string');
    expect(generatedLibraryRootInfo).toContain('reachable: boolean');
    for (const name of [
      'LibraryRootInfo',
      'RootNewFound',
      'ScanSample',
      'ScanSummary',
      'RootsJobStatus',
      'RelinkSuggestion',
      'RestorePreview',
      'RestoreResult',
    ]) {
      expect(portableRust).toContain(`pub struct ${name}`);
    }
  });
});
