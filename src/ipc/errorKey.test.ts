import { describe, expect, it } from 'vitest';

import rustAiSource from '../../crates/booksmith-core/src/ai.rs?raw';
import { en } from '../i18n/en';
import { tr } from '../i18n/tr';
import { errorKeyOf } from './errorKey';

describe('IPC hata kodu → çeviri anahtarı (tek kaynak)', () => {
  it('maps the open-path rejection codes to their own messages', () => {
    expect(errorKeyOf('unsupported-extension')).toBe('error.unsupported-extension');
    expect(errorKeyOf('alternate-stream')).toBe('error.alternate-stream');
    expect(errorKeyOf('network-path')).toBe('error.network-path');
  });

  it('falls back to the generic message for unknown or prototype codes', () => {
    expect(errorKeyOf('bogus-code')).toBe('error.unknown');
    expect(errorKeyOf('constructor')).toBe('error.unknown');
  });

  it('maps every Çırak provider error code to its own message, never the generic one', () => {
    for (const code of ['ai-disabled', 'ai-auth', 'ai-spoiler-bound', 'ai-policy-blocked']) {
      expect(errorKeyOf(code)).toBe(`error.${code}`);
    }
  });

  it('every error code the Rust AI layer can send has its own translated message', () => {
    // Drift guard: every `ai-*` code in `AiErrorCode::code()` must be mapped here.
    const rustCodes = [...rustAiSource.matchAll(/=> "(ai-[a-z-]+)"/g)].map(
      (match) => match[1] ?? '',
    );
    expect(rustCodes.length).toBeGreaterThanOrEqual(15);
    for (const code of rustCodes) {
      const key = errorKeyOf(code);
      expect(key, code).not.toBe('error.unknown');
      expect(en[key], key).toBeTruthy();
      expect(tr[key], key).toBeTruthy();
    }
  });

  it('every mapped key exists in both dictionaries', () => {
    const codes = [
      'unsupported-extension',
      'alternate-stream',
      'network-path',
      'device-path',
      'not-absolute',
      'missing-file',
      'not-a-file',
      'io-error',
      'too-long',
      'too-many-paths',
      'invalid-encoding',
      'internal',
      'unsupported-format',
      'not-found',
      'invalid-argument',
      'ai-disabled',
      'ai-no-provider',
      'ai-no-key',
      'ai-network',
      'ai-auth',
      'ai-quota',
      'ai-rate-limit',
      'ai-server',
      'ai-timeout',
      'ai-invalid-response',
      'ai-filtered',
      'ai-bad-request',
      'ai-cancelled',
      'ai-key-store',
      'ai-policy-blocked',
      'ai-spoiler-bound',
    ];
    for (const code of codes) {
      const key = errorKeyOf(code);
      expect(en[key], key).toBeTruthy();
      expect(tr[key], key).toBeTruthy();
    }
  });
});
