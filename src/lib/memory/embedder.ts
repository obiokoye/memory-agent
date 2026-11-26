import type OpenAI from "openai";

/** Turns text into a vector. Similar meaning → vectors pointing the same way. */
export interface Embedder {
  /** Stored with each memory so vectors from different models are never compared. */
  readonly id: string;
  embed(texts: string[]): Promise<number[][]>;
}

/** Cosine similarity: 1 = same direction, 0 = unrelated. */
export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Real embeddings from the provider's OpenAI-compatible /embeddings endpoint. */
export class ApiEmbedder implements Embedder {
  readonly id: string;

  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
  ) {
    this.id = `api:${model}`;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const res = await this.client.embeddings.create({ model: this.model, input: texts });
    return res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }
}

const STOPWORDS = new Set(
  (
    "a an the and or but if of to in on at by for with from as is am are was were be been " +
    "i me my mine you your we our it its this that these those do does did what which who " +
    "how when where why can could should would will just so very really about please tell " +
    "know remember"
  ).split(" "),
);

/** Tiny suffix stripper so "lives", "living" and "lived" share a feature. */
function stem(word: string): string {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("es")) return word.slice(0, -1);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => !STOPWORDS.has(w))
    .map(stem);
}

function fnv1a(text: string, seed = 0x811c9dc5): number {
  let h = seed;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Offline embedder using the "hashing trick": each word (and word pair) is
 * hashed into one of `dims` buckets. It only captures shared words, not
 * meaning, but it is free, deterministic and needs no network. Used for
 * demo mode, tests, and providers without an embeddings API.
 */
export class HashEmbedder implements Embedder {
  readonly id: string;

  constructor(private readonly dims = 512) {
    this.id = `local-hash-${dims}`;
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.vector(t));
  }

  vector(text: string): number[] {
    const v = new Array<number>(this.dims).fill(0);
    const tokens = tokenize(text);
    const add = (feature: string, weight: number) => {
      const bucket = fnv1a(feature) % this.dims;
      const sign = fnv1a(feature, 0x9747b28c) & 1 ? 1 : -1;
      v[bucket]! += sign * weight;
    };
    tokens.forEach((tok, i) => {
      add(tok, 1);
      if (i > 0) add(`${tokens[i - 1]} ${tok}`, 0.5);
    });
    const norm = Math.hypot(...v);
    return norm ? v.map((x) => x / norm) : v;
  }
}
