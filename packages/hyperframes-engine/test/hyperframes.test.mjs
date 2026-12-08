import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPTION_TEMPLATES,
  LOWER_THIRD_TEMPLATES,
  seekToFrame,
  renderFrameToSvg,
} from '../dist/index.js';

test('Hyperframes ships 75+ caption templates and 63+ lower-third templates', () => {
  assert.ok(CAPTION_TEMPLATES.length >= 75, `Expected >=75 captions, got ${CAPTION_TEMPLATES.length}`);
  assert.ok(LOWER_THIRD_TEMPLATES.length >= 63, `Expected >=63 lower-thirds, got ${LOWER_THIRD_TEMPLATES.length}`);
});

test('seekToFrame is strictly deterministic and highlights the exact word at frameIdx', () => {
  const words = [
    { word: 'Sovereign', script_id: 'w1', start_ms: 0, end_ms: 500 },
    { word: 'Multimodal', script_id: 'w2', start_ms: 500, end_ms: 1000 },
    { word: 'Studio', script_id: 'w3', start_ms: 1000, end_ms: 1500 },
  ];
  const layers = [
    {
      layer_id: 'l1',
      template_id: CAPTION_TEMPLATES[0].id,
      props: { highlightColor: '#22d3ee' },
    },
    {
      layer_id: 'l2',
      template_id: LOWER_THIRD_TEMPLATES[0].id,
      props: { title: 'Ahmad Nawaz', subtitle: 'Founder, NexaSpeech' },
    },
  ];

  // At 60fps, frame 45 = 750ms -> word 2 ("Multimodal") must be active
  const stateA = seekToFrame({ frameIdx: 45, fps: 60, words, layers });
  const stateB = seekToFrame({ frameIdx: 45, fps: 60, words, layers });
  assert.deepEqual(stateA, stateB);
  assert.equal(stateA.timeMs, 750);
  const wordStates = stateA.activeLayerStates[0].visibleWords;
  assert.equal(wordStates[0].isPast, true);
  assert.equal(wordStates[1].isActive, true);
  assert.equal(wordStates[2].isActive, false);

  const svg4k = renderFrameToSvg(stateA, 3840, 2160);
  assert.ok(svg4k.includes('width="3840" height="2160"'));
  assert.ok(svg4k.includes('Multimodal'));
  assert.ok(svg4k.includes('Ahmad Nawaz'));
});
