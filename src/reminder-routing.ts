export interface ReminderDestination {
  transport: string;
  chat: string;
}

/** Pick where an owner reminder is delivered: WhatsApp primary, Discord only while the owner is recently active there. */
export function chooseReminderDestination(input: {
  original: ReminderDestination;
  discordActive: boolean;
  whatsappChat?: string;
  discordChat?: string;
}): ReminderDestination {
  const { original, discordActive, whatsappChat, discordChat } = input;
  if (discordActive && discordChat) return { transport: 'discord', chat: discordChat };
  if (whatsappChat) return { transport: 'whatsapp', chat: whatsappChat };
  if (discordChat) return { transport: 'discord', chat: discordChat };
  return original;
}
