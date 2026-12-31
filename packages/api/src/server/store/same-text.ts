/** Documents with the same text, in SQL (#546). */

/** The documents `o` with the text of the document `d`. The index `documents_same_text` serves it. */
export const HAS_SAME_TEXT_SQL = `o.workspace_id = d.workspace_id AND o.collection_id = d.collection_id AND o.id <> d.id
  AND coalesce(o.text_sha256, o.sha256_hash) = coalesce(d.text_sha256, d.sha256_hash)
  AND o.sha256_hash <> '' AND d.sha256_hash <> '' AND o.source_type <> 'wiki' AND d.source_type <> 'wiki' AND o.deleted_at IS NULL`;
