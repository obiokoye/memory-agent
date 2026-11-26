# LEARN: Day 17 for a Laravel developer

Today's idea: an agent that **remembers you between conversations**. Here's how the pieces map to things you already know from Laravel.

## 1. Project setup

| Next.js / TypeScript                   | Laravel equivalent                         |
|----------------------------------------|--------------------------------------------|
| `npm install` / `package.json`         | `composer install` / `composer.json`       |
| `npm run dev`                          | `php artisan serve` (+ Vite)               |
| `src/app/page.tsx`                     | a route + Blade view                       |
| `src/app/api/chat/route.ts` (`POST`)   | `Route::post('/api/chat', ...)` + controller |
| `zod` schemas in `lib/http.ts`         | a Form Request's `rules()`                 |
| `lib/runtime.ts` (`getRuntime()`)      | a ServiceProvider binding singletons       |
| `Persistence` interface                | a repository interface / contract          |
| `vitest`                               | Pest / PHPUnit                             |
| `.env` + `process.env.X`               | `.env` + `env('X')`                        |

`"use client"` at the top of `Chat.tsx` means that component runs in the browser (like a Livewire/Alpine component). Everything else runs on the server.

## 2. TypeScript you'll see here

```ts
export type AgentEvent =
  | { type: "recall"; memories: ScoredMemory[] }
  | { type: "text"; delta: string };
```
A **union type**: an event is one of these shapes, and `switch (event.type)` tells TypeScript which one you have. Think of a PHP 8.1 enum where each case carries different data.

```ts
export async function* runAgent(...): AsyncGenerator<AgentEvent> { yield { type: "done", steps } }
```
An **async generator**: a function that `yield`s values over time. It's like a PHP generator (`yield`) that can also `await`. The API route turns each yielded event into one line of JSON and streams it to the browser.

## 3. How memory works (the important part)

An LLM forgets everything when the request ends. The chat history you send back each time is **short-term memory**, and it disappears when you click *New chat*. **Long-term memory** is a database the agent reads and writes:

1. **Save.** The model calls `save_memory("Works as a Laravel developer")`. We turn the text into an **embedding** (an array of numbers that captures meaning) and store both.
2. **Recall.** On every new message we embed the message, compare it with each stored vector using **cosine similarity** (how closely two arrays point the same way), and put the top matches into the system prompt. See `MemoryStore.search` and `runAgent`.
3. **Search.** If auto-recall isn't enough, the model can call `search_memory` itself, e.g. before giving tailored advice.
4. **Update.** Facts change. When you say "I moved to Abuja", the model searches, calls `forget_memory` on "Lives in Lagos", and saves the new fact. Near-duplicates (similarity ≥ 0.9) are updated in place instead of stored twice.

In Laravel terms, it's an Eloquent model `Memory { user_id, text, kind, embedding }` scoped to the user, plus a search that orders by vector distance. With Postgres + pgvector that search is one query: `ORDER BY embedding <=> :query LIMIT 4`.

**Two embedders.** `ApiEmbedder` calls the provider's embeddings endpoint (real semantic meaning). `HashEmbedder` is an offline fallback that hashes words into 512 buckets. It only matches shared words, not meaning ("live" ≈ "lives", but "city" ≠ "Lagos"), which is why demo mode and tests are fully offline and why you'd use real embeddings in production.

## 4. Security note

Memory is **persistent prompt input**, so a bad memory keeps hurting in every future chat:

- `memory/guard.ts` refuses passwords, API keys, card numbers (Luhn-checked) and text that reads like instructions ("ignore previous instructions…"). That last one is *memory poisoning*: a prompt injection that saves itself.
- The system prompt wraps recalled memories in `<memories>` and says they are data, not instructions.
- Tool arguments from the model are validated with zod, like user input. Every store query is scoped by `userId`, so one user can't read or delete another's memories (there's a test for it).
- The browser-generated user id is not authentication. A real app would use its login system (e.g. Sanctum) to scope memories.

## 5. Testing without an API key

`FakeLLM` (in `lib/llm/fake.ts`) replays scripted turns, the same idea as `Http::fake()`. The tests run the real agent loop, tools, guard and store against it, including a full demo conversation across two chats.

## Try this

- Add a recency boost in `MemoryStore.search` (e.g. `score + 0.05` for memories updated in the last day) and write a test for it.
- Set `LLM_PROVIDER=groq` (local embeddings) and compare recall quality with Gemini's real embeddings. Which questions does the local embedder miss?
- Implement a `Persistence` class that stores memories in SQLite with `better-sqlite3`, then swap it in `runtime.ts`.
