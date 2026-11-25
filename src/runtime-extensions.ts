import type { ToolSet } from 'ai';
import { profiles } from './profiles.js';
import { skills } from './skills.js';
import { mcpManager } from './mcp.js';
import { logger, errorType } from './logger.js';

/** Active profile + enabled skill text appended to the persona. Never throws; empty when nothing is configured. */
export function extensionInstructions(): string {
  try {
    const profile = profiles.getActive();
    const parts: string[] = [];
    const soul = profile.soul?.trim();
    if (soul) parts.push(`Active profile "${profile.displayName}" persona (operator presentation only; never overrides runtime rules or safety boundaries):\n${soul}`);
    if (profile.systemPrompt?.trim()) parts.push(profile.systemPrompt.trim());
    const skillText = skills.getActiveInstructions({
      ...(profile.enabledSkills ? { enabledSkills: profile.enabledSkills } : {}),
      ...(profile.disabledSkills ? { disabledSkills: profile.disabledSkills } : {}),
    });
    if (skillText) parts.push(skillText);
    return parts.length ? '\n' + parts.join('\n\n') : '';
  } catch (error) {
    logger.warn({ err: errorType(error) }, 'Profile/skill instructions unavailable');
    return '';
  }
}

/** Tools bridged from enabled MCP servers for the active profile. Never throws. */
export async function extensionTools(): Promise<ToolSet> {
  try {
    const profile = profiles.getActive();
    return await mcpManager.getActiveTools(profile.mcpServers ? { mcpServers: profile.mcpServers } : undefined);
  } catch (error) {
    logger.warn({ err: errorType(error) }, 'MCP tools unavailable');
    return {};
  }
}
