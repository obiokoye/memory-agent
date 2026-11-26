import Chat from "@/components/Chat";
import { DEMO_PROMPTS } from "@/lib/llm/demo-script";
import { getRuntime } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export default function Page() {
  const { config, embedder } = getRuntime();
  return (
    <Chat
      demoReason={config.demoReason}
      modelLabel={config.demoMode ? "scripted demo model" : `${config.provider.name} · ${config.model}`}
      embedderLabel={embedder.id}
      suggestions={DEMO_PROMPTS}
    />
  );
}
