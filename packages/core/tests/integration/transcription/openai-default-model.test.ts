import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createOpenAITranscriptionProvider } from '../../../src/domain/transcription/index.js';

const apiKey = process.env['OPENAI_API_KEY'] ?? '';

/** The default model, asked for real: a model that OpenAI shuts down fails here (#410). */
describe.skipIf(apiKey === '')('the default transcription model', () => {
  it('writes down what an audio file says', async () => {
    const audio = readFileSync(new URL('./refund-in-thirty-days.mp3', import.meta.url));
    const { text } = await createOpenAITranscriptionProvider({ apiKey }).transcribe(audio, { language: 'en' });
    expect(text).toMatch(/(thirty|30) days/i);
    expect(text).toContain('Lisbon');
  }, 60_000);
});
