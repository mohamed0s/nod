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

const openings = ['<tool_call>', '<function='];
const onlyCalls =
  /^\s*(?:<tool_call>\s*)?(?:<function=([\w.-]+)>[\s\S]*<\/function>|\{\s*"name"\s*:\s*"([\w.-]+)"[\s\S]*\})\s*(?:<\/tool_call>\s*)?$/;

const mayBeCalls = (text: string) => {
  const start = text.trimStart();
  return openings.some((opening) => start.startsWith(opening) || opening.startsWith(start));
};

export function loadWrittenTool(stream: Stream, unloaded: (name: string) => boolean): Stream {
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
        if (held && event.type === 'thinking_end') {
          out.push(event);
          continue;
        }
        const [, tagged, named] =
          (held && event.type === 'done' && event.reason === 'stop' && onlyCalls.exec(text)) || [];
        const name = tagged ?? named;
        if (name && event.type === 'done' && unloaded(name)) {
          const { message } = event;
          const toolCall: ToolCall = {
            type: 'toolCall',
            id: `call_${randomUUID()}`,
            name: 'nod_tool_search',
            arguments: { query: name },
          };
          const kept = message.content.filter(
            (part) => part.type !== 'text' || !onlyCalls.test(part.text),
          );
          message.content = [...kept, toolCall];
          message.stopReason = 'toolUse';
          const at = { contentIndex: kept.length, partial: message };
          out.push({ type: 'toolcall_start', ...at });
          out.push({ type: 'toolcall_delta', delta: JSON.stringify(toolCall.arguments), ...at });
          out.push({ type: 'toolcall_end', toolCall, ...at });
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
