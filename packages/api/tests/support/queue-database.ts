/** The database of a fake queue. It gives no turns, so a job goes with the imports, at the first turn. */
export const queueDatabase = { getDb: () => ({ executeSql: () => Promise.resolve({ rows: [] }) }) };
