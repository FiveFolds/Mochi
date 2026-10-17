import { join } from 'node:path';
import { config } from './config.js';
import { Reminders } from './reminders.js';

/** Process reminder store, shared by chat (text reminders) and workers (scheduled follow-ups). */
export const reminders = new Reminders(join(config.dataDir, 'reminders.sqlite'));
