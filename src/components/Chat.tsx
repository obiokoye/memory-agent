"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AgentEvent } from "@/lib/agent/agent";
import type { Memory, ScoredMemory } from "@/lib/memory/store";

interface TraceItem {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: Record<string, unknown>;
}

interface UIMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  recalled?: ScoredMemory[];
  trace: TraceItem[];
  pending?: boolean;
  error?: string;
}

interface Props {
  demoReason: string | null;
  modelLabel: string;
  embedderLabel: string;
  suggestions: string[];
}

const USER_KEY = "memory-agent-user";

function getUserId(): string {
  const fresh = () =>
    (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, "");
  try {
    const existing = localStorage.getItem(USER_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
    const id = fresh();
    localStorage.setItem(USER_KEY, id);
    return id;
  } catch {
    return fresh();
  }
}

let counter = 0;
const uid = () => `m${Date.now()}${counter++}`;

export default function Chat({ demoReason, modelLabel, embedderLabel, suggestions }: Props) {
  const [userId, setUserId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [recalledIds, setRecalledIds] = useState<Record<string, number>>({});
  const [freshIds, setFreshIds] = useState<Set<string>>(new Set());
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"chat" | "memory">("chat");
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => setUserId(getUserId()), []);

  const refreshMemories = useCallback(async () => {
    if (!userId) return;
    const res = await fetch(`/api/memories?userId=${encodeURIComponent(userId)}`);
    if (res.ok) setMemories(((await res.json()) as { memories: Memory[] }).memories);
  }, [userId]);

  useEffect(() => {
    void refreshMemories();
  }, [refreshMemories]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const update = (id: string, fn: (m: UIMessage) => UIMessage) =>
    setMessages((all) => all.map((m) => (m.id === id ? fn(m) : m)));

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy || !userId) return;
    setInput("");
    setBusy(true);
    setTab("chat");

    const history = messages
      .filter((m) => !m.pending && !m.error && m.content)
      .slice(-20)
      .map(({ role, content }) => ({ role, content }));
    const assistantId = uid();
    setMessages((all) => [
      ...all,
      { id: uid(), role: "user", content: message, trace: [] },
      { id: assistantId, role: "assistant", content: "", trace: [], pending: true },
    ]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, message, history }),
      });
      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(err?.error ?? `Request failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) handleEvent(assistantId, JSON.parse(line) as AgentEvent);
        }
      }
    } catch (err) {
      update(assistantId, (m) => ({ ...m, error: (err as Error).message }));
    } finally {
      update(assistantId, (m) => ({ ...m, pending: false }));
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  function handleEvent(id: string, event: AgentEvent) {
    switch (event.type) {
      case "recall":
        setRecalledIds(Object.fromEntries(event.memories.map((m) => [m.id, m.score])));
        update(id, (m) => ({ ...m, recalled: event.memories }));
        break;
      case "tool_call":
        update(id, (m) => ({
          ...m,
          trace: [...m.trace, { id: event.id, name: event.name, args: event.args }],
        }));
        break;
      case "tool_result": {
        update(id, (m) => ({
          ...m,
          trace: m.trace.map((t) => (t.id === event.id ? { ...t, result: event.result } : t)),
        }));
        // Memories the agent found by searching count as recalled too.
        const found = event.result.results as ScoredMemory[] | undefined;
        if (event.name === "search_memory" && found?.length) {
          setRecalledIds((ids) => ({ ...ids, ...Object.fromEntries(found.map((m) => [m.id, m.score])) }));
        }
        const saved = event.result.memory as Memory | undefined;
        if (saved?.id) setFreshIds((s) => new Set(s).add(saved.id));
        if (event.name === "save_memory" || event.name === "forget_memory") void refreshMemories();
        break;
      }
      case "text":
        update(id, (m) => ({ ...m, content: m.content + event.delta }));
        break;
      case "error":
        update(id, (m) => ({ ...m, error: event.message }));
        break;
      case "done":
        break;
    }
  }

  async function forget(id: string) {
    if (!userId) return;
    await fetch(`/api/memories/${encodeURIComponent(id)}?userId=${encodeURIComponent(userId)}`, {
      method: "DELETE",
    });
    void refreshMemories();
  }

  async function clearAll() {
    if (!userId || !confirm("Delete everything I remember about you?")) return;
    await fetch(`/api/memories?userId=${encodeURIComponent(userId)}`, { method: "DELETE" });
    setRecalledIds({});
    void refreshMemories();
  }

  function newChat() {
    setMessages([]);
    setRecalledIds({});
    setFreshIds(new Set());
    inputRef.current?.focus();
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>
            <BrainIcon />
          </span>
          <div>
            <h1>Memory Agent</h1>
            <p className="sub">Chat that remembers you across conversations</p>
          </div>
        </div>
        <div className="top-actions">
          {demoReason && (
            <span className="demo-badge" title={`Demo mode is on: ${demoReason}`}>
              Demo mode: scripted AI replies
            </span>
          )}
          <button className="btn ghost" onClick={newChat} disabled={busy}>
            <PlusIcon /> New chat
          </button>
        </div>
      </header>

      {demoReason && <div className="demo-strip">Demo mode: scripted AI replies</div>}

      <nav className="tabs" aria-label="Views">
        <button className={tab === "chat" ? "active" : ""} onClick={() => setTab("chat")}>
          Chat
        </button>
        <button className={tab === "memory" ? "active" : ""} onClick={() => setTab("memory")}>
          Memory <span className="count">{memories.length}</span>
        </button>
      </nav>

      <main className="layout">
        <section className={`chat ${tab === "chat" ? "show" : ""}`} aria-label="Chat">
          <div className="messages" ref={scrollRef}>
            {messages.length === 0 ? (
              <div className="empty">
                <h2>I remember you, even in a new chat.</h2>
                <p>
                  Tell me about yourself. I save durable facts as vectors, recall the relevant
                  ones on every message, and you can see and delete all of it on the right.
                </p>
                <div className="suggestions">
                  {suggestions.map((s) => (
                    <button key={s} className="chip" onClick={() => void send(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) => <Message key={m.id} message={m} />)
            )}
          </div>

          {messages.length > 0 && (
            <div className="quick" aria-label="Suggestions">
              {suggestions.map((s) => (
                <button key={s} className="chip small" onClick={() => void send(s)} disabled={busy}>
                  {s}
                </button>
              ))}
            </div>
          )}

          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              void send(input);
            }}
          >
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(input);
                }
              }}
              placeholder="Message Memory Agent…"
              rows={1}
              maxLength={2000}
              aria-label="Message"
            />
            <button className="btn primary" type="submit" disabled={busy || !input.trim()}>
              {busy ? "Thinking…" : "Send"}
            </button>
          </form>
          <p className="meta">
            {modelLabel} · embeddings: {embedderLabel}
          </p>
        </section>

        <aside className={`memory ${tab === "memory" ? "show" : ""}`} aria-label="Long-term memory">
          <div className="memory-head">
            <div>
              <h2>Long-term memory</h2>
              <p className="sub">Stored as vectors · survives new chats</p>
            </div>
            <button className="btn ghost small" onClick={() => void clearAll()} disabled={!memories.length}>
              Clear
            </button>
          </div>
          {memories.length === 0 ? (
            <p className="memory-empty">Nothing yet. Introduce yourself and watch this fill up.</p>
          ) : (
            <ul className="memory-list">
              {memories.map((m) => {
                const score = recalledIds[m.id];
                return (
                  <li
                    key={m.id}
                    className={`memory-item ${score !== undefined ? "recalled" : ""} ${
                      freshIds.has(m.id) ? "fresh" : ""
                    }`}
                  >
                    <div className="memory-row">
                      <span className={`kind ${m.kind}`}>{m.kind}</span>
                      {score !== undefined && <span className="badge gold">recalled · {score.toFixed(2)}</span>}
                      {freshIds.has(m.id) && score === undefined && <span className="badge green">new</span>}
                      <button className="x" onClick={() => void forget(m.id)} aria-label={`Forget "${m.text}"`}>
                        ×
                      </button>
                    </div>
                    <p>{m.text}</p>
                    <span className="mid">#{m.id}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
      </main>
    </div>
  );
}

function Message({ message }: { message: UIMessage }) {
  if (message.role === "user") {
    return (
      <div className="msg user">
        <div className="bubble">{message.content}</div>
      </div>
    );
  }
  return (
    <div className="msg assistant">
      <div className="avatar" aria-hidden>
        <BrainIcon />
      </div>
      <div className="body">
        {message.recalled && message.recalled.length === 0 && (
          <div className="trace recall-none">Auto-recall: no closely related memories</div>
        )}
        {message.recalled && message.recalled.length > 0 && (
          <div className="trace recall">
            <span className="trace-title">
              <SparkIcon /> Recalled {message.recalled.length}{" "}
              {message.recalled.length === 1 ? "memory" : "memories"}
            </span>
            {message.recalled.map((m) => (
              <span key={m.id} className="pill">
                {m.text} <em>{m.score.toFixed(2)}</em>
              </span>
            ))}
          </div>
        )}
        {message.trace.map((t) => (
          <ToolLine key={t.id} item={t} />
        ))}
        {(message.content || message.pending) && (
          <div className="bubble">
            {message.content ? renderText(message.content) : <span className="typing"><i /><i /><i /></span>}
          </div>
        )}
        {message.error && <div className="error">{message.error}</div>}
      </div>
    </div>
  );
}

function ToolLine({ item }: { item: TraceItem }) {
  const r = item.result;
  let icon = <SearchIcon />;
  let label = item.name;
  let detail = "";
  let tone = "";
  switch (item.name) {
    case "save_memory":
      icon = <SaveIcon />;
      label = r?.status === "rejected" ? "Refused to save" : r?.status === "updated" ? "Updated memory" : "Saved memory";
      tone = r?.status === "rejected" ? "bad" : "good";
      detail = r?.status === "rejected" ? String(r.reason) : String(item.args.text ?? "");
      break;
    case "search_memory":
      label = "Searched memory";
      detail = `“${String(item.args.query ?? "")}”${
        r ? ` → ${plural((r.results as unknown[] | undefined)?.length ?? 0, "result")}` : ""
      }`;
      break;
    case "list_memories":
      icon = <ListIcon />;
      label = "Listed memories";
      detail = r ? plural(Number(r.count ?? 0), "item") : "";
      break;
    case "forget_memory":
      icon = <TrashIcon />;
      label = "Forgot memory";
      tone = "warn";
      detail = `#${String(item.args.id ?? "")}${r?.status === "not_found" ? " (not found)" : ""}`;
      break;
  }
  return (
    <div className={`trace tool ${tone} ${r ? "" : "running"}`}>
      <span className="trace-title">
        {icon} {label}
      </span>
      <span className="detail">{detail}</span>
      <code>{item.name}()</code>
    </div>
  );
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Minimal markdown: paragraphs, "- " and "1. " lists, **bold**. */
function renderText(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const items = list.items.map((it, i) => <li key={i}>{bold(it)}</li>);
    out.push(list.ordered ? <ol key={out.length}>{items}</ol> : <ul key={out.length}>{items}</ul>);
    list = null;
  };
  for (const line of text.split("\n")) {
    const bullet = /^\s*-\s+(.*)/.exec(line);
    const numbered = /^\s*\d+\.\s+(.*)/.exec(line);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      if (!list || list.ordered !== ordered) {
        flush();
        list = { ordered, items: [] };
      }
      list.items.push((bullet ?? numbered)![1]!);
    } else {
      flush();
      if (line.trim()) out.push(<p key={out.length}>{bold(line)}</p>);
    }
  }
  flush();
  return out;
}

function bold(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : part,
  );
}

const svg = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
function BrainIcon() {
  return (
    <svg {...svg} width={20} height={20}>
      <path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 3 3h0a3 3 0 0 0 3-3V7a3 3 0 0 0-3-3Z" />
      <path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-3 3h0a3 3 0 0 1-3-3" />
    </svg>
  );
}
function PlusIcon() {
  return <svg {...svg}><path d="M12 5v14M5 12h14" /></svg>;
}
function SparkIcon() {
  return <svg {...svg}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" /></svg>;
}
function SaveIcon() {
  return <svg {...svg}><path d="M5 3h11l3 3v15H5z" /><path d="M8 3v5h7M8 21v-7h8v7" /></svg>;
}
function SearchIcon() {
  return <svg {...svg}><circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /></svg>;
}
function ListIcon() {
  return <svg {...svg}><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" /></svg>;
}
function TrashIcon() {
  return <svg {...svg}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>;
}
