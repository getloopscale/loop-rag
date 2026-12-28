-- The search and the worker use `passage_vectors` alone from here on (#217). This gives back the disk
-- of the copy. The empty table and its trigger stay for the previous release, which writes there and
-- can still run on this database. A later release drops both.
TRUNCATE TABLE "embeddings";
