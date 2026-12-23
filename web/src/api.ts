export type Me = { email: string; admins: string[] };
export type LiveStatus = "active" | "archived" | "deleted";
export type LiveRecord = { code: string; title: string; createdAt: number; status: LiveStatus };

export type ApiResult<T> = { ok: boolean; status: number; data: T & { error?: string } };

export async function api<T = Record<string, never>>(path: string, init?: { method?: string; body?: unknown }): Promise<ApiResult<T>> {
  const res = await fetch(path, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers: init?.body ? { "content-type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    credentials: "same-origin",
  });
  let data = {} as T & { error?: string };
  try {
    data = (await res.json()) as T & { error?: string };
  } catch {
    /* 本文なし */
  }
  return { ok: res.ok, status: res.status, data };
}
