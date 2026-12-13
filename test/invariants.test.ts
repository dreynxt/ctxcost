import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidRequest, checkPreservation } from '../src/proxy/invariants.js';

const validBody: {
  model: string;
  max_tokens: number;
  stream: boolean;
  system: string;
  messages: { role: string; content: unknown }[];
} = {
  model: 'claude-sonnet-4-5',
  max_tokens: 1024,
  stream: true,
  system: 'you are helpful',
  messages: [
    { role: 'user', content: 'hi' },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'ok' },
        { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} },
      ],
    },
    {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'file body' }],
    },
  ],
};

test('isValidRequest accepts a well-formed body', () => {
  assert.equal(isValidRequest(validBody).ok, true);
});

test('isValidRequest rejects non-objects and missing fields', () => {
  assert.equal(isValidRequest(null).ok, false);
  assert.equal(isValidRequest('x').ok, false);
  assert.equal(isValidRequest({ messages: [] }).ok, false);
  assert.equal(isValidRequest({ model: 'm' }).ok, false);
  assert.equal(isValidRequest({ model: 'm', messages: 'x' }).ok, false);
});

test('isValidRequest rejects blocks without type and tool_use without id', () => {
  const b1 = structuredClone(validBody);
  (b1.messages[1]!.content as Record<string, unknown>[])[0] = { text: 'no type' };
  assert.equal(isValidRequest(b1).ok, false);

  const b2 = structuredClone(validBody);
  (b2.messages[1]!.content as Record<string, unknown>[])[1] = { type: 'tool_use', name: 'Read' };
  assert.equal(isValidRequest(b2).ok, false);

  const b3 = structuredClone(validBody);
  (b3.messages[2]!.content as Record<string, unknown>[])[0] = { type: 'tool_result', content: 'x' };
  assert.equal(isValidRequest(b3).ok, false);
});

test('checkPreservation passes on identical body', () => {
  assert.deepEqual(checkPreservation(validBody, structuredClone(validBody)), []);
});

test('checkPreservation detects lost tool_use id', () => {
  const after = structuredClone(validBody);
  const content = after.messages[1]!.content as Record<string, unknown>[];
  content.splice(1, 1);
  const violations = checkPreservation(validBody, after);
  assert.ok(violations.some((v) => v.includes('toolu_1')));
});

test('checkPreservation detects lost tool_result id', () => {
  const after = structuredClone(validBody);
  after.messages[2]!.content = [{ type: 'tool_result', tool_use_id: 'toolu_other', content: 'x' }];
  const violations = checkPreservation(validBody, after);
  assert.ok(violations.some((v) => v.includes('tool_use_id lost')));
});

test('checkPreservation detects image modification', () => {
  const before = structuredClone(validBody);
  before.messages.push({
    role: 'user',
    content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }],
  });
  const after = structuredClone(before);
  (after.messages[3]!.content as Record<string, unknown>[])[0]!.source = {
    type: 'base64',
    media_type: 'image/png',
    data: 'BBB',
  };
  const violations = checkPreservation(before, after);
  assert.ok(violations.some((v) => v.includes('image')));
});

test('checkPreservation detects max_tokens / stream changes', () => {
  const after = structuredClone(validBody);
  after.max_tokens = 2048;
  after.stream = false;
  const violations = checkPreservation(validBody, after);
  assert.ok(violations.some((v) => v.includes('max_tokens')));
  assert.ok(violations.some((v) => v.includes('stream')));
});
