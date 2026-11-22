import test from 'node:test';
import assert from 'node:assert/strict';
import { instagramPostURI, youtubePostURI, youtubeVideoURI } from '../src/video-url.js';

test('the link classifiers say no to anything that is not a link (an uploaded video handle) instead of throwing', () => {
  for (const value of ['upload:3f2a', '', 'not a url', 'kamakura-upload-abc']) {
    assert.equal(instagramPostURI(value), undefined, value);
    assert.equal(youtubePostURI(value), undefined, value);
    assert.equal(youtubeVideoURI(value), undefined, value);
  }
  assert.equal(instagramPostURI('https://www.instagram.com/reel/AbC123/'), 'https://www.instagram.com/reel/AbC123/');
  assert.ok(youtubeVideoURI('https://youtu.be/dQw4w9WgXcQ'));
});
