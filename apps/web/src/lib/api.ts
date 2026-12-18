// 서버 API 호출. 실패하면 서버가 보낸 한국어 메시지를 담은 ApiRequestError 를 던짐.

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

/** API 가 401(로그인 필요)을 돌려주면 window 에 보내는 이벤트 */
export const UNAUTHORIZED_EVENT = "lf-unauthorized";

async function send(method: string, url: string, body?: unknown): Promise<Response> {
  let res: Response;
  try {
    // 파일(Blob)은 내용 그대로, 나머지는 JSON
    const file = body instanceof Blob;
    res = await fetch(url, {
      method,
      headers:
        body === undefined ? undefined : { "Content-Type": file ? "application/octet-stream" : "application/json" },
      body: body === undefined ? undefined : file ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiRequestError(0, "서버에 연결할 수 없습니다. 서버 PC가 켜져 있는지 확인하세요.");
  }
  if (!res.ok) {
    // 로그인이 끊김(만료·로그아웃·계정 삭제 등) → 로그인 화면으로 (lib/auth.tsx)
    if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    let message = `요청을 처리하지 못했습니다. (${res.status})`;
    let details: unknown;
    try {
      const j = (await res.json()) as { error?: string; details?: unknown };
      if (j.error) message = j.error;
      details = j.details;
    } catch {
      // 본문 없음
    }
    throw new ApiRequestError(res.status, message, details);
  }
  return res;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await send(method, url, body);
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get("content-type") ?? "";
  return (ct.includes("application/json") ? res.json() : res.text()) as Promise<T>;
}

/** 쿼리스트링 만들기 (undefined·null·"" 은 제외) */
export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, typeof v === "boolean" ? (v ? "1" : "0") : String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export const api = {
  get: <T>(url: string) => request<T>("GET", url),
  /** 본문이 없으면 {} 를 보냄 */
  post: <T>(url: string, body: unknown = {}) => request<T>("POST", url, body),
  put: <T>(url: string, body: unknown) => request<T>("PUT", url, body),
  del: <T>(url: string) => request<T>("DELETE", url),
  /** 파일 내용을 그대로 POST */
  upload: <T>(url: string, file: Blob) => request<T>("POST", url, file),
};

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
