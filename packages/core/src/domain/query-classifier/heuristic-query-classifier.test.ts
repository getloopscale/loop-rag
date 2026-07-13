import { describe, expect, it } from 'vitest';

import { createHeuristicQueryClassifier } from './heuristic-query-classifier.js';

describe('heuristic query classifier (ROADMAP-v7 M0)', () => {
  const classifier = createHeuristicQueryClassifier();

  it('test_classifies_aggregative_query_as_global_sensemaking', async () => {
    expect(await classifier.classify('What are the overarching themes across the documents?')).toBe('global_sensemaking');
    expect(await classifier.classify('Summarize the main topics in this collection.')).toBe('global_sensemaking');
    expect(await classifier.classify('What are the common threads across these reports?')).toBe('global_sensemaking');
  });

  it('test_classifies_factual_query_as_local_fact', async () => {
    expect(await classifier.classify('When was ENIAC built?')).toBe('local_fact');
    expect(await classifier.classify('Where did Alan Turing work during the war?')).toBe('local_fact');
  });

  it('test_classifies_relational_query_as_multi_hop', async () => {
    expect(await classifier.classify('How did von Neumann influence UNIVAC through EDVAC?')).toBe('multi_hop');
    expect(await classifier.classify('What is the relationship between ENIAC and UNIVAC?')).toBe('multi_hop');
  });

  it('test_empty_or_whitespace_query_defaults_to_local_fact', async () => {
    // Negative case: empty input must fail-soft to a safe default, never throw.
    expect(await classifier.classify('')).toBe('local_fact');
    expect(await classifier.classify('   ')).toBe('local_fact');
  });

  it('test_aggregative_wins_over_stray_relational_token', async () => {
    // Order guard: an aggregative query that also contains a relational token stays global.
    expect(await classifier.classify('What are the overarching themes connecting these documents?')).toBe('global_sensemaking');
  });
});
