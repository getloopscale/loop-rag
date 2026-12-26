/**
 * The page the console writes to keep an empty wiki folder visible (`<folder>/.keep`). It is a
 * marker, not a page, so it has no passage and is not on the map of links.
 */
const FOLDER_MARKER = '.keep';

export function isFolderMarker(name: string): boolean {
  return name === FOLDER_MARKER || name.endsWith(`/${FOLDER_MARKER}`);
}
