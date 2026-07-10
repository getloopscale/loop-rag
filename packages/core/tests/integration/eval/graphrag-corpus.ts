/**
 * ROADMAP.md M19/M20 — the shared stratified eval corpus. ONE definition consumed by
 * both the M19 baseline generator and the M20 gate so the graph-vs-baseline comparison
 * is apples-to-apples. Proper nouns are Capitalized so the M19 heuristic extractor
 * populates a graph the M20 retriever can traverse; distractors compete on keywords for
 * the baseline but (when lowercase) stay invisible to the graph — an honest model of a
 * capitalized-entity graph over a mixed corpus.
 */
export const CORPUS: readonly { id: string; text: string }[] = [
  // Gold documents (referenced by the committed dataset's gold labels).
  { id: 'doc-lf-1', text: 'the capital of Atlantis is Poseidonia' },
  { id: 'doc-lf-2', text: 'the mitochondria is the powerhouse of the cell' },
  { id: 'doc-gs-1', text: 'marine research notes: tides, currents, and coastal erosion recur throughout' },
  { id: 'doc-gs-2', text: 'the energy program shifts toward renewable solar and wind capacity' },
  { id: 'doc-mh-1', text: 'Acme Corp acquired Beta Inc; Acme Corp operates from Berlin' },
  { id: 'doc-mh-2', text: 'the Cell Biology Lab led by Dr Rivera published the Powerhouse finding' },
  // Distractors — compete on keywords with the relational questions, never gold.
  { id: 'dis-1', text: 'the marine research themes include salinity and plankton and recurring migration' },
  { id: 'dis-2', text: 'the energy program overall direction favours grid storage and demand response' },
  { id: 'dis-3', text: 'Gamma Corp acquired Omega Inc and Gamma Corp operates from Munich' },
  { id: 'dis-4', text: 'Delta Corp acquired Sigma Inc; the company operated from Hamburg for years' },
  { id: 'dis-5', text: 'a biology lab led by dr santos published a mitochondria energy finding' },
  { id: 'dis-6', text: 'the physics lab that published the powerhouse result was led by dr chen' },
  { id: 'dis-7', text: 'coastal research notes on erosion currents and tides recur across the survey' },
  { id: 'dis-8', text: 'the renewable energy program summary highlights solar wind and capacity growth' },
];
