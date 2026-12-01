import type {
  AlertRule,
  AppSettings,
  BootstrapPayload,
  FiveDayPoint,
  Holding,
  IntradayPoint,
  KlinePoint,
  SearchCandidate,
  WatchlistItem,
} from "./types";

declare global {
  interface Window {
    __ASHARE_API_BASE__?: string;
    __ASHARE_DESKTOP__?: boolean;
    __TAURI__?: {
      core?: {
        invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
      };
      event?: {
        listen: <T = unknown>(
          event: string,
          handler: (e: { payload: T }) => void
        ) => Promise<() => void>;
      };
    };
  }
}

export function getApiBase(): string {
  return window.__ASHARE_API_BASE__ || "";
}

export function isDesktopApp(): boolean {
  return Boolean(window.__ASHARE_DESKTOP__ || window.__TAURI__?.core?.invoke);
}

export async function invokeDesktop<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T | null> {
  const fn = window.__TAURI__?.core?.invoke;
  if (!fn) return null;
  return fn<T>(cmd, args);
}

export async function listenDesktopEvent<T = unknown>(
  event: string,
  handler: (payload: T) => void
): Promise<() => void> {
  const fn = window.__TAURI__?.event?.listen;
  if (!fn) return () => {};
  return fn<T>(event, (e) => handler(e.payload));
}

export function getWsUrl(passcode: string): string {
  const qs = passcode ? `?passcode=${encodeURIComponent(passcode)}` : "";
  const apiBase = getApiBase();
  if (apiBase) {
    const wsBase = apiBase.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
    return `${wsBase}/ws${qs}`;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws${qs}`;
}

const PASSCODE_STORAGE_KEY = "ashare_radar_passcode";

export function getStoredPasscode(): string {
  return localStorage.getItem(PASSCODE_STORAGE_KEY) || "";
}

export function setStoredPasscode(code: string): void {
  if (code) {
    localStorage.setItem(PASSCODE_STORAGE_KEY, code);
  } else {
    localStorage.removeItem(PASSCODE_STORAGE_KEY);
  }
}

export class UnauthorizedError extends Error {
  constructor(message = "需要局域网访问口令") {
    super(message);
  }
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const passcode = getStoredPasscode();
  if (passcode) {
    headers.set("X-Access-Passcode", passcode);
  }
  const resp = await fetch(`${getApiBase()}${url}`, { ...init, headers });
  if (resp.status === 401) {
    throw new UnauthorizedError();
  }
  if (!resp.ok) {
    let msg = `请求失败 (${resp.status})`;
    try {
      const data = await resp.json();
      if (data?.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return resp.json() as Promise<T>;
}

export const api = {
  verifyPasscode: (passcode: string) =>
    apiFetch<{ ok: boolean }>("/api/auth/verify", {
      method: "POST",
      body: JSON.stringify({ passcode }),
    }),
  bootstrap: () => apiFetch<BootstrapPayload>("/api/bootstrap"),
  search: (q: string) => apiFetch<SearchCandidate[]>(`/api/search?q=${encodeURIComponent(q)}`),
  intraday: (symbol: string) => apiFetch<IntradayPoint[]>(`/api/stocks/${encodeURIComponent(symbol)}/intraday`),
  intraday5d: (symbol: string) => apiFetch<FiveDayPoint[]>(`/api/stocks/${encodeURIComponent(symbol)}/intraday-5d`),
  kline: (symbol: string) => apiFetch<KlinePoint[]>(`/api/stocks/${encodeURIComponent(symbol)}/kline`),
  addWatchlist: (symbol: string, name?: string, group_name?: string) =>
    apiFetch<WatchlistItem>("/api/watchlist", {
      method: "POST",
      body: JSON.stringify({ symbol, name, group_name }),
    }),
  batchWatchlist: (codes: string, group_name?: string) =>
    apiFetch<{ added: WatchlistItem[]; invalid: string[] }>("/api/watchlist/batch", {
      method: "POST",
      body: JSON.stringify({ codes, group_name }),
    }),
  reorderWatchlist: (symbols: string[]) =>
    apiFetch<{ ok: boolean }>("/api/watchlist/reorder", {
      method: "PUT",
      body: JSON.stringify({ symbols }),
    }),
  updateWatchlistGroup: (symbol: string, group_name: string) =>
    apiFetch<{ ok: boolean }>(`/api/watchlist/${encodeURIComponent(symbol)}/group`, {
      method: "PATCH",
      body: JSON.stringify({ group_name }),
    }),
  deleteWatchlist: (symbol: string) =>
    apiFetch<{ ok: boolean }>(`/api/watchlist/${encodeURIComponent(symbol)}`, { method: "DELETE" }),
  upsertHolding: (symbol: string, cost_price: number, shares: number, trailing_stop_pct: number) =>
    apiFetch<Holding>(`/api/holdings/${encodeURIComponent(symbol)}`, {
      method: "PUT",
      body: JSON.stringify({ cost_price, shares, trailing_stop_pct }),
    }),
  deleteHolding: (symbol: string) =>
    apiFetch<{ ok: boolean }>(`/api/holdings/${encodeURIComponent(symbol)}`, { method: "DELETE" }),
  createRule: (rule: Omit<AlertRule, "id" | "created_at">) =>
    apiFetch<AlertRule>("/api/rules", {
      method: "POST",
      body: JSON.stringify({ ...rule, id: "", created_at: "" }),
    }),
  updateRule: (rule: AlertRule) =>
    apiFetch<AlertRule>(`/api/rules/${encodeURIComponent(rule.id)}`, {
      method: "PUT",
      body: JSON.stringify(rule),
    }),
  toggleRule: (id: string) =>
    apiFetch<{ id: string; enabled: boolean }>(`/api/rules/${encodeURIComponent(id)}/toggle`, {
      method: "PATCH",
    }),
  deleteRule: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/rules/${encodeURIComponent(id)}`, { method: "DELETE" }),
  markAlertRead: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/alerts/${encodeURIComponent(id)}/read`, { method: "POST" }),
  markAllAlertsRead: () => apiFetch<{ ok: boolean }>("/api/alerts/read-all", { method: "POST" }),
  saveSettings: (settings: AppSettings) =>
    apiFetch<AppSettings>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(settings),
    }),
  testEmail: () =>
    apiFetch<{ ok: boolean; message: string }>("/api/settings/test-email", { method: "POST" }),
  testWebhook: () =>
    apiFetch<{ ok: boolean; message: string }>("/api/settings/test-webhook", { method: "POST" }),
  exportBackup: () => apiFetch<Record<string, unknown>>("/api/backup/export"),
  importBackup: (bundle: unknown) =>
    apiFetch<{ ok: boolean }>("/api/backup/import", {
      method: "POST",
      body: JSON.stringify(bundle),
    }),
};
