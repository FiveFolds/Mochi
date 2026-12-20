import {GroundingPages} from './video-grounding.js';
import { DesktopAccess } from './desktop-access.js';
import { config } from './config.js';
import { sandboxes } from './sandbox.js';
import { whatsappConfig } from './whatsapp-config.js';

/** Owners authorized across every transport (Telegram, Discord, WhatsApp), not only Telegram numeric ids. */
export const desktopAuthorized = (owner: string) => sandboxes.authorized(owner) && (config.telegramAllowed.has(owner) || [...config.discord.owners.values()].includes(owner) || [...whatsappConfig().owners.values()].includes(owner));
export const groundingPages=process.env.GEMINI_VIDEO_GOOGLE_SEARCH==='true'&&config.desktopPublicBaseUrl?new GroundingPages(config.desktopPublicBaseUrl,desktopAuthorized):undefined;
export const desktopAccess = config.desktopPublicBaseUrl ? new DesktopAccess({
  publicBaseUrl: config.desktopPublicBaseUrl,
  resultHandler:(req,res)=>groundingPages?.handle(req,res)??false,
  ttlMs: config.desktopTtlMs,
  trustedProxies: config.desktopTrustedProxies,
  isAuthorized: desktopAuthorized,
  resolveTarget: async (owner, containerId) => {
    const target = await sandboxes.desktopTarget(owner);
    if (target.containerId !== containerId) throw new Error('Desktop container was replaced');
    return { ip: new URL(target.url).hostname, authorization: target.authorization };
  },
}) : undefined;

export async function desktopLink(owner: string): Promise<{ url: string; expiresInSeconds: number }> {
  if (!desktopAccess || !desktopAuthorized(owner)) throw new Error('Desktop access is not configured or authorized');
  const target = await sandboxes.desktopTarget(owner);
  return { url: desktopAccess.issue(owner, target.containerId), expiresInSeconds: Math.floor(config.desktopTtlMs / 1000) };
}
export async function startDesktopAccess(): Promise<void> {
  if (!desktopAccess) return;
  await new Promise<void>((resolve, reject) => {
    desktopAccess!.server.once('error', reject);
    desktopAccess!.server.listen(config.desktopPort, config.desktopHost, resolve);
  });
}
