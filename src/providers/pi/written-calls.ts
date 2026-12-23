import { randomUUID } from 'node:crypto';
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessageEvent,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type ToolCall,
} from '@earendil-works/pi-ai';

type Stream = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => ReturnType<typeof createAssistantMessageEventStream>;
type Tools = NonNullable<Context['tools']>;

const openings = ['<tool_call>', '<function='];
const block =
  /^\s*(?:<tool_call>\s*)?(?:<function=([\w.-]+)>([\s\S]*?)<\/function>|(\{[\s\S]*?\}))\s*<\/tool_call>/;
const parameter = /<parameter=([\w.-]+)>\n?([\s\S]*?)\n?<\/parameter>/g;

const mayBeCalls = (text: string) => {
  const start = text.trimStart();
  return openings.some((opening) => start.startsWith(opening) || opening.startsWith(start));
};

const parsed = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};

function writtenArguments(tool: Tools[number], body: string) {
  const { properties } = tool.parameters as { properties?: Record<string, { type?: unknown }> };
  return Object.fromEntries(
    [...body.matchAll(parameter)].map(([, name, value]) => {
      const type = properties?.[name!]?.type;
      const text = type === 'string' || (!type && !/^\s*[[{]/.test(value!));
      return [name!, text ? value! : (parsed(value!) ?? value!)];
    }),
  );
}

export function writtenCalls(text: string, tools: Tools = []): ToolCall[] | undefined {
  const calls: ToolCall[] = [];
  let rest = text;
  while (rest.trim()) {
    const [whole, name, body, json] = block.exec(rest) ?? [];
    const call = json ? (parsed(json) as { name?: unknown; arguments?: unknown }) : { name };
    const tool = tools.find((entry) => entry.name === call?.name);
    const input = tool && (json ? call!.arguments : writtenArguments(tool, body!));
    if (!whole || !input || typeof input !== 'object') return undefined;
    calls.push({
      type: 'toolCall',
      id: `call_${randomUUID()}`,
      name: tool!.name,
      arguments: input as ToolCall['arguments'],
    });
    rest = rest.slice(whole.length);
  }
  return calls.length ? calls : undefined;
}

export function runWrittenCalls(stream: Stream): Stream {
  return (model, context, options) => {
    const upstream = stream(model, context, options);
    const out = createAssistantMessageEventStream();
    const relay = async () => {
      let held: AssistantMessageEvent[] | undefined;
      let text = '';
      for await (const event of upstream) {
        if (event.type === 'text_start' && !held) {
          held = [];
          text = '';
        }
        if (event.type === 'text_delta') text += event.delta;
        if (held && event.type.startsWith('text_') && mayBeCalls(text)) {
          held.push(event);
          continue;
        }
        const calls =
          held && event.type === 'done' && event.reason === 'stop'
            ? writtenCalls(
                event.message.content
                  .flatMap((part) => (part.type === 'text' ? part.text : []))
                  .join('\n'),
                context.tools,
              )
            : undefined;
        if (calls && event.type === 'done') {
          const { message } = event;
          const kept = message.content.filter((part) => part.type !== 'text');
          message.content = [...kept, ...calls];
          message.stopReason = 'toolUse';
          calls.forEach((toolCall, index) => {
            const at = { contentIndex: kept.length + index, partial: message };
            out.push({ type: 'toolcall_start', ...at });
            out.push({
              type: 'toolcall_delta',
              delta: JSON.stringify(toolCall.arguments),
              ...at,
            });
            out.push({ type: 'toolcall_end', toolCall, ...at });
          });
          out.push({ type: 'done', reason: 'toolUse', message });
          continue;
        }
        for (const earlier of held ?? []) out.push(earlier);
        held = undefined;
        out.push(event);
      }
      out.end(await upstream.result());
    };
    void relay();
    return out;
  };
}
