// Search by meaning turns every text into a list of numbers (a vector) so that
// texts with similar meaning get similar numbers. The question and the stored
// passages MUST be embedded by the SAME model, or the numbers aren't comparable
// and the "nearest" passage is meaningless (book field guide F4).
//
// The Worker embeds through its Workers AI binding, which needs no API token. Unit
// tests and CI select a deterministic, offline test embedder with EMBEDDER=test,
// so they never touch the network or need a Cloudflare login. The REAL retrieval
// quality is measured separately, with the real model, by the eval (instruction 7).

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

// The slice of the Worker env this module needs. DbEnv satisfies it structurally.
export interface EmbedEnv {
	AI: Ai;
	// "test" selects the deterministic test embedder; unset (production) uses bge-m3.
	EMBEDDER?: string;
}

// Embed one or more texts into 1,024-number vectors. Fails loudly if the model
// ever returns the wrong count or the wrong number of dimensions: a vector(1024)
// column would reject it, and a silent mismatch would ruin every distance.
export async function embed(env: EmbedEnv, texts: string[]): Promise<number[][]> {
	if (texts.length === 0) return [];
	if (env.EMBEDDER === "test") return texts.map(testEmbed);

	const out = await env.AI.run(EMBEDDING_MODEL, { text: texts, truncate_inputs: true });
	const vectors = (out as { data?: number[][] }).data;
	if (!vectors || vectors.length !== texts.length) {
		throw new Error(
			`Embedding model returned ${vectors?.length ?? 0} vectors for ${texts.length} texts.`,
		);
	}
	return vectors.map(checkDimensions);
}

export async function embedOne(env: EmbedEnv, text: string): Promise<number[]> {
	const [vector] = await embed(env, [text]);
	return vector!;
}

function checkDimensions(vector: number[]): number[] {
	if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
		throw new Error(
			`Embedding has ${Array.isArray(vector) ? vector.length : "no"} numbers, expected ${EMBEDDING_DIMENSIONS}. Is the model still bge-m3?`,
		);
	}
	return vector;
}

// A pgvector literal, '[0.1,0.2,...]'. Bound as a parameter and cast ::vector in
// SQL, so the numbers never touch the query text.
export function toVectorLiteral(vector: number[]): string {
	return `[${vector.join(",")}]`;
}

// ---- The deterministic test embedder ---------------------------------------
// This is NOT a real embedding model. It maps text to a fixed 1,024-number vector
// from the words it contains, so two texts that share words come out close under
// cosine distance. That is enough to test the plumbing — the company filter, the
// citation, the ordering and the threshold — offline and with no token. The same
// function must embed a test's stored passages AND its questions, or nothing lines
// up, so tests import THIS function and never call the real model.
export function testEmbed(text: string): number[] {
	const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
	const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
	for (const word of words) {
		const h = fnv1a(word);
		// Spread each word over three dimensions, with decreasing weight so a hash
		// collision in one dimension matters less.
		vector[h % EMBEDDING_DIMENSIONS] += 1;
		vector[(h >>> 10) % EMBEDDING_DIMENSIONS] += 0.6;
		vector[(h >>> 20) % EMBEDDING_DIMENSIONS] += 0.3;
	}
	return normalize(vector);
}

// L2-normalise so pgvector's cosine distance (<=>) depends only on direction.
function normalize(vector: number[]): number[] {
	let sumSquares = 0;
	for (const x of vector) sumSquares += x * x;
	const length = Math.sqrt(sumSquares) || 1;
	return vector.map((x) => x / length);
}

// FNV-1a: a tiny, stable string hash, the same on Node and in the Worker runtime.
function fnv1a(text: string): number {
	let hash = 2166136261;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}
