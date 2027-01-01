export class ApiError extends Error {
  status: number;
  data: unknown;

  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

type ShellInfo = { nodePort?: number; sidecarPort?: number; token?: string; apiBase?: string };

function shellInfo(): ShellInfo | undefined {
  return (window as unknown as { __DUNNELENS__?: ShellInfo }).__DUNNELENS__;
}

export function getApiBaseUrl(): string {
  let dunnelens = shellInfo();
  // Tablet/phone reader companion: the API is the app's own URL scheme (src-tauri/src/mobile).
  // iOS serves it as dlapi://localhost, Android as http://dlapi.localhost.
  if (typeof dunnelens?.apiBase === 'string' && /^(dlapi:\/\/localhost|http:\/\/dlapi\.localhost)$/.test(dunnelens.apiBase)) {
    return dunnelens.apiBase;
  }
  if (!dunnelens?.nodePort) {
    try {
      const cached = sessionStorage.getItem('dunnelens_ports');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed?.nodePort) {
          (window as unknown as { __DUNNELENS__?: unknown }).__DUNNELENS__ = parsed;
          dunnelens = parsed;
        }
      }
    } catch {}
  }
  if (dunnelens?.nodePort) {
    return `http://127.0.0.1:${dunnelens.nodePort}`;
  }
  return '';
}

export function apiUrl(endpoint: string): string {
  const base = getApiBaseUrl();
  const clean = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${base}${clean}`;
}

/** Per-launch API token injected by the desktop shell (absent in browser dev mode). */
export function getAuthToken(): string | undefined {
  getApiBaseUrl(); // restores __DUNNELENS__ from sessionStorage after a webview reload
  const token = shellInfo()?.token;
  return typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) ? token : undefined;
}

/** Returns `headers` with the Authorization header added when a token is available. */
export function withAuth(headers?: HeadersInit): Headers {
  const h = new Headers(headers);
  const token = getAuthToken();
  if (token && !h.has('Authorization')) h.set('Authorization', `Bearer ${token}`);
  return h;
}

const ANDROID_API_BASE = 'http://dlapi.localhost';

type BridgeInvoke = (cmd: string, args: Record<string, unknown>) => Promise<{ status: number; body: string }>;

function bridgeInvoke(): BridgeInvoke | undefined {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: BridgeInvoke } }).__TAURI_INTERNALS__;
  return typeof internals?.invoke === 'function' ? internals.invoke : undefined;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * The Android WebView never hands a request body to the app's own URL scheme, so on Android a
 * request with a body (importing a bundle, saving reading progress) goes over Tauri's IPC to the
 * same handler instead (src-tauri/src/mobile, dlapi_request). Everything else stays a fetch().
 */
async function viaShellBridge(url: string, init: RequestInit): Promise<Response> {
  const invoke = bridgeInvoke();
  if (!invoke) throw new Error('The app shell is not ready yet.');
  const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
  const path = url.slice(ANDROID_API_BASE.length);
  const res = await invoke('dlapi_request', { method: init.method ?? 'POST', path, body: toBase64(bytes) });
  const empty = res.status === 204 || res.status === 205 || res.status === 304;
  return new Response(empty ? null : res.body, { status: res.status, headers: { 'Content-Type': 'application/json' } });
}

function needsShellBridge(url: string, init: RequestInit): boolean {
  const method = (init.method ?? 'GET').toUpperCase();
  return init.body != null && method !== 'GET' && method !== 'HEAD' && url.startsWith(`${ANDROID_API_BASE}/`);
}

/** fetch(), except for requests the Android WebView would send without their body. */
function shellFetch(url: string, init: RequestInit): Promise<Response> {
  return needsShellBridge(url, init) ? viaShellBridge(url, init) : fetch(url, init);
}

/** fetch() against the local API, with the auth token attached. */
export function apiFetch(endpoint: string, init: RequestInit = {}): Promise<Response> {
  return shellFetch(apiUrl(endpoint), { ...init, headers: withAuth(init.headers) });
}

/**
 * URL for an EventSource stream. EventSource cannot send headers, so the token travels
 * as ?t= (the backend accepts it only on text/event-stream requests).
 */
export function sseUrl(endpoint: string): string {
  const url = apiUrl(endpoint);
  const token = getAuthToken();
  if (!token) return url;
  return `${url}${url.includes('?') ? '&' : '?'}t=${token}`;
}

export async function apiClient<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const path = endpoint.startsWith('/') ? endpoint : `/api/${endpoint}`;
  const url = apiUrl(path);

  const headers = withAuth(options.headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await shellFetch(url, { ...options, headers });

  if (!response.ok) {
    let errorData: unknown = null;
    try {
      errorData = await response.json();
    } catch {
      // response body was not valid JSON
    }

    let message = `Request failed with status ${response.status}`;
    if (errorData && typeof errorData === 'object' && 'error' in errorData) {
      const errObj = errorData as { error?: string | { message?: string } };
      if (typeof errObj.error === 'string') {
        message = errObj.error;
      } else if (errObj.error && typeof errObj.error.message === 'string') {
        message = errObj.error.message;
      }
    }

    throw new ApiError(message, response.status, errorData);
  }

  return response.json() as Promise<T>;
}

export async function apiGet<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  return apiClient<T>(endpoint, { ...options, method: 'GET' });
}

export async function getClientConfig() {
  return apiGet<{ maxImportSizeMB: number }>('/api/config/client');
}

