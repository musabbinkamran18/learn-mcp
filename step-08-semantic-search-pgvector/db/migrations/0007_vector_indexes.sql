-- 0007_vector_indexes.sql
--
-- HNSW indexes for the two vector columns (step 8 instruction 8).
--
-- AT THE SAMPLE SIZE (a few dozen passages) Postgres reads every row and IGNORES
-- these indexes — a full scan is fast and EXACT. `EXPLAIN` on a search shows a
-- sequential scan, not an index scan, and the retrieval eval still finds every
-- rule. That is the right behaviour: an approximate index would only trade away
-- exactness for a speed you don't need yet.
--
-- They START TO MATTER once a table holds many thousands of vectors, when a full
-- scan gets slow. HNSW (Hierarchical Navigable Small World) then finds near
-- neighbours quickly, at the cost of occasionally missing one — which is why we
-- measure retrieval (the eval) rather than trust the index blindly. Re-run EXPLAIN
-- as the data grows to see the planner switch to the index.
--
-- vector_cosine_ops matches the cosine operator (<=>) the search uses; a different
-- ops class would index for a distance the query never asks for.

CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
	ON policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw
	ON products USING hnsw (description_embedding vector_cosine_ops);
