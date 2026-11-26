# 🧠 Memory Agent

> **Day 17 of [30 Days of AI Agents](https://github.com/obiokoye)**: a chat agent with long-term vector memory. Tell it about yourself once; start a new chat and it still knows you.

![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![Tests](https://github.com/obiokoye/memory-agent/actions/workflows/tests.yml/badge.svg)
![License](https://img.shields.io/badge/license-MIT-green)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fobiokoye%2Fmemory-agent&env=GEMINI_API_KEY&envDescription=Optional.%20Leave%20empty%20to%20run%20in%20demo%20mode)

![Memory Agent in demo mode: a new chat uses stored memories, then updates a fact that changed](docs/screenshot.png)

```text
chat 1  you › Hi, I'm Nick, a Laravel developer in Lagos. I prefer TypeScript examples.
          💾 save_memory("Works as a Laravel developer")  💾 save_memory("Lives in Lagos") …
chat 2  you › What should I build this weekend?
          🔎 search_memory("works as developer, prefers, …") → 2 results
        agent › Since you work as a Laravel developer and prefer TypeScript examples, here are three weekend builds…
        you › I just moved to Abuja.
          🔎 search_memory  🗑 forget_memory(#1a702b91)  💾 save_memory("Lives in Abuja")
```

## What it shows

- **Short-term vs long-term memory**: the current chat history is sent with each request (short-term); durable facts go into a vector store that outlives the chat (long-term).
- **Embeddings and vector search**: each memory is stored with an embedding. Every message is embedded too, and the closest memories (cosine similarity) are injected into the system prompt automatically.
- **Memory as tools**: the model decides what to remember with `save_memory`, `search_memory`, `list_memories` and `forget_memory`. It updates stale facts by forgetting the old one and saving the new one.
- **Memory safety**: a guard refuses to store passwords, API keys, card numbers and prompt-injection text, because anything stored is fed back into future prompts. Recalled memories are marked as data, not instructions.
- **User control**: a live memory panel shows every stored fact, highlights what was recalled for the current message, and lets the user delete any of it.
- **Streaming agent loop**: the server streams recall, tool calls, tool results and text as NDJSON so the UI shows the agent working in real time.
- **Swappable providers**: Gemini, Groq, OpenAI or Anthropic through one OpenAI-compatible client.
- **Tests without API keys**: a fake LLM drives the real agent loop and memory store, so CI runs for free.

## Quick start

Requires Node.js 20+.

```bash
git clone https://github.com/obiokoye/memory-agent.git
cd memory-agent
npm install
cp .env.example .env     # add a free Gemini key from https://aistudio.google.com/apikey
npm run dev
```

Open http://localhost:3000.

### Windows (PowerShell or Command Prompt)

```bat
git clone https://github.com/obiokoye/memory-agent.git
cd memory-agent
npm install
copy .env.example .env
notepad .env
npm run dev
```

Paste your key after `GEMINI_API_KEY=` in Notepad and save (or leave it empty for demo mode), then open http://localhost:3000.

## Demo mode

No key? It still works. When no provider key is set (or `DEMO_MODE=true`), the app shows **"Demo mode: scripted AI replies"** and uses the same fake LLM the tests use, with a few scripted conversations (introduce yourself, ask for ideas, say you moved, ask what it remembers, try to store a password). The memory side is fully real: the scripted model calls the same tools, guard and vector store, using the built-in local embedder.

Try the suggestion chips, then click **New chat** and ask *"What do you remember about me?"*

## Providers

| `LLM_PROVIDER` | Key variable        | Default chat model        | Embeddings                       | Free tier |
|----------------|---------------------|---------------------------|----------------------------------|-----------|
| `gemini`       | `GEMINI_API_KEY`    | `gemini-2.5-flash`        | `gemini-embedding-001`           | ✅ |
| `groq`         | `GROQ_API_KEY`      | `llama-3.3-70b-versatile` | local (Groq has no embeddings API) | ✅ |
| `openai`       | `OPENAI_API_KEY`    | `gpt-4o-mini`             | `text-embedding-3-small`         | ❌ |
| `anthropic`    | `ANTHROPIC_API_KEY` | `claude-haiku-4-5`        | local (no embeddings API)        | ❌ |

Override with `LLM_MODEL=...` and `EMBEDDING_MODEL=...`. Set `EMBEDDINGS=local` to never call an embeddings API. If you change embedding model, stored memories are re-embedded automatically on the next search.

## Where memories are stored

A JSON file (`.data/memories.json` by default, `MEMORY_FILE` to change it), written atomically and scoped by an anonymous per-browser user id. On Vercel the file lives in `/tmp`, which is per-instance and temporary, so treat a hosted copy as a demo. For production, implement the small `Persistence` interface in `src/lib/memory/store.ts` with Postgres + pgvector, and use real authentication instead of the browser id.

## Project structure

```text
src/
  app/
    page.tsx                  # server component: reads config, renders <Chat>
    api/chat/route.ts         # POST: runs the agent, streams NDJSON events
    api/memories/route.ts     # GET list / DELETE all for a user
    api/memories/[id]/route.ts# DELETE one memory
  components/Chat.tsx         # chat UI + live memory panel (client component)
  lib/
    agent/agent.ts            # the agent loop: recall → prompt → model ⇄ tools
    agent/tools.ts            # memory tools: JSON schemas + zod validation
    agent/prompt.ts           # system prompt with the recalled memories
    memory/store.ts           # vector store: add (dedupe), search, remove
    memory/embedder.ts        # API embedder + offline hashing embedder
    memory/guard.ts           # what may never be stored
    llm/openai.ts             # streaming OpenAI-compatible client
    llm/fake.ts               # fake LLM for tests and demo mode
    llm/demo-script.ts        # scripted demo conversations
    config.ts / runtime.ts / http.ts
tests/                        # vitest, no network or API key needed
```

## How to extend

- **New memory kind**: add it to `MEMORY_KINDS` in `store.ts`; the tool schema and UI pick it up.
- **Real database**: implement `Persistence` (`load` / `save`), or replace `MemoryStore.search` with a pgvector `ORDER BY embedding <=> $1` query.
- **Memory decay**: add a recency boost to the score in `search` so newer facts win ties.
- **New tool**: add a schema to `TOOL_SPECS` and a case to `runTool` in `tools.ts`.

## Run tests

```bash
npm test          # 34 tests, offline
npm run build     # production build (what Vercel runs)
```

New to TypeScript and Next.js? See **[LEARN.md](LEARN.md)**, which walks through this codebase in Laravel terms.

---

MIT © Nicholas Okoye
