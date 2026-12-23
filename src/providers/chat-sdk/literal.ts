import { convertEmojiPlaceholders, parseMarkdown, walkAst } from 'chat';
import { splitMessage } from '@chat-adapter/whatsapp';
import { whatsappText } from './format.ts';

export function hasLiteralBlock(markdown: string, literal: string) {
  const root = parseMarkdown(markdown);
  const blocks = root.children.filter((node) => node.type === 'code');
  let count = 0;
  walkAst(root, (node) => {
    if (node.type === 'code') count++;
    return node;
  });
  return count === 1 && blocks.length === 1 && blocks[0]!.value === literal;
}

export function canDeliverWhatsAppLiteral(markdown: string, literal: string) {
  const formatted = whatsappText(markdown);
  return (
    hasLiteralBlock(markdown, literal) &&
    formatted.split('```').length === 3 &&
    convertEmojiPlaceholders(formatted, 'whatsapp') === formatted &&
    splitMessage(formatted).length === 1
  );
}
