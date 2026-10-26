import { Agent, setGlobalDispatcher } from 'undici';

// Connections to the model gateway (Cloudflare) sometimes hang on connect. undici's default
// waits 10 s before the SDK can retry, and idle sockets close after 4 s, so a chat reply often
// paid for a fresh TLS handshake plus a stall. Fail a stuck connect sooner and keep warm sockets.
export const httpAgent = new Agent({ connect: { timeout: 5000 }, keepAliveTimeout: 60_000, keepAliveMaxTimeout: 300_000 });
setGlobalDispatcher(httpAgent);
