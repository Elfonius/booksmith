import type { MessageKey } from '../i18n';

/**
 * IPC error code → translation key. Single source: the reader error curtain (Reader) and
 * open notifications (Library "Add book", OpenRequests/CLI) read from this map;
 * no copies. The code is not shown raw to the user; an unknown code falls to a generic text.
 */
const ERROR_KEYS: Readonly<Record<string, MessageKey>> = {
  password: 'error.password',
  'invalid-pdf': 'error.invalid-pdf',
  'missing-pdf': 'error.missing-pdf',
  'http-error': 'error.http-error',
  'pdf-http': 'error.pdf-http',
  'no-host': 'error.no-host',
  'not-found': 'error.not-found',
  'invalid-locator': 'error.invalid-locator',
  'invalid-argument': 'error.invalid-argument',
  /** Page-note uniqueness: the UI opens the existing note. */
  conflict: 'error.conflict',
  aborted: 'error.aborted',
  'pdf-open': 'error.pdf-open',
  'unsupported-format': 'error.unsupported-format',
  'unsupported-extension': 'error.unsupported-extension',
  // Comic (CBZ) archive and image errors (Rust `AdapterError::code`, engine codes).
  'invalid-archive': 'error.invalid-archive',
  'unsupported-archive': 'error.unsupported-archive',
  'archive-limit': 'error.archive-limit',
  'encrypted-epub': 'error.encrypted-epub',
  'no-chapters': 'error.no-chapters',
  'no-pages': 'error.no-pages',
  // CBR (RAR) and DOCX open errors.
  'encrypted-archive': 'error.encrypted-archive',
  'multivolume-archive': 'error.multivolume-archive',
  'invalid-document': 'error.invalid-document',
  'encrypted-document': 'error.encrypted-document',
  'text-too-large': 'error.text-too-large',
  'empty-text': 'error.empty-text',
  'text-encoding': 'error.text-encoding',
  'not-an-image': 'error.not-an-image',
  'image-too-large': 'error.image-too-large',
  'image-decode': 'error.image-decode',
  'page-http': 'error.pdf-http',
  'alternate-stream': 'error.alternate-stream',
  'network-path': 'error.network-path',
  'device-path': 'error.device-path',
  'not-absolute': 'error.not-absolute',
  'missing-file': 'error.missing-file',
  'not-a-file': 'error.not-a-file',
  'io-error': 'error.io-error',
  'too-long': 'error.too-long',
  'too-many-paths': 'error.too-many-paths',
  'invalid-encoding': 'error.invalid-encoding',
  // Portable room: adding a folder, relinking, restoring from a backup.
  'not-a-folder': 'error.not-a-folder',
  busy: 'error.busy',
  'root-unreachable': 'error.root-unreachable',
  'relink-mismatch': 'error.relink-mismatch',
  'relink-taken': 'error.relink-taken',
  'relink-not-missing': 'error.relink-not-missing',
  'backup-not-found': 'error.backup-not-found',
  'backup-too-new': 'error.backup-too-new',
  'backup-invalid': 'error.backup-invalid',
  'restore-failed': 'error.restore-failed',
  'restore-safety-failed': 'error.restore-safety-failed',
  internal: 'error.internal',
  // Apprentice provider layer (`booksmith_core::ai::AiErrorCode`): field-less, leak-free codes.
  'ai-disabled': 'error.ai-disabled',
  'ai-no-provider': 'error.ai-no-provider',
  'ai-no-key': 'error.ai-no-key',
  'ai-network': 'error.ai-network',
  'ai-auth': 'error.ai-auth',
  'ai-quota': 'error.ai-quota',
  'ai-rate-limit': 'error.ai-rate-limit',
  'ai-server': 'error.ai-server',
  'ai-timeout': 'error.ai-timeout',
  'ai-invalid-response': 'error.ai-invalid-response',
  'ai-filtered': 'error.ai-filtered',
  'ai-bad-request': 'error.ai-bad-request',
  'ai-cancelled': 'error.ai-cancelled',
  'ai-key-store': 'error.ai-key-store',
  'ai-policy-blocked': 'error.ai-policy-blocked',
  'ai-spoiler-bound': 'error.ai-spoiler-bound',
};

/** Translation key of the error code; an unrecognized code (including prototype names) is `error.unknown`. */
export function errorKeyOf(code: string): MessageKey {
  if (!Object.hasOwn(ERROR_KEYS, code)) return 'error.unknown';
  return ERROR_KEYS[code] ?? 'error.unknown';
}
