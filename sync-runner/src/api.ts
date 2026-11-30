/** A small JSON client for a sync service (the operator API with the admin key, or the runner API with the runner key). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class ServiceApi {
  constructor(
    readonly url: string,
    private readonly key: string | null,
  ) {}

  async call<T>(method: string, path: string, body?: unknown, timeoutMs = 20_000): Promise<T> {
    let r: Response;
    try {
      r = await fetch(`${this.url}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(this.key ? { authorization: `Bearer ${this.key}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new ApiError(0, `${this.url} is not reachable (${(e as Error).message}). Is the stack running? (bash start.sh)`);
    }
    const text = await r.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!r.ok) {
      const msg = (json as { message?: string | string[] } | null)?.message;
      throw new ApiError(r.status, `${method} ${path}: ${r.status} ${Array.isArray(msg) ? msg.join('; ') : (msg ?? text.slice(0, 200))}`);
    }
    return json as T;
  }

  get<T>(path: string, timeoutMs?: number) {
    return this.call<T>('GET', path, undefined, timeoutMs);
  }
  post<T>(path: string, body?: unknown) {
    return this.call<T>('POST', path, body ?? {});
  }
  put<T>(path: string, body: unknown) {
    return this.call<T>('PUT', path, body);
  }
  del<T>(path: string) {
    return this.call<T>('DELETE', path);
  }

  async healthy(): Promise<boolean> {
    try {
      const r = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(5000) });
      return r.ok;
    } catch {
      return false;
    }
  }
}
