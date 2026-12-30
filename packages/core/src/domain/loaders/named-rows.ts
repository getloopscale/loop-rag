/**
 * Rows of a table as text, each value after the name of its column: `name: Ana | city: Recife`. A
 * passage cut from a long table then still says what each value is.
 */

/** A value and the column it is in. A row has no entry for an empty cell. */
export type PlacedCell = readonly [column: number, value: string];

/** The longest name of a column that a row repeats. The first row keeps the whole name. */
const MAX_NAME = 100;
/** How many characters the repeated names may add to a file. After that, rows have no names. */
const MAX_REPEATED = 20_000_000;

/**
 * A writer of rows for one file. Its tables share the limit: without one, a file of 500 KB with long
 * names used up the memory of the process.
 */
export function createRowWriter(): (row: readonly PlacedCell[], names?: ReadonlyMap<number, string>) => string {
  let room = MAX_REPEATED;
  return (row, names) => {
    const named = room > 0;
    return row
      .map(([column, value]) => {
        const name = named ? (names?.get(column)?.slice(0, MAX_NAME) ?? '') : '';
        room -= name.length;
        return name === '' ? value : `${name}: ${value}`;
      })
      .join(' | ');
  };
}
