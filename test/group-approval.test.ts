import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../src/config.js';
import {bindGroupUpload, bindGroupControl, copyApprovalRoute} from '../src/local-dm-context.js';
import {copyDiscordDM} from '../src/discord-dm-context.js';
import {DangerousConfirmations} from '../src/dangerous-confirmations.js';
import {handleConfirmation} from '../src/confirmation-router.js';
import {bindLocalDM} from '../src/local-dm-context.js';
import type {IncomingMessage} from '../src/types.js';

const owner = 'group-approval-owner';
const tick = () => new Promise(r => setTimeout(r, 10));

function groupMessage(dmOut: string[]) {
  const m = {
    transport: 'discord', chatId: 'channel:900000000000000011', senderId: owner, sender: owner,
    authenticatedOwner: true, isGroup: true, text: 'install the thing on my mac', id: randomUUID(), timestamp: Date.now(),
  } as IncomingMessage;
  bindGroupUpload(m, () => true, async () => ({receipt: 'r'}));
  bindGroupControl(m, {
    chat: 'dm:' + owner, transport: 'discord', account: owner,
    send: async text => { dmOut.push(text); }, upload: async () => ({receipt: 'r'}),
  });
  return m;
}

/**
 * Nov 22: a worker started from a group died twice on "Dangerous actions require a direct owner DM" because the group
 * grant approved the task, never the external action, and the worker had no DM route to ask through.
 */
test('an external action from a group request asks in the owner DM and runs when approved', async () => {
  config.sandbox.allowed.add(owner);
  const dm: string[] = [];
  const cloud = new DangerousConfirmations(500);
  try {
    const group = groupMessage(dm);
    // The worker keeps only the DM route: no device control, but it can still ask.
    const job = copyDiscordDM(group, {...group});
    copyApprovalRoute(group, job, () => true);

    let ran = 0;
    const pending = cloud.require(job, 'run_command', {command: 'brew install --cask protonvpn'}).then(() => { ran++; });
    await tick();
    assert.equal(dm.length, 1, 'the approval goes to the owner DM');
    assert.match(dm[0]!, /Requested from a group chat by your message there/);

    // The owner answers in their DM, not the group.
    const dmMessage = {
      transport: 'discord', chatId: 'dm:' + owner, senderId: owner, sender: owner,
      authenticatedOwner: true, isGroup: false, text: '/confirm', id: randomUUID(), timestamp: Date.now(),
    } as IncomingMessage;
    bindLocalDM(dmMessage, () => true, async () => {});
    await handleConfirmation(dmMessage, undefined, cloud);
    await pending;
    assert.equal(ran, 1, 'the action runs after the DM approval');
  } finally {
    cloud.close();
    config.sandbox.allowed.delete(owner);
  }
});

test('a worker asked from a group still offers the thumbs, so the id survives the copied route', async () => {
  config.sandbox.allowed.add(owner);
  const dm: string[] = [], thumbs: string[] = [];
  const cloud = new DangerousConfirmations(500);
  try {
    const group = {
      transport: 'discord', chatId: 'channel:900000000000000011', senderId: owner, sender: owner,
      authenticatedOwner: true, isGroup: true, text: 'run the thing', id: randomUUID(), timestamp: Date.now(),
    } as IncomingMessage;
    bindGroupUpload(group, () => true, async () => ({receipt: 'r'}));
    bindGroupControl(group, {
      chat: 'dm:' + owner, transport: 'discord', account: owner,
      send: async text => { dm.push(text); return {id: 'approval-9'}; },
      react: async (id, emoji) => { thumbs.push(id + ' ' + emoji); },
      upload: async () => ({receipt: 'r'}),
    });
    const job = copyDiscordDM(group, {...group});
    copyApprovalRoute(group, job, () => true);
    const pending = cloud.require(job, 'run_command', {command: 'ls'});
    await tick();
    assert.deepEqual(thumbs.sort(), ['approval-9 👍', 'approval-9 👎'].sort(), 'the copied route keeps the send receipt and the react capability');
    const thumb = {
      transport: 'discord', chatId: 'dm:' + owner, senderId: owner, sender: owner,
      authenticatedOwner: true, isGroup: false, text: '[reaction]', id: 'approval-9', timestamp: Date.now(),
      reactionKey: {messageId: 'approval-9', emoji: '👍'},
    } as IncomingMessage;
    bindLocalDM(thumb, () => true, async () => ({}));
    await handleConfirmation(thumb, undefined, cloud);
    await pending;
  } finally {
    cloud.close();
    config.sandbox.allowed.delete(owner);
  }
});

test('a group request with no DM route still refuses rather than running unapproved', async () => {
  const cloud = new DangerousConfirmations(200);
  try {
    const bare = {
      transport: 'discord', chatId: 'channel:1', senderId: owner, sender: owner,
      authenticatedOwner: true, isGroup: true, text: 'go', id: randomUUID(), timestamp: Date.now(),
    } as IncomingMessage;
    await assert.rejects(cloud.require(bare, 'run_command', {command: 'ls'}), /direct owner DM/);
  } finally {
    cloud.close();
  }
});
