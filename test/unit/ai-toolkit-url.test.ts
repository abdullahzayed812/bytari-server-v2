import { describe, expect, it } from 'vitest';
import { AI_TOOLKIT_V2_URL, resolveAiToolkitUrl } from '../../src/config/index.js';

describe('resolveAiToolkitUrl', () => {
  it('maps the retired keyless v1 endpoint to v2', () => {
    expect(resolveAiToolkitUrl('https://toolkit.rork.com/text/llm/')).toBe(AI_TOOLKIT_V2_URL);
    expect(resolveAiToolkitUrl('https://toolkit.rork.com/text/llm')).toBe(AI_TOOLKIT_V2_URL);
  });
  it('keeps any other URL', () => {
    expect(resolveAiToolkitUrl('https://gw.example/v1/chat/completions')).toBe(
      'https://gw.example/v1/chat/completions',
    );
  });
});
