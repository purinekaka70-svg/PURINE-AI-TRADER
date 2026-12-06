type DerivMessage = Record<string, unknown> & { req_id?: number; error?: { code?: string; message?: string } };

export class DerivRequestError extends Error {
  constructor(readonly requestType: string, readonly code: string, readonly providerMessage: string) {
    super(`${requestType}:${code}`);
    this.name = "DerivRequestError";
  }
}

/** Opens Deriv's documented public market-data endpoint without account credentials. */
export async function openDerivPublicSocket(): Promise<WebSocket> {
  if (typeof WebSocket === "undefined") throw new Error("This server runtime does not support WebSocket. Use Node.js 22 or later.");
  const socket = new WebSocket("wss://api.derivws.com/trading/v1/options/ws/public");
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Deriv public market-data connection timed out.")), 12000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Could not connect to Deriv public market data.")); }, { once: true });
    socket.addEventListener("close", () => { clearTimeout(timer); reject(new Error("Deriv closed the market-data connection before it was ready.")); }, { once: true });
  }).catch(error => { try { socket.close(); } catch {} throw error; });
  return socket;
}

/** Creates a short-lived, account-scoped connection that is hard-pinned to Deriv's demo path. */
export async function openDerivDemoSocket(token: string, accountId: string): Promise<WebSocket> {
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(accountId)) throw new Error("Invalid Deriv account identifier.");
  const response = await fetch(`https://api.derivws.com/trading/v1/options/accounts/${encodeURIComponent(accountId)}/otp`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error("Deriv did not issue a demo WebSocket session.");
  const payload: unknown = await response.json();
  const data = payload && typeof payload === "object" && "data" in payload ? (payload as { data?: unknown }).data : null;
  const urlString = data && typeof data === "object" && "url" in data ? (data as { url?: unknown }).url : null;
  if (typeof urlString !== "string") throw new Error("Deriv returned no demo WebSocket URL.");
  const url = new URL(urlString);
  if (url.protocol !== "wss:" || url.hostname !== "api.derivws.com" || url.pathname !== "/trading/v1/options/ws/demo" || !url.searchParams.has("otp")) throw new Error("Deriv returned an unexpected account endpoint; trading stopped.");
  if (typeof WebSocket === "undefined") throw new Error("This server runtime does not support WebSocket. Use Node.js 22 or later.");
  const socket = new WebSocket(url.toString());
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Deriv demo WebSocket connection timed out.")), 12000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Could not connect to the Deriv demo account.")); }, { once: true });
    socket.addEventListener("close", () => { clearTimeout(timer); reject(new Error("Deriv closed the demo connection before it was ready.")); }, { once: true });
  }).catch(error => { try { socket.close(); } catch {} throw error; });
  return socket;
}

export function requestDerivMessage(socket: WebSocket, request: Record<string, unknown>, expectedType: string, timeoutMs = 12000): Promise<DerivMessage> {
  const reqId = Math.floor(Math.random() * 2_000_000_000) + 1;
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); socket.removeEventListener("message", onMessage); socket.removeEventListener("error", onError); socket.removeEventListener("close", onClose); };
    const timer = setTimeout(() => { cleanup(); reject(new Error(`Deriv ${expectedType} request timed out.`)); }, timeoutMs);
    const onError = () => { cleanup(); reject(new Error("Deriv demo connection failed during a request.")); };
    const onClose = () => { cleanup(); reject(new Error("Deriv demo connection closed during a request.")); };
    const onMessage = (event: MessageEvent) => {
      let message: DerivMessage;
      try { message = JSON.parse(String(event.data)) as DerivMessage; } catch { return; }
      if (message.req_id !== reqId) return;
      cleanup();
      if (message.error) reject(new DerivRequestError(expectedType, String(message.error.code ?? "DerivError"), typeof message.error.message === "string" ? message.error.message : ""));
      else if (message.msg_type !== expectedType) reject(new Error(`Deriv returned an unexpected response to ${expectedType}.`));
      else resolve(message);
    };
    socket.addEventListener("message", onMessage);
    socket.addEventListener("error", onError, { once: true });
    socket.addEventListener("close", onClose, { once: true });
    try { socket.send(JSON.stringify({ ...request, req_id: reqId })); }
    catch { cleanup(); reject(new Error("Could not send a request to Deriv.")); }
  });
}

export function closeDerivSocket(socket: WebSocket) {
  try { if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close(); } catch { /* The short-lived request is already over. */ }
}
