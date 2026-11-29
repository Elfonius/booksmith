/**
 * Client-side part of the diagnostic text: GPU string, DPR, window size and the acceleration setting.
 * It contains no file paths or book titles. Rust `diag_report` joins it with the version/OS/WebView2
 * and recent log lines; no network is involved.
 */

/** Hardware acceleration setting key (same as Rust `diag::HW_ACCEL_SETTING`). */
export const HW_ACCEL_SETTING_KEY = 'app.hardwareAcceleration';

/** WebGL `UNMASKED_RENDERER` from a 1x1 canvas; `unavailable` if it cannot be read. */
export function gpuRenderer(): string {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const gl = canvas.getContext('webgl') ?? canvas.getContext('experimental-webgl');
    if (gl === null || !(gl instanceof WebGLRenderingContext)) return 'unavailable';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const value =
      ext === null ? gl.getParameter(gl.RENDERER) : gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    return typeof value === 'string' && value !== '' ? value : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** Renderer JS heap (Chromium-only `performance.memory`); MiB, or `null` when unavailable. */
export function jsHeapMiB(): number | null {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;
  const used = memory?.usedJSHeapSize;
  return typeof used === 'number' ? Math.round(used / 1048576) : null;
}

export function clientReport(hardwareAcceleration: boolean): string {
  const heap = jsHeapMiB();
  return [
    `GPU: ${gpuRenderer()}`,
    `Hardware acceleration setting: ${hardwareAcceleration ? 'on' : 'off'}`,
    `DPR: ${window.devicePixelRatio} Window: ${window.innerWidth}x${window.innerHeight}`,
    `JS heap: ${heap === null ? 'n/a' : `${heap} MiB`}`,
  ].join('\n');
}
