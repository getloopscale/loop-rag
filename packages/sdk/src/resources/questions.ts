/** Questions resource (`/v1/questions`): what the documents did not answer, and what readers rated. */
import { APIResource } from '../resource.js';
import type { QuestionSettings, QuestionsQuery, RatedAnswer, UnansweredQuestion } from '../types.js';

export class Questions extends APIResource {
  /** The questions without an answer, those that most people asked first. For admins. */
  async unanswered(query: QuestionsQuery = {}): Promise<UnansweredQuestion[]> {
    return (await this.client.get<{ items: UnansweredQuestion[] }>('/v1/questions/unanswered', { query })).items;
  }

  /** The answers that a reader rated, the last rated first. For admins. */
  async rated(query: QuestionsQuery & { readonly helpful?: boolean } = {}): Promise<RatedAnswer[]> {
    return (await this.client.get<{ items: RatedAnswer[] }>('/v1/questions/rated', { query })).items;
  }

  settings(): Promise<QuestionSettings> {
    return this.client.get<QuestionSettings>('/v1/questions/settings');
  }

  /** Fewer days remove at once what is older, and 0 removes everything. For admins. */
  updateSettings(settings: QuestionSettings): Promise<QuestionSettings> {
    return this.client.put<QuestionSettings>('/v1/questions/settings', { body: settings });
  }
}
