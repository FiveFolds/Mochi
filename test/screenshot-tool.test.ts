import test from 'node:test';
import assert from 'node:assert/strict';
import { pickWindow, windowsIn } from '../src/screenshot-tool.js';

test('windows are found wherever the driver nests them, and the named one is picked', () => {
  const listed = { content: [{ type: 'text', text: JSON.stringify({ windows: [
    { app_name: 'Google Chrome', title: '', pid: 6501, window_id: 134, is_on_screen: true, bounds: { width: 1400, height: 30 } },
    { app_name: 'Google Chrome', title: 'WhatsApp', pid: 6501, window_id: 111, is_on_screen: true, bounds: { width: 1200, height: 800 } },
    { app_name: 'Google Chrome', title: "What's New", pid: 6501, window_id: 90, is_on_screen: false, bounds: { width: 1200, height: 800 } },
    { app_name: 'System Settings', title: 'Screen Recording', pid: 1295, window_id: 87, is_on_screen: true, bounds: { width: 700, height: 600 } },
  ] }) }] };
  const windows = windowsIn(listed);
  assert.equal(windows.length, 4);
  assert.equal(pickWindow(windows, 'whatsapp')?.window_id, 111);
  assert.equal(pickWindow(windows, 'chrome')?.window_id, 111, 'visible and large beats hidden; a 30px strip is never picked');
  assert.equal(pickWindow(windows, 'settings')?.pid, 1295);
  assert.equal(pickWindow(windows, 'telegram'), undefined);
});
