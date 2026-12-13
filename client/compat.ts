/** Browser feature detection (Req 1.2, 1.4). */

export type FeatureName = 'WebSocket' | 'Gamepad API' | 'localStorage' | 'Canvas/WebGL' | 'Typed arrays (Uint8Array/DataView)';

export interface CompatResult {
  ok: boolean;
  missing: FeatureName[];
}

/** Minimal environment surface so detection can be tested without a browser. */
export interface CompatEnv {
  WebSocket?: unknown;
  navigator?: { getGamepads?: unknown };
  /** Returns the storage object, or throws/returns undefined when unavailable. */
  getLocalStorage?: () => unknown;
  /** Returns true when a 2D or WebGL context can be created. */
  canvasSupported?: () => boolean;
  Uint8Array?: unknown;
  DataView?: unknown;
}

function defaultCanvasSupported(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    if (typeof canvas.getContext !== 'function') return false;
    return !!(canvas.getContext('2d') ?? canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

function browserEnv(): CompatEnv {
  const g = globalThis as Record<string, unknown>;
  return {
    WebSocket: g['WebSocket'],
    navigator: typeof navigator !== 'undefined' ? navigator : undefined,
    getLocalStorage: () => (typeof localStorage !== 'undefined' ? localStorage : undefined),
    canvasSupported: defaultCanvasSupported,
    Uint8Array: g['Uint8Array'],
    DataView: g['DataView'],
  };
}

/** Checks every required feature and returns the list of missing ones. Never throws. */
export function detectFeatures(env: CompatEnv = browserEnv()): CompatResult {
  const missing: FeatureName[] = [];

  if (typeof env.WebSocket !== 'function') missing.push('WebSocket');

  if (!env.navigator || typeof env.navigator.getGamepads !== 'function') missing.push('Gamepad API');

  let storageOk = false;
  try {
    const s = env.getLocalStorage?.();
    storageOk = !!s;
  } catch {
    storageOk = false; // access can throw when storage is blocked
  }
  if (!storageOk) missing.push('localStorage');

  let canvasOk = false;
  try {
    canvasOk = env.canvasSupported ? env.canvasSupported() : false;
  } catch {
    canvasOk = false;
  }
  if (!canvasOk) missing.push('Canvas/WebGL');

  if (typeof env.Uint8Array !== 'function' || typeof env.DataView !== 'function') {
    missing.push('Typed arrays (Uint8Array/DataView)');
  }

  return { ok: missing.length === 0, missing };
}

/** Plain-text message listing the missing features. */
export function formatMissingFeatures(missing: readonly FeatureName[]): string {
  if (missing.length === 0) return '';
  return `Your browser does not support the features required to play:\n${missing.map((m) => `- ${m}`).join('\n')}`;
}

/** Renders the missing-feature list into `container` (as a heading plus a <ul>). */
export function renderMissingFeatures(container: HTMLElement, missing: readonly FeatureName[]): void {
  const doc = container.ownerDocument;
  container.textContent = '';
  const p = doc.createElement('p');
  p.textContent = 'Your browser does not support the features required to play:';
  const ul = doc.createElement('ul');
  for (const name of missing) {
    const li = doc.createElement('li');
    li.textContent = name;
    ul.appendChild(li);
  }
  container.appendChild(p);
  container.appendChild(ul);
}

/**
 * Runs the check before the game loads. Returns true when the game may start;
 * otherwise displays the missing features in `container` and returns false.
 */
export function checkCompat(container: HTMLElement, env?: CompatEnv): boolean {
  const result = detectFeatures(env);
  if (!result.ok) renderMissingFeatures(container, result.missing);
  return result.ok;
}
