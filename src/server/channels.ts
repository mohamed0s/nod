import { laterSupersedingTurnSql, waitingTurnSql } from './turn-chain.ts';
import { presentationSchema, presentationText } from '../shared/presentation.ts';
import {
  answerChoicesSchema,
  choiceAnswerText,
  questionWithChoices,
} from '../shared/answer-choices.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { Artifact, ChannelBlockReason, SubmitMessageResponse } from '../shared/contracts.ts';
import type { FastifyInstance } from 'fastify';
import pg, { type Pool, type PoolClient } from 'pg';
import { z } from 'zod';
import { classifyVerificationReply, securityCodeIn } from '../shared/verification-code.ts';
import { isMessageReaction } from '../shared/emoji.ts';
import { afterCommit, transaction } from './transaction.ts';
import { logFailure, logRepeatedFailure } from './failure-log.ts';
import { languageText } from './communication.ts';
import { ChannelMediaFailure, type ChannelMedia } from './channel-media.ts';
import type { WorkAdmission } from './work-admission.ts';
import type { LiveWork } from './activity.ts';
import {
  MessagingConnectionError,
  MessagingRefusedError,
  MessagingTopicError,
} from '../ports/messaging.ts';
import type {
  ChannelPairingRequest,
  InboundApproval,
  InboundInteraction,
  InboundMessage,
  InboundReaction,
  MessagingAttachment,
  MessagingChannel,
  MessagingTransport,
  TapResult,
} from '../ports/messaging.ts';
import { createCardInteractions } from './card-interactions.ts';
import type { ChatConfirmationInput } from './approvals.ts';
import { channelText } from './channel-text.ts';
import { appPages } from '../shared/app-links.ts';
import { pendingAnswerChoicesSql } from './answer-choices.ts';
import { ownerStarted } from './turn-chain.ts';
import { maybeSentBefore, sentBefore } from './chat-scope.ts';

const fromBot = `m.speaker_bot_id IS NULL AND EXISTS (SELECT 1 FROM bots mb WHERE mb.id=m.bot_id AND mb.owner_id=m.owner_id AND mb.archived_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM turns bu JOIN tasks bt ON bt.id=bu.task_id AND bt.owner_id=bu.owner_id
    WHERE bu.id=m.turn_id AND bu.owner_id=m.owner_id AND bt.main_message_id IS NOT NULL
      AND (bt.report_main OR bt.coordinator_id IS NOT NULL OR bt.own_since IS NULL OR m.created_at<bt.own_since))`;
const fromNod = 'm.speaker_bot_id IS NULL AND m.bot_id IS NULL';
const ownChat = `(${fromNod} OR ${fromBot})`;
const forTopic = `(${fromBot} AND EXISTS (SELECT 1 FROM channel_bot_topics ft WHERE ft.owner_id=i.owner_id AND ft.provider=i.provider
  AND ft.account_id=i.account_id AND ft.sender_id=i.sender_id AND ft.bot_id=m.bot_id AND ft.created_at<=m.created_at))`;
const laterReply = `EXISTS (SELECT 1 FROM messages n WHERE n.turn_id=u.id AND n.owner_id=u.owner_id AND n.role='assistant'
  AND n.hidden_at IS NULL AND (n.text<>'' OR n.presentation IS NOT NULL) AND (n.created_at,n.id)>(m.created_at,m.id))`;
const replyCommand = /^\/(memory|context|usage)(?:@[A-Za-z0-9_]+)?$/i;
const taskCommand = /^\/(tasks|status|stop|clear)(?:@[A-Za-z0-9_]+)?$/i;

export async function channelReplyBot(
  client: Pick<Pool, 'query'>,
  ownerId: string,
  channel: string,
  id?: string,
) {
  if (!id) return undefined;
  return (
    await client.query<{ bot_id: string }>(
      `SELECT b.id AS bot_id FROM messages m
       JOIN channel_outbox o ON o.message_id=m.id AND o.state='sent'
       JOIN channel_inbox i ON i.source_id=o.source_id AND i.owner_id=m.owner_id
       LEFT JOIN messages p ON p.id=m.reply_to_message_id AND p.owner_id=m.owner_id
         AND p.thread_id=m.thread_id AND p.hidden_at IS NULL AND m.turn_id IS NULL AND m.role='assistant'
       JOIN bots b ON b.owner_id=m.owner_id AND b.id=COALESCE(m.bot_id, p.bot_id) AND b.archived_at IS NULL
       WHERE m.owner_id=$1 AND m.id=$2 AND i.channel=$3 AND m.hidden_at IS NULL`,
      [ownerId, id, channel],
    )
  ).rows[0]?.bot_id;
}
const activeRelaySql = `m.bot_id=t.bot_id AND t.state='open' AND NOT ${laterSupersedingTurnSql}
  AND (t.report_main OR EXISTS (SELECT 1 FROM tasks parent
    WHERE parent.owner_id=t.owner_id AND parent.id=t.coordinator_id AND parent.state='open'))`;

export type ChannelPresentation =
  | {
      kind: 'delivery';
      text: string;
      attachments: 'none' | 'pending' | 'in_nod';
      secureAction: boolean;
      files?: string[];
    }
  | { kind: 'verification_refused' }
  | {
      kind: 'media_failure';
      reason: ChannelMediaFailure['reason'];
      fileLimitMb?: number;
      languageMessage?: { at: string; text: string };
    }
  | { kind: 'paired'; channel: string }
  | {
      kind: 'command';
      command: 'memory' | 'usage' | 'tasks' | 'status' | 'stop';
      data: object;
      attachments?: 'none' | 'pending' | 'in_nod';
    };

interface ChannelOptions {
  present?: (threadId: string | null, input: ChannelPresentation) => Promise<string>;
  admission?: WorkAdmission;
  ownerId: string;
  transport: MessagingTransport;
  acceptVerification?: (
    text: string,
    input: {
      clientMessageId: string;
      channel: string;
      threadId?: string;
      replyToMessageId?: string;
      sessionId?: string;
      botId?: string;
      receiptOnly?: boolean;
      persistOrdinary: (client: PoolClient) => Promise<void>;
    },
  ) => Promise<
    | {
        turnId?: string | null;
        threadId?: string;
        messageText?: string;
        verificationStatus?: SubmitMessageResponse['verificationStatus'];
      }
    | undefined
  >;
  submit: (
    text: string,
    sourceId: string,
    client: PoolClient,
    channel: string,
    messageId: string,
    answer?: ChatConfirmationInput['answer'],
    replyToMessageId?: string,
    attachments?: Artifact[],
    onInserted?: () => void,
    stopSignal?: AbortSignal,
    botId?: string,
  ) => Promise<string>;
  stopSignal?: () => AbortSignal;
  messageAccepted?: () => (channel: string) => void;
  answer?: (
    text: string,
    channel: string,
    replyToMessageId?: string,
    shownMessageId?: string,
    botId?: string,
  ) => Promise<ChatConfirmationInput['answer']>;
  acceptApproval?: (
    client: PoolClient,
    input: {
      threadId: string;
      messageId: string;
      approvalId: string;
      channel: string;
      approved: boolean;
      label?: string;
      stopSignal?: AbortSignal;
    },
  ) => Promise<void>;
  acceptInteraction?: (
    client: PoolClient,
    input: {
      threadId: string;
      sourceId: string;
      channel: string;
      messageId: string;
      replyToMessageId: string;
      text: string;
      choiceIds: string[];
      stopSignal?: AbortSignal;
    },
  ) => Promise<string>;
  reacted?: (messageId: string, reaction: string | null) => Promise<unknown>;
  subscribe: (listener: () => void) => () => void;
  refresh?: () => void;
  intervalMs?: number;
  resolveAttachments?: (threadId: string, ids: string[]) => Promise<MessagingAttachment[]>;
  media?: ChannelMedia;
  modelConfigured?: () => boolean;
  verificationPending?: (channel: string) => Promise<boolean>;
  isRetirableScheduleConfirmation?: (messageId: string) => Promise<boolean>;
  classifyRetiredReply?: (
    text: string,
    expiredConfirmation: string,
  ) => Promise<'new' | 'stale' | 'uncertain'>;
  attributeMediaUsage?(client: PoolClient, ids: string[], turnId: string): Promise<void>;
  pair?: (request: ChannelPairingRequest, signal: AbortSignal) => Promise<boolean>;
  activeThread?: (client: PoolClient) => Promise<{ id: string }>;
  activity?: () => Promise<LiveWork[]>;
  commandReply?: (
    command: 'memory' | 'usage',
    botId?: string,
  ) => Promise<
    (
      client: PoolClient,
      threadId: string | null,
    ) => Promise<{ text: string; attachments: Artifact[]; presentation?: ChannelPresentation }>
  >;
  taskCommand?: (
    client: PoolClient,
    command: 'tasks' | 'status' | 'stop' | 'clear',
    replyToMessageId?: string,
    hasReply?: boolean,
    channel?: string,
    botId?: string,
  ) => Promise<{
    threadId: string;
    replies: Array<{ text: string; replyToMessageId?: string; presentation?: ChannelPresentation }>;
    afterCommit?: () => Promise<void>;
  }>;
}
interface ChannelIdentity {
  provider: string;
  account_id: string;
  sender_id: string;
}
interface InboxRow extends ChannelIdentity {
  source_id: string;
  thread_id: string;
  topic_id: string | null;
  provider_reply_id: string | null;
  created_at: Date;
  text: string;
  message_id: string | null;
  attachments: Artifact[];
  conversation_thread_id: string | null;
  media_usage_ids: string[];
}
interface OutboxRow extends ChannelIdentity {
  speaker: string | null;
  message_id: string;
  owner_id: string;
  message_thread_id: string | null;
  thread_id: string;
  source_topic_id: string | null;
  turn_id: string | null;
  bot_id: string | null;
  text: string;
  attachments: unknown[];
  reply_to_message_id: string | null;
  presentation: ChannelPresentation | null;
  message_presentation: unknown;
  answer_choices: unknown;
  answer_choices_pending: boolean;
  browser_handoff: boolean;
  web: boolean;
  quiet: boolean;
  created_at: Date;
}
const messageSchema = z
  .object({
    channelId: z.string().regex(/^[a-z][a-z0-9_-]{0,50}$/),
    accountId: z.string().min(1),
    senderId: z.string().min(1),
    messageId: z.string().min(1),
    threadId: z.string().min(1),
    topicId: z.string().min(1).max(64).optional(),
    text: z.string().trim().max(100_000),
    attachments: z
      .array(
        z.object({
          name: z.string().min(1).max(255),
          mimeType: z.string().min(1).max(200),
          size: z.number().int().nonnegative(),
          voice: z.boolean().optional(),
          source: z.enum(['sticker', 'sticker-preview', 'location', 'contact']).optional(),
          read: z.custom<MessagingAttachment['read']>((value) => typeof value === 'function'),
        }),
      )
      .max(10)
      .optional(),
    sentAt: z.date(),
    replyToMessageId: z.string().min(1).optional(),
    quotesUnknownNod: z.boolean().optional(),
  })
  .refine((message) => Boolean(message.text || message.attachments?.length));
const reactionSchema = z.object({
  channelId: z.string().regex(/^[a-z][a-z0-9_-]{0,50}$/),
  accountId: z.string().min(1).max(256),
  senderId: z.string().min(1).max(256),
  messageId: z.string().min(1).max(256),
  reaction: z.string().max(64).refine(isMessageReaction).nullable(),
});

function providerNumber(row: ChannelIdentity & { source_id: string }) {
  const id = row.source_id.slice(`channel:${row.provider}:${row.account_id}:`.length);
  return /^-?[0-9]+:([0-9]+)$/.exec(id)?.[1] ?? null;
}

const inNodTopicSql = (row: string) =>
  `(${row}.topic_id IS NULL OR EXISTS (SELECT 1 FROM channel_main_topics nt WHERE nt.owner_id=i.owner_id AND nt.provider=i.provider
    AND nt.account_id=i.account_id AND nt.sender_id=i.sender_id AND nt.topic_id=${row}.topic_id))`;

export const channelBlockReasons = Object.keys({
  message_owner_changed: true,
  question_closed: true,
  channel_access_changed: true,
  reply_window_closed: true,
  message_changed: true,
  presentation_unavailable: true,
  thread_changed: true,
  topics_off: true,
  topic_unavailable: true,
  topic_unreachable: true,
  copy_expired: true,
} satisfies Record<ChannelBlockReason, true>) as ChannelBlockReason[];

const nodTopic = 'Nod';
const channelNames: Record<string, string> = { telegram: 'Telegram', whatsapp: 'WhatsApp' };
const longestWaitMs = 3 * 86_400_000;

function conversationChannel(row: ChannelIdentity) {
  const identity = createHash('sha256')
    .update(JSON.stringify([row.account_id, row.sender_id]))
    .digest('hex')
    .slice(0, 32);
  return `${row.provider}:${identity}`;
}

function inboundMessageId(ownerId: string, sourceId: string) {
  const bytes = createHash('sha256')
    .update(JSON.stringify([ownerId, sourceId]))
    .digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const id = bytes.subarray(0, 16).toString('hex');
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

async function presentChannelText(
  threadId: string | null,
  input: ChannelPresentation,
  present: ChannelOptions['present'],
) {
  if (!present) throw new Error('Channel presentation is unavailable.');
  const text = z
    .string()
    .trim()
    .min(1)
    .parse(await present(threadId, input));
  const safe = channelText(text);
  if (safe.secureAction || safe.artifact)
    throw new Error('Channel presentation contains a private link.');
  return safe.text;
}

export async function channelReply(
  text: string,
  options: {
    threadId: string | null;
    hasAttachments?: boolean;
    deliversAttachments?: boolean;
    browserHandoff?: boolean;
    present?: ChannelOptions['present'];
    fallbackText?: string;
  },
) {
  const safe = channelText(text);
  const fallback = options.fallbackText ? channelText(options.fallbackText).text : '';
  safe.secureAction ||= options.browserHandoff === true;
  const attachments = options.deliversAttachments
    ? 'pending'
    : options.hasAttachments || safe.artifact
      ? 'in_nod'
      : 'none';
  const needsPresentation =
    safe.secureAction ||
    attachments === 'in_nod' ||
    (attachments === 'pending' && Boolean(safe.text)) ||
    (!safe.text && !fallback && attachments === 'none');
  return needsPresentation
    ? await presentChannelText(
        options.threadId,
        { kind: 'delivery', text: safe.text, attachments, secureAction: safe.secureAction },
        options.present,
      )
    : safe.text || fallback;
}

export async function createChannels(pool: Pool, options: ChannelOptions) {
  const { ownerId } = options;
  let sendFencePool: Pool | undefined;
  const fencePool = () => {
    if (!sendFencePool) {
      sendFencePool = new pg.Pool({
        ...pool.options,
        password: pool.options.password,
        max: 1,
        idleTimeoutMillis: 1000,
      });
      sendFencePool.on('error', (error) => logFailure('database_idle_error', error));
    }
    return sendFencePool;
  };
  let transport = options.transport;
  let channels = transport.channels.map((channel) => ({
    ...channel,
    allowedSenderIds: [...channel.allowedSenderIds],
  }));
  let configuration: Array<{
    provider: string;
    status: MessagingChannel['status'];
    missing: string[];
    available?: boolean;
    error?: string;
  }> = channels.map((channel) => ({
    provider: channel.id,
    status: channel.status,
    missing: channel.missing,
  }));
  function updateConfiguration() {
    for (const channel of transport.channels)
      if (
        channel.error &&
        channel.error !== channels.find((previous) => previous.id === channel.id)?.error
      )
        logRepeatedFailure(
          'channel_connection_failed',
          `${channel.id}:${channel.error}`,
          new MessagingConnectionError(channel.error),
          { provider: channel.id },
        );
    channels = transport.channels.map((channel) => ({
      ...channel,
      allowedSenderIds: [...channel.allowedSenderIds],
    }));
    configuration = channels.map((channel) => ({
      provider: channel.id,
      status: channel.status,
      missing: channel.missing,
      ...(channel.available === undefined ? {} : { available: channel.available }),
      ...(channel.error ? { error: channel.error } : {}),
    }));
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS channel_inbox (
    source_id text PRIMARY KEY, provider text NOT NULL, account_id text NOT NULL, sender_id text NOT NULL,
    thread_id text NOT NULL, text text NOT NULL, received_at timestamptz NOT NULL,
    turn_id uuid REFERENCES turns(id), state text NOT NULL DEFAULT 'pending', created_at timestamptz NOT NULL DEFAULT now(),
    message_id uuid, owner_id text NOT NULL, channel text
  );
  CREATE TABLE IF NOT EXISTS channel_outbox (
    message_id uuid PRIMARY KEY, source_id text NOT NULL REFERENCES channel_inbox(source_id),
    state text NOT NULL DEFAULT 'pending', provider_message_id text, reason text,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  ALTER TABLE channel_inbox ADD COLUMN IF NOT EXISTS provider_reply_id text;
  ALTER TABLE channel_inbox ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]';
  ALTER TABLE channel_inbox ADD COLUMN IF NOT EXISTS conversation_thread_id uuid;
  ALTER TABLE channel_inbox ADD COLUMN IF NOT EXISTS media_usage_ids text[] NOT NULL DEFAULT '{}';
  ALTER TABLE channel_outbox ADD COLUMN IF NOT EXISTS provider_message_ids text[] NOT NULL DEFAULT '{}';
  ALTER TABLE channel_outbox ADD COLUMN IF NOT EXISTS approval_delivery text
    CHECK (approval_delivery IN ('buttons','written'));
  ALTER TABLE channel_outbox ADD COLUMN IF NOT EXISTS presentation jsonb;
  ALTER TABLE channel_outbox ADD COLUMN IF NOT EXISTS claim_id uuid;
  ALTER TABLE channel_outbox ADD COLUMN IF NOT EXISTS live_status text;
  ALTER TABLE channel_inbox ADD COLUMN IF NOT EXISTS topic_id text;
  ALTER TABLE channel_inbox ADD COLUMN IF NOT EXISTS topics_off boolean;
  ALTER TABLE channel_outbox ADD COLUMN IF NOT EXISTS topic_id text;
  CREATE TABLE IF NOT EXISTS channel_topics (
    owner_id text NOT NULL, provider text NOT NULL, account_id text NOT NULL, sender_id text NOT NULL,
    topic_id text NOT NULL, task_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(owner_id,provider,account_id,sender_id,topic_id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS channel_topics_task ON channel_topics(owner_id,provider,account_id,sender_id,task_id);
  ALTER TABLE channel_topics ADD COLUMN IF NOT EXISTS name text;
  CREATE TABLE IF NOT EXISTS channel_main_topics (
    owner_id text NOT NULL, provider text NOT NULL, account_id text NOT NULL, sender_id text NOT NULL,
    topic_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(owner_id,provider,account_id,sender_id)
  );
  ALTER TABLE channel_main_topics ADD COLUMN IF NOT EXISTS name text;
  CREATE TABLE IF NOT EXISTS channel_bot_topics (
    owner_id text NOT NULL, provider text NOT NULL, account_id text NOT NULL, sender_id text NOT NULL,
    bot_id uuid NOT NULL, topic_id text, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(owner_id,provider,account_id,sender_id,bot_id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS channel_bot_topics_topic ON channel_bot_topics(owner_id,provider,account_id,sender_id,topic_id);
  CREATE INDEX IF NOT EXISTS channel_inbox_pending ON channel_inbox(state,created_at);
  CREATE INDEX IF NOT EXISTS channel_outbox_pending ON channel_outbox(state,created_at);
  CREATE INDEX IF NOT EXISTS channel_outbox_source ON channel_outbox(source_id);
  CREATE INDEX IF NOT EXISTS channel_inbox_turn ON channel_inbox(turn_id);
  CREATE INDEX IF NOT EXISTS channel_inbox_message ON channel_inbox(message_id);
  CREATE INDEX IF NOT EXISTS channel_inbox_channel ON channel_inbox(owner_id,channel,state,received_at DESC);
  CREATE INDEX IF NOT EXISTS channel_outbox_sent_topic ON channel_outbox(topic_id,updated_at DESC) WHERE state='sent';
  CREATE INDEX IF NOT EXISTS channel_inbox_route ON channel_inbox(owner_id,provider,account_id,sender_id,received_at DESC)`);
  await pool.query(
    `UPDATE channel_outbox o SET
       state=CASE WHEN o.state='sending' THEN 'uncertain' ELSE 'pending' END,
       reason=CASE WHEN o.state='sending' THEN 'interrupted_send' ELSE NULL END,
       claim_id=NULL,updated_at=now()
     FROM channel_inbox i WHERE o.source_id=i.source_id AND i.owner_id=$1
       AND o.state IN ('preparing','sending')`,
    [ownerId],
  );
  let closed = false;
  let replacing = false;
  let running: Promise<void> | undefined;
  let drainRequested = false;
  let lastError: string | null = null;
  let receiving = new AbortController();
  const pendingMedia = new Map<string, Promise<void>>();
  const modes = new Map<string, { enabled: boolean; ownerTopics: boolean; at: number }>();
  const createdTopics = new Map<string, string>();
  const topicRetry = new Map<string, number>();
  const goneTopics = new Set<string>();
  const modeRetry = new Map<string, number>();
  const sendRetry = new Map<string, { at: number; tries: number }>();
  async function activeThreadId(client: PoolClient): Promise<string | null> {
    return options.activeThread
      ? (await options.activeThread(client)).id
      : ((
          await client.query('SELECT id FROM threads WHERE owner_id=$1 AND archived_at IS NULL', [
            ownerId,
          ])
        ).rows[0]?.id ?? null);
  }

  async function saveReply(
    client: Pick<PoolClient, 'query'>,
    sourceId: string,
    threadId: string | null,
    reply: {
      text: string;
      attachments?: Artifact[];
      replyToMessageId?: string;
      presentation?: ChannelPresentation;
    },
    botId?: string,
  ) {
    const replyId = randomUUID();
    await client.query(
      "INSERT INTO messages(id,owner_id,role,text,thread_id,attachments,reply_to_message_id,bot_id,created_at) VALUES($1,$2,'assistant',$3,$4,$5,$6,$7,clock_timestamp())",
      [
        replyId,
        ownerId,
        reply.text,
        threadId,
        JSON.stringify(reply.attachments ?? []),
        reply.replyToMessageId ?? null,
        botId ?? null,
      ],
    );
    await client.query(
      'INSERT INTO channel_outbox(message_id,source_id,presentation) VALUES($1,$2,$3)',
      [replyId, sourceId, reply.presentation ? JSON.stringify(reply.presentation) : null],
    );
  }

  async function threadIdNow(client: PoolClient): Promise<string | null> {
    if (options.activeThread) return (await options.activeThread(client)).id;
    const { rows } = await client.query<{ id: string }>(
      'SELECT id FROM threads WHERE owner_id=$1 AND archived_at IS NULL',
      [ownerId],
    );
    return rows[0]?.id ?? null;
  }

  async function replyWithoutTurn(
    client: PoolClient,
    inbox: ChannelIdentity & {
      sourceId: string;
      threadId: string;
      topicId?: string;
      sentAt: Date | string;
      text: string;
    },
    compose: (
      threadId: string | null,
    ) =>
      | Promise<{ text: string; attachments?: Artifact[]; presentation?: ChannelPresentation }>
      | { text: string; attachments?: Artifact[]; presentation?: ChannelPresentation },
  ) {
    if (closed || replacing || !permitted(inbox)) throw new Error('Channel configuration changed.');
    const receipt = await client.query(
      `INSERT INTO channel_inbox(source_id,provider,account_id,sender_id,thread_id,text,received_at,message_id,state,owner_id,channel,topic_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'discarded',$9,$10,$11) ON CONFLICT(source_id) DO NOTHING`,
      [
        inbox.sourceId,
        inbox.provider,
        inbox.account_id,
        inbox.sender_id,
        inbox.threadId,
        inbox.text,
        inbox.sentAt,
        inboundMessageId(ownerId, inbox.sourceId),
        ownerId,
        conversationChannel(inbox),
        inbox.topicId ?? null,
      ],
    );
    if (!receipt.rowCount) return;
    const thread = await activeThreadId(client);
    const reply = await compose(thread);
    const bot = await botInTopic(inbox, inbox.topicId);
    await saveReply(client, inbox.sourceId, thread, reply, bot?.removed ? undefined : bot?.id);
    if (closed || replacing || !permitted(inbox)) throw new Error('Channel configuration changed.');
  }

  async function acceptReaction(input: InboundReaction, channelId: string) {
    const parsed = reactionSchema.safeParse(input);
    if (!parsed.success || parsed.data.channelId !== channelId || !options.reacted) return;
    const { accountId, senderId, messageId, reaction } = parsed.data;
    const identity = { provider: channelId, account_id: accountId, sender_id: senderId };
    if (closed || replacing || !permitted(identity)) return;
    try {
      const target = await pool.query<{ id: string }>(
        `SELECT m.id FROM messages m JOIN threads th ON th.id=m.thread_id
         WHERE m.owner_id=$5 AND th.owner_id=$5 AND th.archived_at IS NULL AND m.role='assistant' AND m.hidden_at IS NULL AND m.id IN (
           SELECT o.message_id FROM channel_outbox o JOIN channel_inbox i ON i.source_id=o.source_id
           WHERE $4=ANY(o.provider_message_ids) AND o.state='sent'
             AND i.provider=$1 AND i.account_id=$2 AND i.sender_id=$3 AND i.owner_id=$5)
         LIMIT 1`,
        [channelId, accountId, senderId, messageId, ownerId],
      );
      if (target.rows[0]) await options.reacted(target.rows[0].id, reaction);
    } catch (cause) {
      logFailure('channel_reaction_failed', cause);
    }
  }

  async function react(messageId: string, reaction: string | null, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const row = (
      await pool.query<ChannelIdentity & { source_id: string; thread_id: string; at: Date }>(
        'SELECT provider,account_id,sender_id,source_id,thread_id,received_at AS at FROM channel_inbox WHERE message_id=$1 AND owner_id=$2',
        [messageId, ownerId],
      )
    ).rows[0];
    if (!row) return 'absent' as const;
    const prefix = `channel:${row.provider}:${row.account_id}:`;
    const replyWindowMs = channels.find((channel) => channel.id === row.provider)?.replyWindowMs;
    if (
      closed ||
      replacing ||
      !transport.react ||
      !permitted(row) ||
      !row.source_id.startsWith(prefix) ||
      (replyWindowMs !== undefined && Date.now() - row.at.getTime() >= replyWindowMs)
    )
      return 'unsupported' as const;
    signal?.throwIfAborted();
    return transport.react({
      channelId: row.provider,
      accountId: row.account_id,
      threadId: row.thread_id,
      messageId: row.source_id.slice(prefix.length),
      reaction,
      signal,
    });
  }

  function permitted(row: ChannelIdentity) {
    updateConfiguration();
    return channels.some(
      (channel) =>
        channel.id === row.provider &&
        channel.status === 'configured' &&
        channel.accountId === row.account_id &&
        channel.allowedSenderIds.includes(row.sender_id),
    );
  }

  function owned(row: ChannelIdentity) {
    updateConfiguration();
    const channel = channels.find((item) => item.id === row.provider);
    if (!channel || channel.status === 'disabled') return false;
    return channel.allowedSenderIds.length && channel.accountId
      ? permitted(row)
      : channel.status === 'setup_required';
  }

  async function recentOwners(client: Pool | PoolClient, handled: boolean) {
    const rows = await client.query<ChannelIdentity & { channel: string; at: Date }>(
      `SELECT provider,account_id,sender_id,channel,max(created_at) AS at FROM channel_inbox
       WHERE owner_id=$1 AND channel IS NOT NULL ${handled ? "AND state<>'pending'" : ''}
       GROUP BY provider,account_id,sender_id,channel ORDER BY max(created_at) DESC LIMIT 20`,
      [ownerId],
    );
    return rows.rows.filter(owned);
  }

  async function status(client: Pool | PoolClient = pool) {
    const recent = await recentOwners(client, false);
    return configuration.map((channel) => ({
      ...channel,
      ownerLinked: Boolean(
        channels.find((item) => item.id === channel.provider)?.allowedSenderIds.length,
      ),
      lastMessageAt:
        recent.find((row) => row.provider === channel.provider)?.at.toISOString() ?? null,
    }));
  }

  async function reachableOwner(client: Pool | PoolClient) {
    const recent = await recentOwners(client, true);
    return recent.find(permitted) ?? recent[0];
  }

  async function ownerChannel(client: Pool | PoolClient = pool, botId?: string) {
    if (!botId) return (await reachableOwner(client))?.channel ?? 'web';
    for (const row of await recentOwners(client, true))
      if (
        permitted(row) &&
        modes.get(`${row.provider}:${row.account_id}`)?.enabled !== false &&
        (
          await client.query(
            `SELECT 1 FROM channel_bot_topics c JOIN bots b ON b.id=c.bot_id AND b.owner_id=c.owner_id AND b.archived_at IS NULL
             WHERE c.owner_id=$1 AND c.provider=$2 AND c.account_id=$3 AND c.sender_id=$4 AND c.bot_id=$5`,
            [ownerId, row.provider, row.account_id, row.sender_id, botId],
          )
        ).rowCount
      )
        return row.channel;
    return 'web';
  }

  function pairedChannels() {
    updateConfiguration();
    return channels.filter(
      (channel) =>
        channel.status !== 'disabled' && channel.accountId && channel.allowedSenderIds.length,
    );
  }

  async function accept(message: InboundMessage, channelId: string) {
    if (!message.attachments?.length) return acceptMessage(message, channelId);
    const source = `${channelId}:${message.accountId}:${message.messageId}`;
    const existing = pendingMedia.get(source);
    if (existing) return existing;
    if (pendingMedia.size >= 4)
      throw Object.assign(new Error('Channel media is busy. Try again.'), { statusCode: 503 });
    const pending = acceptMessage(message, channelId);
    pendingMedia.set(source, pending);
    try {
      await pending;
    } finally {
      if (pendingMedia.get(source) === pending) pendingMedia.delete(source);
    }
  }

  async function nativeReply(
    identity: { provider: string; account_id: string; sender_id: string },
    threadId: string,
    providerId: string,
  ): Promise<string | undefined> {
    return (
      await pool.query(
        `SELECT o.message_id FROM channel_outbox o JOIN channel_inbox i ON i.source_id=o.source_id
         JOIN messages m ON m.id=o.message_id AND m.owner_id=i.owner_id
         WHERE i.owner_id=$1 AND i.provider=$2 AND i.account_id=$3 AND i.sender_id=$4
           AND i.thread_id=$5 AND $6=ANY(o.provider_message_ids) AND o.state='sent' AND m.thread_id IS NOT NULL
         UNION ALL
         SELECT message_id FROM channel_inbox WHERE owner_id=$1 AND provider=$2 AND account_id=$3
           AND sender_id=$4 AND thread_id=$5 AND source_id=$7 AND state='submitted'
         LIMIT 1`,
        [
          ownerId,
          identity.provider,
          identity.account_id,
          identity.sender_id,
          threadId,
          providerId,
          `channel:${identity.provider}:${identity.account_id}:${providerId}`,
        ],
      )
    ).rows[0]?.message_id;
  }

  async function taskInTopic(row: InboxRow) {
    return (
      await pool.query<{ id: string | null; notice: boolean | null }>(
        `WITH topic AS (
           SELECT c.owner_id,c.provider,c.account_id,c.sender_id,c.topic_id,t.id AS task_id,t.message_id AS start_id,th.id AS thread_id
           FROM channel_topics c JOIN tasks t ON t.id=c.task_id AND t.owner_id=c.owner_id AND t.bot_id IS NULL
           JOIN turns u ON u.id=t.turn_id AND u.owner_id=t.owner_id
           JOIN threads th ON th.id=u.thread_id AND th.owner_id=t.owner_id AND th.archived_at IS NULL
           WHERE c.owner_id=$1 AND c.provider=$2 AND c.account_id=$3 AND c.sender_id=$4 AND c.topic_id=$5),
         seen AS (
           SELECT m.id,m.turn_id,m.created_at,o.updated_at,
             (m.thread_id=topic.thread_id AND (w.task_id=topic.task_id OR m.id=topic.start_id)) AS own
           FROM topic JOIN channel_inbox i ON i.owner_id=topic.owner_id AND i.provider=topic.provider
             AND i.account_id=topic.account_id AND i.sender_id=topic.sender_id
           JOIN channel_outbox o ON o.source_id=i.source_id
           JOIN messages m ON m.id=o.message_id AND m.owner_id=i.owner_id
           LEFT JOIN turns w ON w.id=m.turn_id AND w.owner_id=m.owner_id
           WHERE o.state='sent' AND o.topic_id=topic.topic_id AND ${sentBefore('$6', '$7')}
             AND m.role='assistant' AND m.hidden_at IS NULL)
         SELECT COALESCE(
           (SELECT id FROM seen WHERE own ORDER BY updated_at DESC,created_at DESC,id DESC LIMIT 1),
           (SELECT m.id FROM messages m JOIN turns w ON w.id=m.turn_id AND w.owner_id=m.owner_id
            WHERE m.owner_id=topic.owner_id AND m.thread_id=topic.thread_id AND m.role<>'assistant'
              AND m.hidden_at IS NULL AND w.task_id=topic.task_id
            ORDER BY m.created_at DESC,m.id DESC LIMIT 1),
           topic.start_id) AS id,
           (SELECT turn_id IS NULL FROM seen ORDER BY updated_at DESC,created_at DESC,id DESC LIMIT 1) AS notice
         FROM topic`,
        [
          ownerId,
          row.provider,
          row.account_id,
          row.sender_id,
          row.topic_id,
          row.created_at,
          providerNumber(row),
        ],
      )
    ).rows[0];
  }

  async function topicsShown(row: ChannelIdentity) {
    if (row.provider !== 'telegram' || !transport.topics) return false;
    if (modes.get(`${row.provider}:${row.account_id}`)?.enabled !== false) return true;
    return Boolean(
      (
        await pool.query(
          `SELECT 1 FROM (SELECT owner_id,provider,account_id,sender_id FROM channel_topics
             UNION ALL SELECT owner_id,provider,account_id,sender_id FROM channel_main_topics
             UNION ALL SELECT owner_id,provider,account_id,sender_id FROM channel_bot_topics) used
           WHERE owner_id=$1 AND provider=$2 AND account_id=$3 AND sender_id=$4 LIMIT 1`,
          [ownerId, row.provider, row.account_id, row.sender_id],
        )
      ).rowCount,
    );
  }

  async function mainTopic(row: ChannelIdentity) {
    return (
      await pool.query<{ topic_id: string }>(
        'SELECT topic_id FROM channel_main_topics WHERE owner_id=$1 AND provider=$2 AND account_id=$3 AND sender_id=$4',
        [ownerId, row.provider, row.account_id, row.sender_id],
      )
    ).rows[0]?.topic_id;
  }

  async function inMainTopic(row: ChannelIdentity, topicId?: string | null) {
    return Boolean(topicId) && topicId === (await mainTopic(row));
  }

  async function botInTopic(row: ChannelIdentity, topicId?: string | null) {
    if (!topicId) return undefined;
    return (
      await pool.query<{ id: string; removed: boolean }>(
        `SELECT c.bot_id AS id,b.id IS NULL AS removed FROM channel_bot_topics c
         LEFT JOIN bots b ON b.id=c.bot_id AND b.owner_id=c.owner_id AND b.archived_at IS NULL
         WHERE c.owner_id=$1 AND c.provider=$2 AND c.account_id=$3 AND c.sender_id=$4 AND c.topic_id=$5`,
        [ownerId, row.provider, row.account_id, row.sender_id, topicId],
      )
    ).rows[0];
  }

  async function codeChat(
    identity: ChannelIdentity,
    topicId?: string,
  ): Promise<{ sessionId?: string; botId?: string }> {
    const bot = await botInTopic(identity, topicId);
    if (bot) return { botId: bot.id };
    if (!topicId && !(await topicsShown(identity))) return {};
    const task = await pool.query<{ session_id: string }>(
      `SELECT t.session_id FROM channel_topics c JOIN tasks t ON t.id=c.task_id AND t.owner_id=c.owner_id
       JOIN turns u ON u.id=t.turn_id AND u.owner_id=t.owner_id
       JOIN threads th ON th.id=u.thread_id AND th.owner_id=t.owner_id AND th.archived_at IS NULL
       WHERE c.owner_id=$1 AND c.provider=$2 AND c.account_id=$3 AND c.sender_id=$4 AND c.topic_id=$5`,
      [ownerId, identity.provider, identity.account_id, identity.sender_id, topicId ?? null],
    );
    const sessionId =
      task.rows[0]?.session_id ??
      (
        await pool.query<{ id: string }>(
          'SELECT id FROM threads WHERE owner_id=$1 AND archived_at IS NULL',
          [ownerId],
        )
      ).rows[0]?.id;
    return sessionId ? { sessionId } : {};
  }

  function topicsAreOff(row: ChannelIdentity) {
    if (row.provider !== 'telegram' || !transport.topics) return true;
    const mode = modes.get(`${row.provider}:${row.account_id}`);
    return mode ? !mode.enabled : null;
  }

  async function shownHere(row: InboxRow) {
    const off = topicsAreOff(row);
    const anywhere = !row.topic_id && off !== false;
    const shown = (
      await pool.query<{
        id: string;
        turn_id: string | null;
        topic_id: string | null;
        sure: boolean;
      }>(
        `SELECT m.id,m.turn_id,o.topic_id,NOT ${maybeSentBefore('$5', '$6')} AS sure
         FROM channel_outbox o JOIN channel_inbox i ON i.source_id=o.source_id
         JOIN messages m ON m.id=o.message_id AND m.owner_id=i.owner_id
         LEFT JOIN threads th ON th.id=m.thread_id AND th.owner_id=m.owner_id
         WHERE i.owner_id=$1 AND i.provider=$2 AND i.account_id=$3 AND i.sender_id=$4
           AND ((o.state='sent' AND ${sentBefore('$5', '$6')}) OR (${maybeSentBefore('$5', '$6')} AND m.created_at<=$5))
           AND (o.state<>'sent' OR $8 OR o.topic_id IS NOT DISTINCT FROM $7)
           AND m.role='assistant' AND m.hidden_at IS NULL AND (m.thread_id IS NULL OR th.archived_at IS NULL)
         ORDER BY o.updated_at DESC,m.created_at DESC,m.id DESC LIMIT 1`,
        [
          ownerId,
          row.provider,
          row.account_id,
          row.sender_id,
          row.created_at,
          providerNumber(row),
          row.topic_id,
          anywhere,
        ],
      )
    ).rows[0];
    const sure = !shown || (shown.sure && (off !== null || shown.topic_id === row.topic_id));
    return { sure, id: sure && shown?.turn_id ? shown.id : null };
  }

  async function pendingTelegramApproval(database: Pool | PoolClient, messageId: string) {
    const { rows } = await database.query<{
      approval_id: string;
      thread_id: string;
      text: string;
      title: string | null;
      decline: string | null;
    }>(
      `SELECT a.id AS approval_id,m.thread_id,m.text,a.title,a.decline FROM messages m
       JOIN approvals a ON a.confirmation_message_id=m.id AND a.owner_id=m.owner_id
         AND a.thread_id=m.thread_id AND a.turn_id=m.turn_id
       JOIN turns u ON u.id=m.turn_id AND u.owner_id=m.owner_id AND u.thread_id=m.thread_id
       WHERE m.id=$1 AND m.owner_id=$2 AND m.role='assistant' AND m.hidden_at IS NULL
         AND m.attachments='[]'::jsonb AND a.status='pending' AND a.action<>'NOD_vault_allow'
         AND u.status IN ('running','waiting') AND u.handoff_browser_id IS NULL
       LIMIT 1`,
      [messageId, ownerId],
    );
    const approval = rows[0];
    if (approval && channelText(approval.text).text === approval.text.trim()) return approval;
  }

  async function settledTelegramApproval(database: Pool | PoolClient, messageId: string) {
    const row = (
      await database.query<{ status: string; active: boolean }>(
        `SELECT a.status,u.status IN ('running','waiting') AS active FROM approvals a
         JOIN turns u ON u.id=a.turn_id AND u.owner_id=a.owner_id
         WHERE a.confirmation_message_id=$1 AND a.owner_id=$2
         ORDER BY (a.status='pending' AND u.status IN ('running','waiting')) DESC,a.id LIMIT 1`,
        [messageId, ownerId],
      )
    ).rows[0];
    if (!row || (row.status === 'pending' && row.active)) return undefined;
    return row.status === 'pending' || row.status === 'expired'
      ? ('expired' as const)
      : ('answered' as const);
  }

  async function pendingTelegramInteraction(database: Pool | PoolClient, messageId: string) {
    try {
      const { rows } = await database.query<{ id: string; options: Array<{ label: string }> }>(
        `SELECT id,options FROM card_interactions
         WHERE owner_id=$1 AND message_id=$2 AND status='open' AND NOT multiple
         ORDER BY created_at DESC LIMIT 1`,
        [ownerId, messageId],
      );
      const row = rows[0];
      if (!row || !Array.isArray(row.options) || !row.options.length || row.options.length > 6)
        return undefined;
      return row;
    } catch (error) {
      if ((error as { code?: string })?.code === '42P01') return undefined;
      throw error;
    }
  }

  const cardInteractions = createCardInteractions(pool, ownerId);

  async function acceptInteraction(input: InboundInteraction, channelId: string) {
    if (channelId !== 'telegram' || input.channelId !== channelId) return;
    const identity = {
      provider: channelId,
      account_id: input.accountId,
      sender_id: input.senderId,
      thread_id: input.threadId,
    };
    const stop = options.stopSignal?.();
    const signal = stop ? AbortSignal.any([receiving.signal, stop]) : receiving.signal;
    const active = () =>
      !signal.aborted &&
      !options.admission?.paused &&
      !options.admission?.closed &&
      permitted(identity);
    let result: Parameters<InboundInteraction['acknowledge']>[0] = 'unavailable';
    if (active()) {
      result = await transaction<Parameters<InboundInteraction['acknowledge']>[0]>(
        async (client) => {
          const current = await options.activeThread?.(client);
          const row = (
            await client.query<{
              options: Array<{ id: string; label: string }>;
              thread_id: string;
            }>(
              "SELECT options,thread_id FROM card_interactions WHERE id=$1 AND owner_id=$2 AND status='open' FOR UPDATE",
              [input.interactionId, ownerId],
            )
          ).rows[0];
          if (!row || (current && current.id !== row.thread_id) || !active()) return 'unavailable';
          const option = row.options?.[input.optionIndex];
          if (!option) return 'unavailable';
          const outcome = await cardInteractions.selectInteraction(client, input.interactionId, [
            option.id,
          ]);
          if (!outcome.ok) return 'unavailable';
          if (!outcome.alreadySelected) {
            const text = choiceAnswerText(outcome.selected);
            const channel = conversationChannel(identity);
            const sourceId = `interaction:${input.interactionId}:${option.id}`;
            const messageId = randomUUID();
            const turnId = options.acceptInteraction
              ? await options.acceptInteraction(client, {
                  threadId: row.thread_id,
                  sourceId,
                  channel,
                  messageId,
                  replyToMessageId: outcome.interaction.messageId,
                  text,
                  choiceIds: outcome.selected.map((opt) => opt.id),
                  stopSignal: stop,
                })
              : await options.submit(
                  text,
                  sourceId,
                  client,
                  channel,
                  messageId,
                  undefined,
                  outcome.interaction.messageId,
                  undefined,
                  undefined,
                  stop,
                );
            await client.query(
              `INSERT INTO channel_inbox(source_id,provider,account_id,sender_id,thread_id,text,received_at,message_id,state,turn_id,owner_id,channel,conversation_thread_id)
               VALUES($1,$2,$3,$4,$5,$6,now(),$7,'submitted',$8,$9,$10,$11) ON CONFLICT(source_id) DO NOTHING`,
              [
                sourceId,
                channelId,
                input.accountId,
                input.senderId,
                input.threadId,
                text,
                messageId,
                turnId,
                ownerId,
                channel,
                row.thread_id,
              ],
            );
          }
          return 'recorded';
        },
        pool,
        signal,
      ).catch((cause) => {
        logFailure('channel_interaction_failed', cause);
        return 'unavailable' as const;
      });
    }
    await input.acknowledge(result).catch((cause) => {
      logRepeatedFailure('channel_interaction_ack_failed', channelId, cause, {
        provider: channelId,
      });
    });
  }

  async function acceptApproval(input: InboundApproval, channelId: string) {
    if (channelId !== 'telegram' || input.channelId !== channelId) return;
    const identity = {
      provider: channelId,
      account_id: input.accountId,
      sender_id: input.senderId,
      thread_id: input.threadId,
    };
    const stop = options.stopSignal?.();
    const signal = stop ? AbortSignal.any([receiving.signal, stop]) : receiving.signal;
    const messageAccepted = options.messageAccepted?.();
    const active = () =>
      !signal.aborted &&
      !options.admission?.paused &&
      !options.admission?.closed &&
      permitted(identity);
    const record = options.acceptApproval;
    let result: TapResult = 'unavailable';
    if (record && active()) {
      result = await transaction<TapResult>(
        async (client) => {
          const route = [ownerId, input.accountId, input.senderId, input.threadId];
          const { rows } = await client.query<{ message_id: string; state: 'sent' | 'sending' }>(
            `SELECT o.message_id,o.state FROM channel_outbox o JOIN channel_inbox i ON i.source_id=o.source_id
           WHERE i.owner_id=$1 AND i.provider='telegram' AND i.account_id=$2
             AND i.sender_id=$3 AND i.thread_id=$4
             AND ((o.state='sent' AND o.approval_delivery='buttons' AND o.provider_message_ids=ARRAY[$5::text])
               OR (o.state='sending' AND EXISTS (SELECT 1 FROM approvals a
                 WHERE a.confirmation_message_id=o.message_id AND a.owner_id=$1 AND a.status='pending')))
           ORDER BY (o.state='sent') DESC LIMIT 1`,
            [...route, input.messageId],
          );
          const target = rows[0];
          if (!target) return 'unavailable';
          if (target.state === 'sending') return 'retry';
          const current = await options.activeThread?.(client);
          const approval = await pendingTelegramApproval(client, target.message_id);
          if (!approval)
            return (await settledTelegramApproval(client, target.message_id)) ?? 'unavailable';
          if ((current && current.id !== approval.thread_id) || !active()) return 'unavailable';
          const earlier = await client.query(
            `SELECT 1 FROM channel_inbox WHERE owner_id=$1 AND provider='telegram' AND account_id=$2
           AND sender_id=$3 AND thread_id=$4 AND state='pending' LIMIT 1`,
            route,
          );
          if (earlier.rowCount) return 'retry';
          await record(client, {
            threadId: approval.thread_id,
            messageId: target.message_id,
            approvalId: approval.approval_id,
            channel: conversationChannel(identity),
            approved: input.approved,
            label:
              approval.title && approval.decline
                ? input.approved
                  ? approval.title
                  : approval.decline
                : undefined,
            stopSignal: stop,
          });
          return 'recorded';
        },
        pool,
        signal,
      ).catch((cause: unknown) => {
        if (signal.aborted) return 'unavailable' as const;
        if (
          cause &&
          typeof cause === 'object' &&
          'statusCode' in cause &&
          (cause.statusCode === 404 || cause.statusCode === 409)
        )
          return 'unavailable' as const;
        throw cause;
      });
    }
    if (result === 'recorded') {
      try {
        messageAccepted?.(channelId);
      } catch {}
      options.refresh?.();
    }
    await input.acknowledge(result).catch((cause: unknown) => {
      logFailure('channel_approval_acknowledgement_failed', cause);
    });
  }

  async function hiddenReplyTarget(database: Pool | PoolClient, messageId: string) {
    const result = await database.query<{ text: string }>(
      'SELECT text FROM messages WHERE id=$1 AND owner_id=$2 AND hidden_at IS NOT NULL',
      [messageId, ownerId],
    );
    return result.rows[0];
  }

  async function acceptMessage(message: InboundMessage, channelId: string) {
    const receiveSignal = receiving.signal;
    const parsed = messageSchema.safeParse(message);
    const dropped = (reason: string) =>
      logRepeatedFailure('channel_inbound_dropped', `${channelId}:${reason}`, undefined, {
        provider: channelId,
        reason,
      });
    if (!parsed.success || parsed.data.channelId !== channelId) return dropped('invalid_message');
    const { accountId, senderId, messageId, threadId, topicId, sentAt, replyToMessageId } =
      parsed.data;
    let { text } = parsed.data;
    const identity = { provider: channelId, account_id: accountId, sender_id: senderId };
    if (closed || replacing) return;
    if (!permitted(identity)) return dropped('not_linked');
    let media: Awaited<ReturnType<ChannelMedia['prepare']>> | undefined;
    try {
      if (
        parsed.data.quotesUnknownNod &&
        !(
          await pool.query(
            `SELECT 1 FROM channel_outbox o JOIN channel_inbox i ON i.source_id=o.source_id
             WHERE i.owner_id=$1 AND i.provider=$2 AND $3=ANY(o.provider_message_ids) LIMIT 1`,
            [ownerId, channelId, replyToMessageId],
          )
        ).rowCount
      )
        return dropped('other_nod');
      const sourceId = `channel:${channelId}:${accountId}:${messageId}`;
      const recorded = (
        await pool.query('SELECT state FROM channel_inbox WHERE source_id=$1 AND owner_id=$2', [
          sourceId,
          ownerId,
        ])
      ).rows[0];
      const hasMedia = Boolean(parsed.data.attachments?.length);
      const modelMissingAtIntake = hasMedia && options.modelConfigured?.() === false;
      if (recorded && hasMedia) return;
      const mediaThreadId = hasMedia
        ? (await transaction(async (client) => options.activeThread?.(client), pool))?.id
        : undefined;
      async function currentConversation(client: PoolClient) {
        if (!mediaThreadId || (await options.activeThread?.(client))?.id === mediaThreadId)
          return true;
        await client.query(
          `INSERT INTO channel_inbox(source_id,provider,account_id,sender_id,thread_id,text,received_at,state,owner_id,channel,conversation_thread_id)
           VALUES($1,$2,$3,$4,$5,'',$6,'discarded',$7,$8,$9) ON CONFLICT(source_id) DO NOTHING`,
          [
            sourceId,
            channelId,
            accountId,
            senderId,
            threadId,
            sentAt,
            ownerId,
            conversationChannel(identity),
            mediaThreadId,
          ],
        );
        return false;
      }
      if (closed || replacing || receiveSignal.aborted || !permitted(identity)) return;
      const requestModelSetup = async () => {
        await transaction(async (client) => {
          if (!(await currentConversation(client))) return;
          await replyWithoutTurn(
            client,
            { ...identity, sourceId, threadId, topicId, sentAt, text: '' },
            () => ({
              text: `Connect a model service and choose a model in ${appPages['/settings/models']}.`,
            }),
          );
        }, pool);
        options.refresh?.();
      };
      if (
        hasMedia &&
        modelMissingAtIntake &&
        !(
          parsed.data.attachments?.some((file) => file.voice) &&
          (await options.verificationPending?.(conversationChannel(identity)))
        )
      ) {
        await requestModelSetup();
        return;
      }
      if (hasMedia) {
        try {
          if (!options.media) throw new ChannelMediaFailure('unavailable');
          media = await options.media.prepare(
            parsed.data.attachments!,
            AbortSignal.any([receiveSignal, AbortSignal.timeout(120_000)]),
            async () => {
              if (!(await transaction(currentConversation, pool)))
                throw new ChannelMediaFailure('unavailable');
            },
          );
          text = [text, media.text].filter(Boolean).join('\n\n');
          if (text.length > 100_000) throw new ChannelMediaFailure('text_too_long');
        } catch (error) {
          if (closed || replacing || receiveSignal.aborted || !permitted(identity)) return;
          if (error instanceof ChannelMediaFailure && error.cause)
            logFailure('channel_attachment_unavailable', error.cause);
          if (modelMissingAtIntake || options.modelConfigured?.() === false) {
            await requestModelSetup();
            return;
          }
          const caption =
            classifyVerificationReply(parsed.data.text).kind === 'ordinary' &&
            !securityCodeIn(parsed.data.text)
              ? languageText(parsed.data.text)
              : '';
          await transaction(async (client) => {
            if (!(await currentConversation(client))) return;
            return replyWithoutTurn(
              client,
              { ...identity, sourceId, threadId, topicId, sentAt, text: '' },
              () => ({
                text: '',
                presentation: {
                  kind: 'media_failure',
                  ...(caption
                    ? { languageMessage: { at: sentAt.toISOString(), text: caption } }
                    : {}),
                  reason: error instanceof ChannelMediaFailure ? error.reason : 'unavailable',
                  ...(error instanceof ChannelMediaFailure && error.fileLimitMb
                    ? { fileLimitMb: error.fileLimitMb }
                    : {}),
                },
              }),
            );
          }, pool);
          options.refresh?.();
          return;
        }
      }
      const verificationReply =
        classifyVerificationReply(text).kind !== 'ordinary' || Boolean(securityCodeIn(text));
      if (
        recorded &&
        (recorded.state === 'discarded' || !verificationReply || !options.acceptVerification)
      )
        return;
      const acceptedMessageId = inboundMessageId(ownerId, sourceId);
      let verification: Awaited<ReturnType<NonNullable<ChannelOptions['acceptVerification']>>>;
      let ordinaryPersisted = false;
      const persist = async (database: PoolClient, strict = true) => {
        if (closed || replacing || receiveSignal.aborted || !permitted(identity)) {
          if (!strict) return false;
          throw new Error('Channel configuration changed.');
        }
        if (!(await currentConversation(database))) return true;
        let attachments: Artifact[] = [];
        let conversationThreadId: string | undefined;
        if (media && !verification) {
          await database.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [sourceId]);
          if (
            (
              await database.query(
                'SELECT 1 FROM channel_inbox WHERE source_id=$1 AND owner_id=$2',
                [sourceId, ownerId],
              )
            ).rowCount
          )
            return true;
          conversationThreadId = mediaThreadId;
          attachments = await media.save(database, mediaThreadId);
        }
        if (verification?.turnId && media?.usageIds.length)
          await options.attributeMediaUsage?.(database, media.usageIds, verification.turnId);
        await database.query(
          `INSERT INTO channel_inbox(source_id,provider,account_id,sender_id,thread_id,text,received_at,message_id,state,turn_id,owner_id,channel,provider_reply_id,attachments,conversation_thread_id,media_usage_ids,topic_id)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT(source_id) DO NOTHING`,
          [
            sourceId,
            channelId,
            accountId,
            senderId,
            threadId,
            verification ? (verification.messageText ?? '') : text,
            sentAt,
            acceptedMessageId,
            verification ? 'submitted' : 'pending',
            verification?.turnId ?? null,
            ownerId,
            conversationChannel(identity),
            replyToMessageId ?? null,
            JSON.stringify(attachments),
            conversationThreadId ?? null,
            media?.usageIds ?? [],
            topicId ?? null,
          ],
        );
        if (strict && (closed || replacing || receiveSignal.aborted || !permitted(identity)))
          throw new Error('Channel configuration changed.');
        return true;
      };
      const commandReply = options.commandReply;
      const command = replyCommand.exec(text.trim())?.[1]?.toLowerCase();
      if (command && commandReply && !hasMedia) {
        const name = command === 'usage' ? 'usage' : 'memory';
        if (closed || replacing || receiveSignal.aborted || !permitted(identity))
          throw new Error('Channel configuration changed.');
        const existing = await pool.query(
          'SELECT 1 FROM channel_inbox WHERE source_id=$1 AND owner_id=$2',
          [sourceId, ownerId],
        );
        if (!existing.rowCount) {
          const bot = await botInTopic(identity, topicId);
          const compose = await commandReply(name, bot?.removed ? undefined : bot?.id);
          await transaction(
            (client) =>
              replyWithoutTurn(
                client,
                { ...identity, sourceId, threadId, topicId, sentAt, text },
                (thread) => compose(client, thread),
              ),
            pool,
          );
        }
        options.refresh?.();
        void drain();
        return;
      }
      if (verificationReply && options.acceptVerification) {
        try {
          const target = replyToMessageId
            ? await nativeReply(identity, threadId, replyToMessageId)
            : undefined;
          if (replyToMessageId && !target)
            throw Object.assign(new Error('The verification reply is unavailable.'), {
              statusCode: 409,
            });
          const chat = target ? {} : await codeChat(identity, topicId);
          verification = await options.acceptVerification(text, {
            clientMessageId: acceptedMessageId,
            channel: conversationChannel(identity),
            ...(mediaThreadId ? { threadId: mediaThreadId } : {}),
            ...(target ? { replyToMessageId: target } : {}),
            ...chat,
            ...(recorded ? { receiptOnly: true } : {}),
            persistOrdinary: async (client) => {
              if (
                recorded ||
                (hasMedia && (modelMissingAtIntake || options.modelConfigured?.() === false))
              )
                return;
              await persist(client);
              ordinaryPersisted = true;
            },
          });
        } catch (cause) {
          const conflict =
            cause instanceof Error && 'statusCode' in cause && cause.statusCode === 409;
          if (!conflict) throw cause;
          if (recorded) return;
          if (hasMedia && (modelMissingAtIntake || options.modelConfigured?.() === false)) {
            await requestModelSetup();
            return;
          }
          await transaction(async (client) => {
            if (!(await currentConversation(client))) return;
            return replyWithoutTurn(
              client,
              { ...identity, sourceId, threadId, topicId, sentAt, text: '' },
              () => ({ text: '', presentation: { kind: 'verification_refused' } }),
            );
          }, pool);
          return;
        }
      }
      if (recorded) return;
      if (
        !verification &&
        !ordinaryPersisted &&
        hasMedia &&
        (modelMissingAtIntake || options.modelConfigured?.() === false)
      ) {
        await requestModelSetup();
        return;
      }
      if (!ordinaryPersisted) await transaction(persist, pool);
    } catch (cause) {
      logFailure('channel_accept_failed', cause);
      throw Object.assign(new Error('Channel processing is temporarily unavailable. Try again.'), {
        statusCode: 503,
      });
    } finally {
      await media?.dispose().catch((error) => logFailure('channel_media_cleanup_failed', error));
    }
  }

  async function completePairing(request: ChannelPairingRequest) {
    if (closed || !options.pair) return;
    const current = transport;
    try {
      if (!(await options.pair(request, receiving.signal))) return;
    } catch (cause) {
      logFailure('channel_pairing_failed', cause);
      throw Object.assign(new Error('Channel processing is temporarily unavailable. Try again.'), {
        statusCode: 503,
      });
    }
    if (closed || replacing || transport !== current) return;
    transport.link?.(request);
    updateConfiguration();
    await announcePairing(request).catch((cause) =>
      logFailure('channel_pairing_notice_failed', cause),
    );
  }

  async function announcePairing(request: ChannelPairingRequest) {
    const identity = {
      provider: request.channelId,
      account_id: request.accountId,
      sender_id: request.senderId,
    };
    await transaction(
      (client) =>
        replyWithoutTurn(
          client,
          {
            ...identity,
            sourceId: `channel:${request.channelId}:${request.accountId}:${request.messageId}`,
            threadId: request.threadId,
            sentAt: request.sentAt,
            text: '',
          },
          () => ({ text: '', presentation: { kind: 'paired', channel: request.channelId } }),
        ),
      pool,
    );
    void drain();
  }

  async function inboxStep() {
    if (closed || replacing) return false;
    const pending = (
      await pool.query<InboxRow>(
        "SELECT * FROM channel_inbox WHERE state='pending' AND owner_id=$1 ORDER BY created_at LIMIT 1",
        [ownerId],
      )
    ).rows[0];
    if (!pending) return false;
    const stopSignal = options.stopSignal?.();
    const messageAccepted = options.messageAccepted?.();
    const channel = conversationChannel(pending);
    if (closed || replacing) return false;
    const permittedBeforeAnswer = permitted(pending);
    if (pending.provider === 'telegram' && transport.topics) await cachedMode(pending);
    const inMain = await inMainTopic(pending, pending.topic_id);
    const topic = inMain ? null : pending.topic_id;
    const bot = await botInTopic(pending, topic);
    const topicTarget = topic && !bot ? await taskInTopic(pending) : undefined;
    const here = (row: string) => (topicsAreOff(pending) ? 'true' : inNodTopicSql(row));
    const latestOutbox = async (database: Pick<Pool, 'query'>) =>
      (
        await database.query<{ id: string | null; bot: boolean }>(
          `WITH latest AS (
      SELECT o.message_id,o.updated_at FROM channel_outbox o JOIN channel_inbox i ON i.source_id=o.source_id
      WHERE i.owner_id=$1 AND i.channel=$2 AND i.thread_id=$3 AND o.state='sent' AND ${here('o')}
        AND o.updated_at<=(SELECT created_at FROM channel_inbox WHERE source_id=$4 AND owner_id=$1)
      ORDER BY o.updated_at DESC LIMIT 1)
      SELECT CASE WHEN m.hidden_at IS NULL AND ${activeRelaySql}
        AND ${waitingTurnSql('u', 'question')} AND u.handoff_browser_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM channel_inbox i WHERE i.owner_id=$1 AND i.channel=$2 AND i.thread_id=$3 AND i.state='submitted' AND i.created_at>l.updated_at
          AND ${here('i')})
        THEN m.id END AS id,
        m.bot_id IS NOT NULL AS bot
      FROM latest l JOIN messages m ON m.id=l.message_id AND m.owner_id=$1
      LEFT JOIN turns u ON u.id=m.turn_id AND u.owner_id=m.owner_id
      LEFT JOIN tasks t ON t.id=u.task_id AND t.owner_id=u.owner_id`,
          [ownerId, channel, pending.thread_id, pending.source_id],
        )
      ).rows[0];
    const lastShown = pending.provider_reply_id ? undefined : await shownHere(pending);
    const unsure = lastShown?.sure === false;
    const implicit =
      !unsure &&
      !topic &&
      !pending.provider_reply_id &&
      !taskCommand.test(pending.text.trim()) &&
      !/(?:^|\s)@/u.test(pending.text);
    const latest = !topic && !pending.provider_reply_id ? await latestOutbox(pool) : undefined;
    const native = pending.provider_reply_id
      ? await nativeReply(pending, pending.thread_id, pending.provider_reply_id)
      : undefined;
    const replyToMessageId =
      native ?? topicTarget?.id ?? (implicit ? (latest?.id ?? undefined) : undefined);
    const hasReply = Boolean(replyToMessageId || pending.provider_reply_id);
    const hiddenBeforeAnswer = replyToMessageId
      ? await hiddenReplyTarget(pool, replyToMessageId)
      : undefined;
    const retiredBeforeAnswer =
      hiddenBeforeAnswer && replyToMessageId && options.isRetirableScheduleConfirmation
        ? await options.isRetirableScheduleConfirmation(replyToMessageId)
        : false;
    const command =
      !pending.attachments?.length && options.taskCommand
        ? (taskCommand.exec(pending.text.trim())?.[1]?.toLowerCase() as
            'tasks' | 'status' | 'stop' | 'clear' | undefined)
        : undefined;
    const retiredAnswer =
      permittedBeforeAnswer && retiredBeforeAnswer && hiddenBeforeAnswer && !command
        ? ((await options
            .classifyRetiredReply?.(pending.text, hiddenBeforeAnswer.text)
            .catch(() => 'uncertain' as const)) ?? 'uncertain')
        : undefined;
    const shown =
      lastShown && !topicTarget?.id && (topic || inMain || (await topicsShown(pending)))
        ? lastShown.id
        : undefined;
    const answer =
      !permittedBeforeAnswer ||
      hiddenBeforeAnswer ||
      command ||
      bot?.removed ||
      unsure ||
      (shown === null && !replyToMessageId) ||
      (!native && topicTarget?.notice) ||
      pending.attachments?.length ||
      (pending.provider_reply_id && !replyToMessageId) ||
      (!replyToMessageId && latest?.bot)
        ? undefined
        : await options
            .answer?.(pending.text, channel, replyToMessageId, shown ?? undefined, bot?.id)
            .catch(() => undefined);
    let afterCommit: (() => Promise<void>) | undefined;
    const replyTargetChanged = Symbol('reply target changed');
    const submitted = await transaction(async (client) => {
      const result = await client.query<InboxRow>(
        "SELECT * FROM channel_inbox WHERE state='pending' AND source_id=$1 AND owner_id=$2 FOR UPDATE SKIP LOCKED",
        [pending.source_id, ownerId],
      );
      const row = result.rows[0];
      if (!row) return;
      const currentThread = row.conversation_thread_id
        ? await options.activeThread?.(client)
        : undefined;
      if (
        !permitted(row) ||
        (row.conversation_thread_id && currentThread?.id !== row.conversation_thread_id)
      ) {
        await client.query(
          "UPDATE channel_inbox SET state='discarded' WHERE source_id=$1 AND owner_id=$2",
          [row.source_id, ownerId],
        );
        return false;
      }
      const hiddenNow = replyToMessageId
        ? await hiddenReplyTarget(client, replyToMessageId)
        : undefined;
      if (Boolean(hiddenNow) !== Boolean(hiddenBeforeAnswer)) throw replyTargetChanged;
      if (implicit && replyToMessageId && replyToMessageId !== (await latestOutbox(client))?.id)
        throw replyTargetChanged;
      if (!topic && !replyToMessageId && answer && (await latestOutbox(client))?.bot)
        throw replyTargetChanged;
      if (bot?.removed) {
        await saveReply(client, row.source_id, currentThread?.id ?? (await threadIdNow(client)), {
          text: 'You removed this bot, so I did nothing with your message. Write to Nod or to another bot in its own topic.',
        });
        await client.query(
          "UPDATE channel_inbox SET state='submitted',channel=$3 WHERE source_id=$1 AND owner_id=$2",
          [row.source_id, ownerId, channel],
        );
        return true;
      }
      if (hiddenNow && retiredBeforeAnswer && !command && retiredAnswer === 'uncertain') {
        await saveReply(
          client,
          row.source_id,
          currentThread?.id ?? (await threadIdNow(client)),
          {
            text: 'That confirmation has expired. Please send your request again as a new message.',
          },
          bot?.id,
        );
        await client.query(
          "UPDATE channel_inbox SET state='submitted',channel=$3 WHERE source_id=$1 AND owner_id=$2",
          [row.source_id, ownerId, channel],
        );
        return true;
      }
      if (hiddenNow && (!retiredBeforeAnswer || (!command && retiredAnswer !== 'new'))) {
        await client.query(
          "UPDATE channel_inbox SET state='discarded' WHERE source_id=$1 AND owner_id=$2",
          [row.source_id, ownerId],
        );
        return true;
      }
      if (command) {
        if (replyToMessageId) {
          const target = await client.query(
            'SELECT hidden_at FROM messages WHERE id=$1 AND owner_id=$2 FOR SHARE',
            [replyToMessageId, ownerId],
          );
          if (target.rows[0]?.hidden_at && !retiredBeforeAnswer) throw replyTargetChanged;
        }
        const reply =
          command === 'clear' && (bot || topicTarget?.id)
            ? {
                threadId:
                  currentThread?.id ??
                  (options.activeThread
                    ? (await options.activeThread(client)).id
                    : ((
                        await client.query<{ id: string }>(
                          'SELECT id FROM threads WHERE owner_id=$1 AND archived_at IS NULL',
                          [ownerId],
                        )
                      ).rows[0]?.id ?? null)),
                replies: [
                  {
                    text: '/clear works only in your chat with Nod. Send it in the Nod topic or in General.',
                  },
                ],
                afterCommit: undefined,
              }
            : await options.taskCommand!(
                client,
                command,
                retiredBeforeAnswer ? undefined : replyToMessageId,
                retiredBeforeAnswer ? command === 'stop' : hasReply,
                channel,
                bot?.id,
              );
        for (const message of reply.replies)
          await saveReply(client, row.source_id, reply.threadId, message, bot?.id);
        await client.query(
          "UPDATE channel_inbox SET state='submitted',channel=$3 WHERE source_id=$1 AND owner_id=$2",
          [row.source_id, ownerId, channel],
        );
        afterCommit = reply.afterCommit;
        return true;
      }
      const messageId = row.message_id ?? randomUUID();
      let inserted = false;
      const turnId = await options.submit(
        row.text,
        row.source_id,
        client,
        channel,
        messageId,
        retiredBeforeAnswer ? undefined : answer,
        retiredBeforeAnswer ? undefined : replyToMessageId,
        row.attachments ?? [],
        () => {
          inserted = true;
        },
        stopSignal,
        bot?.id,
      );
      await options.attributeMediaUsage?.(client, row.media_usage_ids ?? [], turnId);
      await client.query(
        "UPDATE channel_inbox SET state='submitted',turn_id=$2,message_id=$3,channel=$5,topics_off=$6 WHERE source_id=$1 AND owner_id=$4",
        [row.source_id, turnId, messageId, ownerId, channel, topicsAreOff(row)],
      );
      return { acceptedChannel: inserted ? row.provider : undefined };
    }, pool).catch(async (cause) => {
      if (cause === replyTargetChanged) return true;
      if (cause instanceof Error && 'code' in cause && cause.code === 'chat_mismatch')
        return transaction(async (client) => {
          const { rowCount } = await client.query(
            "UPDATE channel_inbox SET state='submitted',channel=$3 WHERE source_id=$1 AND owner_id=$2 AND state='pending'",
            [pending.source_id, ownerId, channel],
          );
          if (rowCount)
            await saveReply(
              client,
              pending.source_id,
              await threadIdNow(client),
              {
                text: 'You replied to a message from another chat, so I did nothing with your reply. Send it again as a new message, or reply in the chat it belongs to.',
              },
              bot?.id,
            );
          return true;
        }, pool);
      if (
        retiredBeforeAnswer ||
        !replyToMessageId ||
        !(cause instanceof Error) ||
        !('statusCode' in cause) ||
        cause.statusCode !== 404
      )
        throw cause;
      if (!(await hiddenReplyTarget(pool, replyToMessageId))) throw cause;
      return true;
    });
    if (submitted === undefined) return false;
    if (submitted && typeof submitted !== 'boolean' && submitted.acceptedChannel) {
      try {
        messageAccepted?.(submitted.acceptedChannel);
      } catch {}
    }
    await afterCommit?.();
    if (submitted) options.refresh?.();
    return true;
  }

  async function enqueueOutbox() {
    await pool.query(
      `INSERT INTO channel_outbox(message_id,source_id)
      SELECT DISTINCT ON (m.id) m.id,i.source_id FROM messages m
      JOIN turns u ON u.id=m.turn_id AND u.owner_id=m.owner_id
      JOIN tasks t ON t.id=u.task_id AND t.owner_id=u.owner_id
      JOIN messages ack ON ack.id=t.main_message_id AND ack.owner_id=t.owner_id
      JOIN turns origin ON origin.id=ack.turn_id AND origin.owner_id=t.owner_id
      JOIN channel_inbox i ON i.owner_id=t.owner_id AND i.state='submitted' AND (
        (u.channel<>'web' AND i.channel=u.channel AND i.created_at<=m.created_at AND (u.channel_source_id IS NULL OR i.source_id=u.channel_source_id))
        OR (u.channel='web' AND origin.channel<>'web' AND i.channel=origin.channel AND i.created_at<=m.created_at AND (origin.channel_source_id IS NULL OR i.source_id=origin.channel_source_id))
      )
      WHERE m.owner_id=$1 AND m.role='assistant' AND m.hidden_at IS NULL
        AND (m.speaker_bot_id=t.bot_id OR (${activeRelaySql} AND NOT m.quiet AND u.status IN ('waiting','failed')
        AND m.id=(SELECT q.id FROM messages q WHERE q.turn_id=u.id AND q.owner_id=u.owner_id AND q.role='assistant' ORDER BY q.created_at DESC,q.id DESC LIMIT 1)))
        AND NOT EXISTS(SELECT 1 FROM channel_outbox o WHERE o.message_id=m.id)
        ORDER BY m.id,(i.turn_id IS NOT DISTINCT FROM m.turn_id) DESC,i.received_at DESC,i.source_id ON CONFLICT(message_id) DO NOTHING`,
      [ownerId],
    );
    await pool.query(
      `INSERT INTO channel_outbox(message_id,source_id)
      SELECT DISTINCT ON (m.id) m.id,i.source_id FROM messages m
      JOIN turns u ON u.id=m.turn_id AND u.owner_id=m.owner_id
      JOIN channel_inbox i ON i.channel=u.channel AND i.owner_id=m.owner_id AND i.created_at<=m.created_at
        AND (u.channel_source_id IS NULL OR i.source_id=u.channel_source_id)
      WHERE m.role='assistant' AND m.owner_id=$1 AND m.hidden_at IS NULL AND i.state<>'pending' AND u.channel<>'web'
        AND (${fromNod} OR ${forTopic}) AND NOT EXISTS (SELECT 1 FROM channel_outbox q WHERE q.message_id=m.id)
      ORDER BY m.id,(i.turn_id IS NOT DISTINCT FROM m.turn_id) DESC,i.received_at DESC,i.source_id
      ON CONFLICT(message_id) DO NOTHING`,
      [ownerId],
    );
    const approvals = Boolean(
      (await pool.query("SELECT to_regclass('approvals') AS name")).rows[0]?.name,
    );
    await pool.query(
      `INSERT INTO channel_outbox(message_id,source_id)
      SELECT DISTINCT ON (m.id) m.id,i.source_id FROM messages m
      JOIN turns u ON u.id=m.turn_id AND u.owner_id=m.owner_id AND u.channel='web'
      CROSS JOIN LATERAL (SELECT lu.channel FROM messages lm
          JOIN turns lu ON lu.id=lm.turn_id AND lu.owner_id=lm.owner_id
          WHERE lm.owner_id=m.owner_id AND lm.thread_id=m.thread_id AND lm.role='user'
            AND lm.bot_id IS NOT DISTINCT FROM m.bot_id AND lm.created_at<=m.created_at
          ORDER BY lm.created_at DESC,lm.id DESC LIMIT 1) owner
      JOIN channel_inbox i ON i.channel=owner.channel AND i.owner_id=m.owner_id AND i.created_at<=m.created_at
      WHERE m.role='assistant' AND m.owner_id=$1 AND m.hidden_at IS NULL AND i.state='submitted'
        AND owner.channel<>'web' AND (m.bot_id IS NULL OR ${forTopic})
        AND (m.id IN (SELECT q.id FROM turns u CROSS JOIN LATERAL (SELECT q.id FROM messages q
              WHERE q.turn_id=u.id AND q.owner_id=u.owner_id AND q.role='assistant'
              ORDER BY q.created_at DESC,q.id DESC LIMIT 1) q
            WHERE u.owner_id=$1 AND u.thread_id IN (SELECT th.id FROM threads th
                WHERE th.owner_id=$1 AND th.archived_at IS NULL)
              AND u.status='waiting' AND u.waiting_reason='question' AND u.handoff_browser_id IS NULL
              AND u.channel='web' AND NOT ${laterSupersedingTurnSql})${
                approvals
                  ? ` OR m.id IN (SELECT a.confirmation_message_id FROM approvals a
              WHERE a.owner_id=$1 AND a.status='pending')`
                  : ''
              })
        AND NOT EXISTS (SELECT 1 FROM channel_outbox q WHERE q.message_id=m.id)
      ORDER BY m.id,i.received_at DESC,i.source_id
      ON CONFLICT(message_id) DO NOTHING`,
      [ownerId],
    );
    if (!transport.topics) return;
    const mirrored = `FROM messages m JOIN turns u ON u.id=m.turn_id AND u.owner_id=m.owner_id
      WHERE m.owner_id=$1 AND m.created_at>now()-interval '10 minutes' AND m.role='assistant'
        AND m.hidden_at IS NULL AND ${ownChat}
        AND u.channel='web' AND u.session_id::text=to_jsonb(u)->>'task_id'
        AND EXISTS (SELECT 1 FROM (SELECT f.source,f.source_id FROM turns f WHERE f.owner_id=u.owner_id AND f.session_id=u.session_id
          ORDER BY f.created_at,f.id LIMIT 1) f WHERE ${ownerStarted('f')} OR starts_with(f.source_id,'job-apply:'))
        AND NOT EXISTS (SELECT 1 FROM channel_outbox q WHERE q.message_id=m.id)`;
    if (!(await pool.query(`SELECT 1 ${mirrored} LIMIT 1`, [ownerId])).rowCount) return;
    const [route] = await topicRoutes((mode) => mode.enabled);
    if (route)
      await pool.query(
        `INSERT INTO channel_outbox(message_id,source_id) SELECT m.id,$2 ${mirrored}
         ON CONFLICT(message_id) DO NOTHING`,
        [ownerId, route.source_id],
      );
  }

  async function topicMode(row: { provider: string; account_id: string }, signal: AbortSignal) {
    const mode = (await transport.topics?.({
      channelId: row.provider,
      accountId: row.account_id,
      signal,
    })) ?? { enabled: false, ownerTopics: false };
    modes.set(`${row.provider}:${row.account_id}`, { ...mode, at: Date.now() });
    modeRetry.delete(`${row.provider}:${row.account_id}`);
    return mode;
  }

  async function cachedMode(row: { provider: string; account_id: string }) {
    const key = `${row.provider}:${row.account_id}`;
    const known = modes.get(key);
    if (known && Date.now() - known.at < 60_000) return known;
    if ((modeRetry.get(key) ?? 0) > Date.now())
      return known ?? { enabled: false, ownerTopics: false };
    try {
      return await topicMode(row, AbortSignal.any([receiving.signal, AbortSignal.timeout(30_000)]));
    } catch (cause) {
      logRepeatedFailure('channel_topic_failed', row.provider, cause, { provider: row.provider });
      modeRetry.set(key, Date.now() + 60_000);
      return known ?? { enabled: false, ownerTopics: false };
    }
  }

  async function topicRoutes(
    wanted: (mode: { enabled: boolean; ownerTopics: boolean }) => boolean,
  ) {
    updateConfiguration();
    const found: Array<ChannelIdentity & { thread_id: string; source_id: string }> = [];
    if (!transport.topics) return found;
    for (const channel of channels) {
      if (channel.status !== 'configured' || !channel.accountId) continue;
      const identity = { provider: channel.id, account_id: channel.accountId };
      const known = modes.get(`${channel.id}:${channel.accountId}`);
      if (known && Date.now() - known.at < 60_000 && !wanted(known)) continue;
      for (const sender of channel.allowedSenderIds) {
        const route = (
          await pool.query<ChannelIdentity & { thread_id: string; source_id: string }>(
            `SELECT provider,account_id,sender_id,thread_id,source_id FROM channel_inbox
             WHERE owner_id=$1 AND provider=$2 AND account_id=$3 AND sender_id=$4
             ORDER BY received_at DESC LIMIT 1`,
            [ownerId, channel.id, channel.accountId, sender],
          )
        ).rows[0];
        if (!route || !permitted(route)) continue;
        if (!wanted(await cachedMode(identity))) break;
        found.push(route);
      }
    }
    return found;
  }

  async function chatTopicsStep() {
    if (!transport.createTopic) return;
    for (const route of await topicRoutes((mode) => mode.enabled)) {
      const signal = AbortSignal.any([receiving.signal, AbortSignal.timeout(30_000)]);
      const identity = [ownerId, route.provider, route.account_id, route.sender_id];
      const main = (
        await pool.query<{ topic_id: string; name: string | null }>(
          'SELECT topic_id,name FROM channel_main_topics WHERE owner_id=$1 AND provider=$2 AND account_id=$3 AND sender_id=$4',
          identity,
        )
      ).rows[0];
      const bots = (
        await pool.query<{ id: string; name: string; topic_id: string | null; shown: string }>(
          `SELECT b.id,b.name,c.topic_id,c.name AS shown FROM bots b LEFT JOIN channel_bot_topics c ON c.bot_id=b.id
             AND c.owner_id=b.owner_id AND c.provider=$2 AND c.account_id=$3 AND c.sender_id=$4
           WHERE b.owner_id=$1 AND b.archived_at IS NULL AND (c.topic_id IS NULL OR c.name<>b.name)
           ORDER BY b.created_at,b.id`,
          identity,
        )
      ).rows;
      if (main && main.name !== nodTopic) await nameTopic(route, main.topic_id, nodTopic, signal);
      const missing = [
        ...(!main && modes.get(`${route.provider}:${route.account_id}`)?.ownerTopics
          ? [undefined]
          : []),
        ...bots.filter((bot) => !bot.topic_id),
      ];
      for (const bot of missing)
        await openTopic(route, bot, signal).catch((cause: unknown) =>
          logRepeatedFailure('channel_topic_failed', route.provider, cause, {
            provider: route.provider,
          }),
        );
      for (const bot of bots)
        if (bot.topic_id) await nameTopic(route, bot.topic_id, bot.name, signal, bot.id);
    }
  }

  async function openTopic(
    row: ChannelIdentity & { thread_id: string },
    bot: { id: string; name: string } | undefined,
    signal: AbortSignal,
  ) {
    const key = JSON.stringify([row.provider, row.account_id, row.sender_id, bot?.id ?? null]);
    if (!transport.createTopic || (topicRetry.get(key) ?? 0) > Date.now()) return undefined;
    const name = bot?.name ?? nodTopic;
    let topicId = createdTopics.get(key);
    try {
      topicId ??= await transport.createTopic({
        channelId: row.provider,
        accountId: row.account_id,
        threadId: row.thread_id,
        name,
        signal,
      });
    } catch (cause) {
      if (!signal.aborted) topicRetry.set(key, Date.now() + 300_000);
      throw cause;
    }
    createdTopics.set(key, topicId);
    const table = bot ? 'channel_bot_topics' : 'channel_main_topics';
    const own = bot ? ' AND bot_id=$7' : '';
    const saved = await pool.query<{ topic_id: string }>(
      `WITH added AS (INSERT INTO ${table}(owner_id,provider,account_id,sender_id,topic_id,name${bot ? ',bot_id' : ''})
         VALUES($1,$2,$3,$4,$5,$6${bot ? ',$7' : ''}) ON CONFLICT ${
           bot
             ? '(owner_id,provider,account_id,sender_id,bot_id) DO UPDATE SET topic_id=EXCLUDED.topic_id,name=EXCLUDED.name WHERE channel_bot_topics.topic_id IS NULL'
             : 'DO NOTHING'
         } RETURNING topic_id)
       SELECT topic_id FROM added UNION ALL SELECT topic_id FROM ${table}
       WHERE owner_id=$1 AND provider=$2 AND account_id=$3 AND sender_id=$4${own} LIMIT 1`,
      [
        ownerId,
        row.provider,
        row.account_id,
        row.sender_id,
        topicId,
        name,
        ...(bot ? [bot.id] : []),
      ],
    );
    createdTopics.delete(key);
    return saved.rows[0]?.topic_id ?? topicId;
  }

  async function currentMessage(
    row: OutboxRow,
    claimId: string,
    state: 'preparing' | 'sending',
    database: Pool | PoolClient = pool,
  ) {
    const result = await database.query(
      `SELECT 1 FROM messages m JOIN channel_outbox o ON o.message_id=m.id
       WHERE m.id=$1 AND m.owner_id=$2 AND m.hidden_at IS NULL AND o.claim_id=$4 AND o.state=$5
       AND m.thread_id IS NOT DISTINCT FROM $3::uuid
       AND (m.bot_id IS NULL OR ${fromBot} OR EXISTS (
         SELECT 1 FROM turns u JOIN tasks t ON t.id=u.task_id AND t.owner_id=u.owner_id
         WHERE u.id=m.turn_id AND u.owner_id=m.owner_id
           AND u.status IN ('waiting','failed') AND ${activeRelaySql}))
       AND (m.answer_choices IS NULL OR ${pendingAnswerChoicesSql})
       AND (m.thread_id IS NULL OR EXISTS (
         SELECT 1 FROM threads th WHERE th.id=m.thread_id AND th.owner_id=$2 AND th.archived_at IS NULL FOR SHARE))`,
      [row.message_id, ownerId, row.message_thread_id, claimId, state],
    );
    return Boolean(result.rowCount);
  }

  async function outboxStep() {
    if (closed || replacing) return false;
    updateConfiguration();
    const unavailable = channels
      .filter((channel) => channel.available === false)
      .map((channel) => channel.id);
    const claimId = randomUUID();
    const result = await pool.query<OutboxRow>(
      `WITH claimed AS (
      UPDATE channel_outbox SET state='preparing',claim_id=$2,updated_at=now() WHERE message_id=(
        SELECT o.message_id FROM channel_outbox o JOIN channel_inbox i ON i.source_id=o.source_id JOIN messages m ON m.id=o.message_id WHERE o.state='pending' AND i.owner_id=$1 AND m.owner_id=$1 AND NOT(i.provider=ANY($3::text[]))
          AND NOT (o.message_id=ANY($4::uuid[]))
          AND NOT EXISTS (SELECT 1 FROM turns u WHERE ${ownChat} AND u.id=m.turn_id AND u.owner_id=m.owner_id AND u.channel='web'
            AND u.status IN ('queued','running') AND m.created_at>now()-interval '15 seconds' AND NOT ${laterReply})
          ORDER BY m.created_at,m.id FOR UPDATE OF o SKIP LOCKED LIMIT 1
      ) RETURNING message_id,source_id,presentation
    ) SELECT c.message_id,m.owner_id,m.created_at,m.thread_id AS message_thread_id,i.provider,i.account_id,i.sender_id,i.thread_id,i.topic_id AS source_topic_id,m.turn_id,
      CASE WHEN ${fromBot} THEN m.bot_id END AS bot_id,m.text,m.attachments,m.reply_to_message_id,c.presentation,m.presentation AS message_presentation,m.answer_choices,(${pendingAnswerChoicesSql}) AS answer_choices_pending,
      (SELECT b.name FROM bots b WHERE b.id=COALESCE(m.speaker_bot_id,m.bot_id) AND b.owner_id=m.owner_id) AS speaker,
      EXISTS (SELECT 1 FROM turns u WHERE u.id=m.turn_id AND u.owner_id=m.owner_id AND u.handoff_browser_id IS NOT NULL
        AND m.id=(SELECT id FROM messages WHERE turn_id=u.id AND owner_id=u.owner_id AND role='assistant' ORDER BY created_at DESC,id DESC LIMIT 1)) AS browser_handoff,
      EXISTS (SELECT 1 FROM turns u WHERE ${ownChat} AND u.id=m.turn_id AND u.owner_id=m.owner_id AND u.channel='web') AS web,
      EXISTS (SELECT 1 FROM turns u WHERE ${ownChat} AND u.id=m.turn_id AND u.owner_id=m.owner_id AND u.channel='web'
        AND (u.status IN ('queued','running') OR ${laterReply} OR (m.text='' AND m.presentation IS NULL
          AND EXISTS (SELECT 1 FROM messages n WHERE n.turn_id=u.id AND n.owner_id=u.owner_id AND n.role='assistant'
            AND n.hidden_at IS NULL AND (n.text<>'' OR n.presentation IS NOT NULL))))) AS quiet
      FROM claimed c JOIN channel_inbox i ON i.source_id=c.source_id JOIN messages m ON m.id=c.message_id`,
      [
        ownerId,
        claimId,
        unavailable,
        [...sendRetry].filter(([, retry]) => retry.at > Date.now()).map(([id]) => id),
      ],
    );
    const row = result.rows[0];
    if (!row) return false;
    const block = (
      reason: ChannelBlockReason,
      state: 'preparing' | 'sending' = 'preparing',
      database: Pool | PoolClient = pool,
    ) => {
      sendRetry.delete(row.message_id);
      return database.query(
        `UPDATE channel_outbox SET state='blocked',reason=$2,claim_id=NULL,updated_at=now()
         WHERE message_id=$1 AND claim_id=$3 AND state=$4`,
        [row.message_id, reason, claimId, state],
      );
    };
    let reason: ChannelBlockReason | null =
      row.owner_id !== ownerId
        ? 'message_owner_changed'
        : row.answer_choices && !row.answer_choices_pending
          ? 'question_closed'
          : !permitted(row)
            ? 'channel_access_changed'
            : Date.now() - row.created_at.getTime() > longestWaitMs
              ? 'copy_expired'
              : null;
    const replyWindowMs = channels.find((channel) => channel.id === row.provider)?.replyWindowMs;
    if (!reason && replyWindowMs !== undefined) {
      const latest = await pool.query(
        `SELECT max(received_at) AS at FROM channel_inbox
        WHERE provider=$1 AND account_id=$2 AND sender_id=$3 AND owner_id=$4`,
        [row.provider, row.account_id, row.sender_id, ownerId],
      );
      if (
        !latest.rows[0]?.at ||
        Date.now() - new Date(latest.rows[0].at).getTime() >= replyWindowMs
      )
        reason = 'reply_window_closed';
    }
    if (reason) {
      await block(reason);
      return true;
    }
    if (!(await currentMessage(row, claimId, 'preparing'))) {
      await block('message_changed');
      return true;
    }
    let attachments: MessagingAttachment[] | undefined;
    const canDeliverAttachments = channels.find(
      (channel) => channel.id === row.provider,
    )?.supportsAttachments;
    if (row.attachments?.length) {
      try {
        const requested = z
          .array(z.object({ id: z.uuid() }))
          .min(1)
          .parse(row.attachments);
        const unique = [...new Map(requested.map((item) => [item.id, item])).values()];
        if (!options.resolveAttachments || !row.message_thread_id)
          throw new Error('Attachment delivery is unavailable.');
        const resolved = await options.resolveAttachments(
          row.message_thread_id,
          unique.map(({ id }) => id),
        );
        if (resolved.length !== unique.length)
          throw new Error('Attachment delivery is unavailable.');
        if (canDeliverAttachments) attachments = resolved;
      } catch (cause) {
        logFailure('channel_attachment_unavailable', cause);
        attachments = undefined;
      }
    }
    let text: string;
    let generated: string | undefined;
    try {
      if (row.presentation && !row.text.trim()) {
        const input =
          row.presentation.kind === 'command'
            ? {
                ...row.presentation,
                attachments: attachments
                  ? ('pending' as const)
                  : row.attachments?.length
                    ? ('in_nod' as const)
                    : ('none' as const),
              }
            : row.presentation;
        generated = await presentChannelText(row.message_thread_id, input, options.present);
      }
      const visual = presentationSchema.safeParse(row.message_presentation);
      const fallback = visual.success ? channelText(presentationText(visual.data)).text : '';
      const choices = answerChoicesSchema.safeParse(row.answer_choices);
      const question = generated ?? row.text;
      text = await channelReply(
        choices.success ? questionWithChoices(question, choices.data) : question,
        {
          threadId: row.message_thread_id,
          hasAttachments: !row.presentation && Boolean(row.attachments?.length),
          deliversAttachments: !row.presentation && Boolean(attachments),
          browserHandoff: row.browser_handoff,
          present: options.present,
          fallbackText: fallback,
        },
      );
      if (fallback && text !== fallback) text = [text, fallback].filter(Boolean).join('\n\n');
    } catch (cause) {
      logFailure('channel_presentation_failed', cause);
      await block('presentation_unavailable');
      return true;
    }
    if (generated && !closed && !replacing && permitted(row)) {
      const saved = await transaction(async (client) => {
        const current = await client.query(
          `SELECT 1 FROM channel_outbox WHERE message_id=$1 AND claim_id=$2
           AND state='preparing' FOR UPDATE`,
          [row.message_id, claimId],
        );
        if (!current.rowCount) return false;
        const result = await client.query(
          `UPDATE messages m SET text=$2 WHERE m.id=$1 AND m.owner_id=$3 AND m.hidden_at IS NULL
           AND (m.thread_id IS NULL OR EXISTS (
             SELECT 1 FROM threads th WHERE th.id=m.thread_id AND th.owner_id=$3 AND th.archived_at IS NULL))`,
          [row.message_id, generated, ownerId],
        );
        return Boolean(result.rowCount);
      }, pool);
      if (!saved) {
        await block('thread_changed');
        return true;
      }
      options.refresh?.();
    }
    if (closed || replacing || !permitted(row)) {
      await block('channel_access_changed');
      return true;
    }
    const sending = await transaction(async (client) => {
      const result = await client.query(
        `UPDATE channel_outbox o SET state='sending',updated_at=now() FROM messages m
         WHERE o.message_id=$1 AND o.claim_id=$2 AND o.state='preparing'
           AND m.id=o.message_id AND m.owner_id=$3 AND m.hidden_at IS NULL
           AND m.thread_id IS NOT DISTINCT FROM $4::uuid
           AND (m.thread_id IS NULL OR EXISTS (
             SELECT 1 FROM threads th WHERE th.id=m.thread_id AND th.owner_id=$3 AND th.archived_at IS NULL))
         RETURNING o.message_id`,
        [row.message_id, claimId, ownerId, row.message_thread_id],
      );
      if (!result.rowCount) {
        await block('thread_changed', 'preparing', client);
        return false;
      }
      if (!(await currentMessage(row, claimId, 'sending', client))) {
        await block('thread_changed', 'sending', client);
        return false;
      }
      if (closed || replacing || !permitted(row)) {
        await block('channel_access_changed', 'sending', client);
        return false;
      }
      return true;
    }, pool);
    if (!sending) return true;
    if (closed || replacing || !permitted(row)) {
      await block('channel_access_changed', 'sending');
      return true;
    }
    let postStarted = false;
    let topicId: string | undefined;
    try {
      let topicFailure: unknown;
      const placed = await topicFor(row).catch((cause) => {
        logFailure('channel_topic_failed', cause);
        topicFailure = cause;
        return undefined;
      });
      topicId = typeof placed === 'string' ? placed : undefined;
      const silent =
        row.quiet &&
        !(
          await pool.query(
            "SELECT 1 FROM approvals WHERE confirmation_message_id=$1 AND owner_id=$2 AND status='pending'",
            [row.message_id, ownerId],
          )
        ).rowCount;
      const retryable =
        topicFailure !== undefined && !(topicFailure instanceof MessagingRefusedError);
      if (
        !topicId &&
        retryable &&
        Date.now() - new Date(row.created_at).getTime() < 1_800_000 &&
        (row.web || row.bot_id || modes.get(`${row.provider}:${row.account_id}`)?.ownerTopics)
      ) {
        const tries = (sendRetry.get(row.message_id)?.tries ?? 0) + 1;
        sendRetry.set(row.message_id, {
          at: Date.now() + Math.min(300_000, 15_000 * 2 ** (tries - 1)),
          tries,
        });
        await pool.query(
          `UPDATE channel_outbox SET state='pending',claim_id=NULL,updated_at=now()
           WHERE message_id=$1 AND claim_id=$2 AND state='sending'`,
          [row.message_id, claimId],
        );
        return true;
      }
      sendRetry.delete(row.message_id);
      if ((row.web || row.bot_id) && (typeof placed === 'object' || topicFailure !== undefined)) {
        await block(
          typeof placed === 'object'
            ? placed.held
            : !retryable
              ? 'topic_unavailable'
              : silent
                ? 'copy_expired'
                : 'topic_unreachable',
          'sending',
        );
        return true;
      }
      const target = row.reply_to_message_id
        ? ((
            await pool.query(
              `SELECT o.provider_message_id,m.text FROM channel_outbox o JOIN channel_inbox i ON i.source_id=o.source_id JOIN messages m ON m.id=o.message_id AND m.owner_id=i.owner_id AND m.hidden_at IS NULL
         WHERE o.message_id=$1 AND o.state='sent' AND i.owner_id=$2 AND i.provider=$3 AND i.account_id=$4 AND i.sender_id=$5 AND i.thread_id=$6
           AND o.topic_id IS NOT DISTINCT FROM $7`,
              [
                row.reply_to_message_id,
                ownerId,
                row.provider,
                row.account_id,
                row.sender_id,
                row.thread_id,
                topicId ?? null,
              ],
            )
          ).rows[0] as { provider_message_id: string; text: string } | undefined)
        : undefined;
      const approval =
        row.provider === 'telegram' &&
        options.acceptApproval &&
        text === row.text.trim() &&
        (await pendingTelegramApproval(pool, row.message_id));
      const interaction =
        row.provider === 'telegram' && !approval
          ? await pendingTelegramInteraction(pool, row.message_id)
          : undefined;
      const post = (database: Pool | PoolClient) => {
        if (channels.find((channel) => channel.id === row.provider)?.available === false)
          return null;
        const input = {
          ...(target
            ? {
                replyToMessageId: target.provider_message_id,
                ...(row.provider === 'whatsapp'
                  ? { replyToText: channelText(target.text).text }
                  : {}),
              }
            : {}),
          channelId: row.provider,
          accountId: row.account_id,
          threadId: row.thread_id,
          ...(topicId ? { topicId } : {}),
          ...(silent ? { silent } : {}),
          text: row.speaker && !row.bot_id ? `${row.speaker}: ${text}` : text,
          ...(approval
            ? {
                approval:
                  approval.title && approval.decline
                    ? { approve: approval.title, decline: approval.decline }
                    : { approve: 'Approve', decline: 'Cancel' },
              }
            : {}),
          ...(interaction ? { interaction } : {}),
          ...(attachments
            ? {
                attachments,
                attachmentFailure: async (files: { name: string; reason?: string }[]) => {
                  const notice = await presentChannelText(
                    row.message_thread_id,
                    {
                      kind: 'delivery',
                      text: '',
                      attachments: 'in_nod',
                      secureAction: false,
                      files: files.map(({ name }) => channelText(name).text),
                    },
                    options.present,
                  );
                  if (
                    !(await currentMessage(row, claimId, 'sending', database)) ||
                    closed ||
                    replacing ||
                    !permitted(row)
                  )
                    return undefined;
                  return [
                    notice,
                    ...files.flatMap(({ name, reason }) =>
                      reason ? [channelText(`${name}: ${reason}`).text] : [],
                    ),
                  ].join('\n\n');
                },
              }
            : {}),
        };
        postStarted = true;
        return transport.post(input);
      };
      const sent = (await options.isRetirableScheduleConfirmation?.(row.message_id))
        ? await transaction(async (client) => {
            const visible = await client.query(
              'SELECT 1 FROM messages WHERE id=$1 AND owner_id=$2 AND hidden_at IS NULL FOR SHARE',
              [row.message_id, ownerId],
            );
            if (
              !visible.rowCount ||
              !(await currentMessage(row, claimId, 'sending', client)) ||
              closed ||
              replacing ||
              !permitted(row)
            )
              return undefined;
            return post(client);
          }, fencePool())
        : (await currentMessage(row, claimId, 'sending')) && !closed && !replacing && permitted(row)
          ? await post(pool)
          : undefined;
      if (sent === null && !postStarted) {
        await pool.query(
          `UPDATE channel_outbox SET state='pending',claim_id=NULL,updated_at=now()
           WHERE message_id=$1 AND claim_id=$2 AND state='sending'`,
          [row.message_id, claimId],
        );
        return true;
      }
      if (!sent) {
        await block('message_changed', 'sending');
        return true;
      }
      await pool.query(
        `WITH sent AS (UPDATE channel_outbox SET state='sent',provider_message_id=$2,provider_message_ids=$3,approval_delivery=$5,topic_id=$8,claim_id=NULL,updated_at=now()
           WHERE message_id=$1 AND claim_id=$4 AND state='sending' RETURNING message_id)
         UPDATE messages m SET delivered_channel=$6 FROM sent WHERE m.id=sent.message_id AND m.owner_id=$7 AND m.turn_id IS NULL`,
        [
          row.message_id,
          sent.id,
          sent.ids ?? [sent.id],
          claimId,
          approval ? (sent.approvalButtons ? 'buttons' : 'written') : null,
          conversationChannel(row),
          ownerId,
          topicId ?? null,
        ],
      );
    } catch (cause) {
      logFailure('channel_send_failed', cause);
      const gone = cause instanceof MessagingTopicError && Boolean(topicId);
      if (gone) {
        for (const [key, value] of createdTopics) if (value === topicId) createdTopics.delete(key);
        goneTopics.add(topicKey(row, topicId!));
        await pool.query(
          `WITH gone AS (DELETE FROM channel_topics WHERE owner_id=$1 AND provider=$2 AND account_id=$3 AND sender_id=$4 AND topic_id=$5),
           main AS (DELETE FROM channel_main_topics WHERE owner_id=$1 AND provider=$2 AND account_id=$3 AND sender_id=$4 AND topic_id=$5),
           bot AS (UPDATE channel_bot_topics SET topic_id=NULL WHERE owner_id=$1 AND provider=$2 AND account_id=$3 AND sender_id=$4 AND topic_id=$5
             AND NOT EXISTS (SELECT 1 FROM channel_inbox p WHERE p.owner_id=$1 AND p.provider=$2 AND p.account_id=$3 AND p.sender_id=$4 AND p.topic_id=$5 AND p.state='pending'))
           UPDATE channel_inbox SET topic_id=NULL WHERE owner_id=$1 AND provider=$2 AND account_id=$3 AND sender_id=$4 AND topic_id=$5 AND state<>'pending'`,
          [ownerId, row.provider, row.account_id, row.sender_id, topicId],
        );
      }
      const uncertain = postStarted && !gone;
      await pool.query(
        `UPDATE channel_outbox SET state=$3,reason=$4,claim_id=NULL,updated_at=now()
         WHERE message_id=$1 AND claim_id=$2 AND state='sending'`,
        [
          row.message_id,
          claimId,
          uncertain ? 'uncertain' : 'pending',
          uncertain ? 'send_not_confirmed' : null,
        ],
      );
      if (!uncertain) return false;
    }
    return true;
  }

  async function topicFor(row: OutboxRow) {
    if (!transport.topics) return row.bot_id ? { held: 'topics_off' as const } : undefined;
    if (!row.turn_id && !row.bot_id && !row.source_topic_id) return undefined;
    const signal = AbortSignal.any([receiving.signal, AbortSignal.timeout(30_000)]);
    const mode = await topicMode(row, signal);
    if (!mode.enabled) {
      if (row.bot_id) return { held: 'topics_off' as const };
      const held = row.web ? await heldCopy(row.message_id) : undefined;
      return held ? { held } : undefined;
    }
    if (row.bot_id) {
      const bot = (
        await pool.query<{ id: string; name: string; topic_id: string | null }>(
          `SELECT b.id,b.name,c.topic_id FROM bots b LEFT JOIN channel_bot_topics c ON c.bot_id=b.id
             AND c.owner_id=b.owner_id AND c.provider=$3 AND c.account_id=$4 AND c.sender_id=$5
           WHERE b.id=$1 AND b.owner_id=$2`,
          [row.bot_id, ownerId, row.provider, row.account_id, row.sender_id],
        )
      ).rows[0]!;
      const topicId = bot.topic_id ?? (await openTopic(row, bot, signal));
      if (!topicId) throw new Error("The bot's topic is unavailable.");
      return topicId;
    }
    const written = await writtenIn(row);
    if (written && !goneTopics.has(topicKey(row, written)) && !(await botInTopic(row, written)))
      return written;
    if (!mode.ownerTopics) return undefined;
    const main = (await mainTopic(row)) ?? (await openTopic(row, undefined, signal));
    if (!main) throw new Error('The Nod topic is unavailable.');
    return main;
  }

  const topicKey = (row: ChannelIdentity, topicId: string) =>
    JSON.stringify([row.provider, row.account_id, row.sender_id, topicId]);

  async function writtenIn(row: OutboxRow) {
    if (!row.message_thread_id || row.web) return null;
    if (!row.turn_id) return row.source_topic_id;
    const identity = [ownerId, row.provider, row.account_id, row.sender_id, row.turn_id];
    const sent = (
      await pool.query<{ topic_id: string | null }>(
        `SELECT i.topic_id FROM channel_inbox i JOIN turns w ON w.id=i.turn_id AND w.owner_id=i.owner_id
         WHERE i.owner_id=$1 AND i.provider=$2 AND i.account_id=$3 AND i.sender_id=$4 AND i.created_at<=$6
           AND NOT starts_with(i.source_id,'interaction:')
           AND (w.id=$5 OR (w.parent_turn_id=$5 AND w.status='succeeded' AND w.started_at IS NULL))
         ORDER BY i.created_at DESC LIMIT 1`,
        [...identity, row.created_at],
      )
    ).rows[0];
    if (sent) return sent.topic_id;
    return (
      (
        await pool.query<{ topic_id: string | null }>(
          `SELECT o.topic_id FROM messages said JOIN channel_outbox o ON o.message_id=said.reply_to_message_id AND o.state='sent'
           JOIN channel_inbox i ON i.source_id=o.source_id
           WHERE said.turn_id=$5 AND said.owner_id=$1 AND said.role='user' AND i.owner_id=$1
             AND i.provider=$2 AND i.account_id=$3 AND i.sender_id=$4
           ORDER BY said.created_at DESC LIMIT 1`,
          identity,
        )
      ).rows[0]?.topic_id ?? null
    );
  }

  async function heldCopy(messageId: string): Promise<ChannelBlockReason | undefined> {
    const approvals = Boolean(
      (await pool.query("SELECT to_regclass('approvals') AS name")).rows[0]?.name,
    );
    const state = (
      await pool.query<{ waiting: boolean; asked: boolean }>(
        `SELECT (u.status='waiting' AND u.waiting_reason='question' AND m.id=q.id) OR p.pending AS waiting,
           m.answer_choices IS NOT NULL OR (u.waiting_reason IS NOT NULL AND m.id=q.id) OR p.asked AS asked
         FROM messages m JOIN turns u ON u.id=m.turn_id AND u.owner_id=m.owner_id
         CROSS JOIN LATERAL (SELECT q.id FROM messages q WHERE q.turn_id=u.id AND q.owner_id=u.owner_id
           AND q.role='assistant' ORDER BY q.created_at DESC,q.id DESC LIMIT 1) q
         CROSS JOIN LATERAL (SELECT ${
           approvals
             ? `COALESCE(bool_or(a.status='pending'),false) AS pending,count(*)>0 AS asked FROM approvals a
           WHERE a.confirmation_message_id=m.id AND a.owner_id=m.owner_id`
             : 'false AS pending,false AS asked'
         }) p
         WHERE m.id=$1 AND m.owner_id=$2`,
        [messageId, ownerId],
      )
    ).rows[0];
    if (state?.waiting) return undefined;
    return state?.asked ? 'question_closed' : 'topics_off';
  }

  async function nameTopic(
    row: ChannelIdentity & { thread_id: string },
    topicId: string,
    name: string,
    signal: AbortSignal,
    botId?: string,
  ) {
    const key = JSON.stringify([row.provider, row.account_id, row.sender_id, topicId, name]);
    if (!transport.renameTopic || (topicRetry.get(key) ?? 0) > Date.now()) return;
    try {
      await transport.renameTopic({
        channelId: row.provider,
        accountId: row.account_id,
        threadId: row.thread_id,
        topicId,
        name,
        signal,
      });
    } catch (cause) {
      topicRetry.set(key, Date.now() + 300_000);
      logFailure('channel_topic_rename_failed', cause);
      return;
    }
    await pool.query(
      `UPDATE ${botId ? 'channel_bot_topics' : 'channel_main_topics'} SET name=$6
       WHERE owner_id=$1 AND provider=$2 AND account_id=$3 AND sender_id=$4 AND topic_id=$5`,
      [ownerId, row.provider, row.account_id, row.sender_id, topicId, name],
    );
  }

  let scheduleRunsReady = false;
  async function deliveryNotices() {
    scheduleRunsReady ||= Boolean(
      (
        await pool.query(
          "SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('schedule_runs') AND attname='delivery_noticed'",
        )
      ).rowCount,
    );
    if (!scheduleRunsReady) return false;
    const { rows } = await pool.query<{
      id: string;
      title: string;
      thread_id: string;
      bot_id: string | null;
      blocked: boolean;
      provider: string | null;
      reason: string | null;
    }>(
      `SELECT r.id,r.title,last_msg.thread_id,root.bot_id,
         COALESCE(o.state='blocked',false) AS blocked,
         CASE WHEN o.state='blocked' THEN i.provider ELSE NULL END AS provider,
         CASE WHEN o.state='blocked' THEN o.reason ELSE NULL END AS reason
       FROM schedule_runs r
       JOIN turns root ON root.id=r.turn_id AND root.owner_id=r.owner_id
       JOIN LATERAL (
         SELECT m.id,m.thread_id
         FROM turns st
         JOIN messages m ON m.turn_id=st.id AND m.owner_id=st.owner_id AND m.role='assistant' AND m.hidden_at IS NULL
         WHERE st.owner_id=r.owner_id AND (st.id=r.turn_id OR st.session_id=r.turn_id)
         ORDER BY m.created_at DESC,m.id DESC
         LIMIT 1
       ) last_msg ON true
       LEFT JOIN channel_outbox o ON o.message_id=last_msg.id
       LEFT JOIN channel_inbox i ON i.source_id=o.source_id
       WHERE r.owner_id=$1 AND NOT r.delivery_noticed AND r.created_at>now()-interval '1 day'
         AND NOT EXISTS (
           SELECT 1 FROM turns w
           WHERE w.owner_id=r.owner_id AND (w.id=r.turn_id OR w.session_id=r.turn_id)
             AND w.status IN ('queued','running','waiting')
         )
         AND (o.state='blocked' OR (root.channel='web' AND o.message_id IS NULL))
       ORDER BY r.created_at LIMIT 10`,
      [ownerId],
    );
    if (!rows.length) return false;
    const recent = (await reachableOwner(pool))?.provider;
    for (const row of rows) {
      const provider = row.provider ?? recent ?? pairedChannels()[0]?.id ?? '';
      const posted = await transaction(async (client) => {
        const thread = await activeThreadId(client);
        const marked = await client.query(
          'UPDATE schedule_runs SET delivery_noticed=true WHERE id=$1 AND owner_id=$2 AND NOT delivery_noticed',
          [row.id, ownerId],
        );
        if (!thread || thread !== row.thread_id || !marked.rowCount) return false;
        await client.query(
          "INSERT INTO messages(id,owner_id,role,text,thread_id,bot_id,created_at) VALUES($1,$2,'assistant',$3,$4,$5,clock_timestamp())",
          [
            randomUUID(),
            ownerId,
            `“${row.title.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '')}” ran, but its result didn’t reach ${channelNames[provider] ?? 'your chat app'}. It’s here in Nod.`,
            thread,
            row.bot_id,
          ],
        );
        return true;
      }, pool);
      if (!posted) continue;
      options.refresh?.();
      logFailure(
        'schedule_result_not_delivered',
        {
          code: row.blocked
            ? (channelBlockReasons.find((reason) => reason === row.reason) ?? 'blocked')
            : 'not_routed',
        },
        {
          provider: channelNames[provider] ? provider : 'other',
          result: row.blocked ? 'blocked' : 'not_routed',
        },
      );
    }
    return false;
  }

  const presence = new Map<string, { at: number; status: string }>();
  const confirmedProgress = new Map<string, string>();
  const acknowledged = new Set<string>();
  let presenceRunning: Promise<void> | undefined;
  let nextPresence: LiveWork[] | undefined;
  let progressCall: { turnId: string; controller: AbortController } | undefined;
  let presenceCall: { turnIds: string[]; controller: AbortController } | undefined;
  const presenceUnavailable = () =>
    closed || replacing || options.admission?.paused || options.admission?.closed;
  const activityStatus = (item?: LiveWork) => {
    const site = item?.doing === 'tool' ? item.site : null;
    const tool = item?.doing === 'tool' ? item.tool : null;
    return [item?.title, item?.step?.trim() || (site && `Using ${site}`) || tool]
      .filter(Boolean)
      .join(': ');
  };

  async function progressStep(work: LiveWork[]) {
    if (!transport.progress || presenceUnavailable()) return;
    const targets = new Map(
      work
        .filter((item) => item.messageId && item.channel.startsWith('telegram:'))
        .map((item) => [item.messageId!, item]),
    );
    for (const id of confirmedProgress.keys()) if (!targets.has(id)) confirmedProgress.delete(id);
    const { rows } = await pool.query<
      ChannelIdentity & {
        message_id: string;
        provider_message_id: string;
        thread_id: string;
        text: string;
        live_status: string | null;
      }
    >(
      `SELECT o.message_id,o.provider_message_id,o.live_status,i.provider,i.account_id,i.sender_id,i.thread_id,m.text
       FROM channel_outbox o JOIN channel_inbox i ON i.source_id=o.source_id
       JOIN messages m ON m.id=o.message_id AND m.owner_id=i.owner_id
       JOIN threads th ON th.id=m.thread_id AND th.owner_id=m.owner_id
       WHERE m.owner_id=$1 AND i.provider='telegram' AND o.state='sent'
         AND (th.archived_at IS NULL OR o.live_status IS NOT NULL)
         AND cardinality(o.provider_message_ids)=1 AND m.attachments='[]'::jsonb
         AND m.presentation IS NULL AND o.presentation IS NULL AND o.approval_delivery IS NULL
         AND (o.live_status IS NOT NULL OR o.message_id=ANY($2::uuid[]))
       ORDER BY m.created_at,m.id`,
      [ownerId, [...targets.keys()]],
    );
    for (const row of rows) {
      if (presenceUnavailable()) return;
      if (!permitted(row)) continue;
      const item = targets.get(row.message_id);
      if (item && item.channel !== conversationChannel(row)) continue;
      const original = channelText(row.text);
      const current = channelText(activityStatus(item));
      const status =
        item &&
        !original.secureAction &&
        !original.artifact &&
        original.text.length <= 2500 &&
        !current.secureAction &&
        !current.artifact
          ? Array.from(
              new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(current.text),
              ({ segment }) => segment,
            )
              .slice(0, 1000)
              .join('') || null
          : null;
      if (
        status === row.live_status &&
        (status === null || confirmedProgress.get(row.message_id) === status)
      )
        continue;
      const claimed = await pool.query(
        `UPDATE channel_outbox o SET live_status=COALESCE($3,o.live_status) FROM messages m,channel_inbox i,threads th
         WHERE o.message_id=$1 AND m.id=o.message_id AND m.owner_id=$2 AND i.source_id=o.source_id AND i.owner_id=$2
           AND th.id=m.thread_id AND th.owner_id=$2 AND o.state='sent'
           AND o.live_status IS NOT DISTINCT FROM $4
           AND ($3::text IS NULL OR (th.archived_at IS NULL AND EXISTS (SELECT 1 FROM turns u WHERE u.id=$5 AND u.owner_id=$2
             AND u.thread_id=m.thread_id AND u.channel=$6 AND u.status IN ('queued','running'))))
         RETURNING o.message_id`,
        [
          row.message_id,
          ownerId,
          status,
          row.live_status,
          item?.turnId ?? null,
          item?.channel ?? null,
        ],
      );
      if (!claimed.rowCount) continue;
      if (presenceUnavailable() || !permitted(row)) continue;
      const controller = new AbortController();
      progressCall = { turnId: item?.turnId ?? '', controller };
      const signal = AbortSignal.any([
        receiving.signal,
        controller.signal,
        AbortSignal.timeout(5000),
      ]);
      try {
        await Promise.race([
          transport.progress({
            channelId: row.provider,
            accountId: row.account_id,
            threadId: row.thread_id,
            messageId: row.provider_message_id,
            text: original.text,
            status,
            signal,
          }),
          new Promise<never>((_, reject) => {
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
        ]);
        signal.throwIfAborted();
        if (status === null) {
          confirmedProgress.delete(row.message_id);
          await pool.query(
            `UPDATE channel_outbox o SET live_status=NULL FROM messages m
             WHERE o.message_id=$1 AND m.id=o.message_id AND m.owner_id=$2 AND o.live_status=$3`,
            [row.message_id, ownerId, row.live_status],
          );
        } else confirmedProgress.set(row.message_id, status);
      } catch (cause) {
        if (!signal.aborted) logFailure('channel_presence_failed', cause);
      } finally {
        progressCall = undefined;
      }
    }
  }

  async function presenceStep(work: LiveWork[]) {
    if (
      closed ||
      replacing ||
      !transport.presence ||
      !options.activity ||
      !channels.some((channel) => channel.status === 'configured' && channel.presenceMs)
    )
      return;
    const live = new Map<string, LiveWork>();
    for (const item of work)
      if (item.channel !== 'web') live.set(`${item.channel}|${item.botId ?? ''}`, item);
    for (const key of presence.keys()) if (!live.has(key)) presence.delete(key);
    for (const [key, item] of live) {
      const { channel } = item;
      const safe = channelText(activityStatus(item));
      const status = safe.secureAction || safe.artifact ? '' : safe.text;
      const row = (
        await pool.query<
          ChannelIdentity & {
            source_id: string;
            thread_id: string;
            at: Date;
            topic_id: string | null;
          }
        >(
          `SELECT provider,account_id,sender_id,source_id,thread_id,received_at AS at,
             CASE WHEN $3::uuid IS NOT NULL THEN (SELECT c.topic_id FROM channel_bot_topics c WHERE c.owner_id=i.owner_id
                 AND c.provider=i.provider AND c.account_id=i.account_id AND c.sender_id=i.sender_id AND c.bot_id=$3)
               ELSE COALESCE((SELECT w.topic_id FROM channel_inbox w WHERE w.owner_id=$1 AND w.turn_id=$4 LIMIT 1),
                 (SELECT c.topic_id FROM channel_main_topics c WHERE c.owner_id=i.owner_id
                   AND c.provider=i.provider AND c.account_id=i.account_id AND c.sender_id=i.sender_id)) END AS topic_id
           FROM channel_inbox i WHERE owner_id=$1 AND channel=$2 AND state='submitted' ORDER BY received_at DESC LIMIT 1`,
          [ownerId, channel, item.botId ?? null, item.turnId],
        )
      ).rows[0];
      if (!row || !permitted(row)) continue;
      const topicId = modes.get(`${row.provider}:${row.account_id}`)?.enabled
        ? row.topic_id
        : undefined;
      const settings = channels.find((item) => item.id === row.provider);
      const prefix = `channel:${row.provider}:${row.account_id}:`;
      const last = presence.get(key);
      if (
        !settings?.presenceMs ||
        (!row.source_id.startsWith(prefix) && !row.source_id.startsWith('interaction:')) ||
        (settings.replyWindowMs !== undefined &&
          Date.now() - row.at.getTime() >= settings.replyWindowMs) ||
        (last?.status === status && Date.now() - last.at < settings.presenceMs)
      )
        continue;
      if (presenceUnavailable()) return;
      presence.set(key, { at: Date.now(), status });
      const controller = new AbortController();
      presenceCall = {
        turnIds: work.filter((item) => item.channel === channel).map((item) => item.turnId),
        controller,
      };
      const signal = AbortSignal.any([
        receiving.signal,
        controller.signal,
        AbortSignal.timeout(5000),
      ]);
      try {
        await Promise.race([
          transport.presence({
            channelId: row.provider,
            accountId: row.account_id,
            threadId: row.thread_id,
            messageId: row.source_id.slice(prefix.length),
            ...(topicId ? { topicId } : {}),
            ...(status ? { status } : {}),
            signal,
          }),
          new Promise<never>((_, reject) => {
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
        ]);
      } catch (cause) {
        if (!signal.aborted) logFailure('channel_presence_failed', cause);
      } finally {
        presenceCall = undefined;
      }
    }
  }

  async function acknowledgeStep(work: LiveWork[]) {
    const pending = new Set(work.flatMap((item) => item.receivedMessageIds ?? []));
    const changes: Array<[string, string | null]> = [
      ...[...pending]
        .filter((id) => !acknowledged.has(id))
        .map((id) => [id, '👀'] as [string, string]),
      ...[...acknowledged]
        .filter((id) => !pending.has(id))
        .map((id) => [id, null] as [string, null]),
    ];
    for (const [messageId, reaction] of changes) {
      if (presenceUnavailable()) return;
      const free = await pool.query(
        "SELECT 1 FROM messages WHERE id=$1 AND owner_id=$2 AND role='user' AND assistant_reaction IS NULL",
        [messageId, ownerId],
      );
      const sent = free.rowCount
        ? await react(messageId, reaction, AbortSignal.timeout(5000)).then(
            () => true,
            (cause) => {
              logFailure('channel_reaction_failed', cause);
              return false;
            },
          )
        : true;
      if (!sent) continue;
      if (reaction) acknowledged.add(messageId);
      else acknowledged.delete(messageId);
    }
  }

  async function requestPresence() {
    if (!options.activity || presenceUnavailable()) return;
    const work = (await options.activity()).filter((item) => !item.background);
    if (presenceUnavailable()) return;
    nextPresence = work;
    if (progressCall?.turnId && !work.some((item) => item.turnId === progressCall!.turnId))
      progressCall.controller.abort();
    if (presenceCall && !work.some((item) => presenceCall!.turnIds.includes(item.turnId)))
      presenceCall.controller.abort();
    if (presenceRunning) return;
    const release = options.admission?.enter();
    if (options.admission && !release) return;
    presenceRunning = (async () => {
      while (nextPresence && !presenceUnavailable()) {
        const current = nextPresence;
        nextPresence = undefined;
        await progressStep(current);
        if (!nextPresence && !presenceUnavailable()) await presenceStep(current);
        if (!nextPresence && !presenceUnavailable()) await acknowledgeStep(current);
      }
    })()
      .catch((cause) => logFailure('channel_presence_failed', cause))
      .finally(() => {
        presenceRunning = undefined;
        release?.();
      });
  }

  function drain() {
    if (closed || replacing || options.admission?.paused || options.admission?.closed)
      return Promise.resolve();
    if (presenceRunning)
      void requestPresence().catch((cause) => logFailure('channel_presence_failed', cause));
    drainRequested = true;
    if (running) return running;
    const release = options.admission?.enter();
    if (options.admission && !release) return Promise.resolve();
    running = (async () => {
      let pollingError: string | null = null;
      let processingFailed = false;
      try {
        while (drainRequested && !closed && !replacing && !options.admission?.paused) {
          drainRequested = false;
          try {
            await transport.poll?.(
              (message) => accept(message, message.channelId),
              completePairing,
              (reaction) => acceptReaction(reaction, reaction.channelId),
              (approval) => acceptApproval(approval, approval.channelId),
              (interaction) => acceptInteraction(interaction, interaction.channelId),
            );
            pollingError = null;
          } catch (cause) {
            pollingError =
              cause instanceof MessagingConnectionError
                ? cause.message
                : 'Channels could not check for new messages. Check the channel setup.';
            logRepeatedFailure(
              'channel_poll_failed',
              cause instanceof Error ? cause.message : String(cause),
              cause,
            );
          }
          const attempt = async (step: () => Promise<unknown>) => {
            try {
              return Boolean(await step());
            } catch (cause) {
              processingFailed = true;
              logFailure('channel_drain_failed', cause);
              return false;
            }
          };
          await attempt(chatTopicsStep);
          await attempt(enqueueOutbox);
          let inbox = true;
          let outbox = true;
          while ((inbox || outbox) && !closed && !replacing) {
            if (inbox && (inbox = await attempt(inboxStep))) {
              await attempt(enqueueOutbox);
              outbox = true;
            }
            if (outbox) outbox = await attempt(outboxStep);
          }
          await attempt(deliveryNotices);
          void requestPresence().catch((cause) => logFailure('channel_presence_failed', cause));
        }
      } finally {
        lastError = processingFailed
          ? 'Channel processing needs attention. Check the local database and thread service.'
          : pollingError;
        running = undefined;
        release?.();
      }
    })();
    return running;
  }
  const unsubscribe = options.subscribe(() => {
    void drain();
  });
  transport.onInput?.(() => void drain());
  const timer = setInterval(() => {
    void drain();
  }, options.intervalMs ?? 2000);
  timer.unref();

  async function close() {
    if (closed) return;
    closed = true;
    receiving.abort();
    clearInterval(timer);
    unsubscribe();
    await running;
    await presenceRunning;
    await Promise.allSettled(pendingMedia.values());
    await sendFencePool?.end();
    await transport.close();
  }

  async function replaceTransport(next: MessagingTransport) {
    if (closed || replacing) {
      await next.close();
      throw new Error('Channel configuration is unavailable.');
    }
    replacing = true;
    receiving.abort();
    try {
      await running;
      await presenceRunning;
      await Promise.allSettled(pendingMedia.values());
      await transport.close();
      transport = next;
      next.onInput?.(() => void drain());
      confirmedProgress.clear();
      modes.clear();
      topicRetry.clear();
      modeRetry.clear();
      sendRetry.clear();
      channels = next.channels.map((channel) => ({
        ...channel,
        allowedSenderIds: [...channel.allowedSenderIds],
      }));
      configuration = channels.map((channel) => ({
        provider: channel.id,
        status: channel.status,
        missing: channel.missing,
        ...(channel.available === undefined ? {} : { available: channel.available }),
        ...(channel.error ? { error: channel.error } : {}),
      }));
      lastError = null;
    } finally {
      receiving = new AbortController();
      replacing = false;
    }
    void drain();
  }

  function registerRoutes(app: FastifyInstance) {
    app.addHook('onClose', close);
    app.get('/api/channels', async () => {
      return {
        channels: await status(),
        error: lastError,
        inbox: (
          await pool.query(
            'SELECT state,count(*)::int AS count FROM channel_inbox WHERE owner_id=$1 GROUP BY state',
            [ownerId],
          )
        ).rows,
        deliveries: (
          await pool.query(
            'SELECT o.state,count(*)::int AS count FROM channel_outbox o JOIN channel_inbox i ON i.source_id=o.source_id WHERE i.owner_id=$1 GROUP BY o.state',
            [ownerId],
          )
        ).rows,
      };
    });
    app.register(async (scope) => {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser(
        '*',
        { parseAs: 'buffer', bodyLimit: 256 * 1024 },
        (_request, body, done) => done(null, body),
      );
      scope.route<{ Params: { provider: string } }>({
        method: ['GET', 'POST'],
        url: '/api/webhooks/:provider',
        async handler(request, reply) {
          if (replacing || closed)
            return reply.code(503).send({ error: 'Channel configuration is changing. Try again.' });
          const channelId = request.params.provider;
          if (
            !channels.some((channel) => channel.id === channelId && channel.status === 'configured')
          )
            return reply.code(404).send({ error: 'Channel is not configured.' });
          const currentTransport = transport;
          const result = await currentTransport.receive({
            channelId,
            method: request.method,
            headers: request.headers,
            query: request.query,
            body: Buffer.isBuffer(request.body) ? request.body : new Uint8Array(),
          });
          if (replacing || currentTransport !== transport)
            return reply.code(503).send({ error: 'Channel configuration changed. Try again.' });
          if (result.status >= 200 && result.status < 300) {
            for (const message of result.messages ?? []) await accept(message, channelId);
            for (const reaction of result.reactions ?? [])
              await acceptReaction(reaction, channelId);
            for (const approval of result.approvals ?? [])
              await acceptApproval(approval, channelId);
            for (const interaction of result.interactions ?? [])
              await acceptInteraction(interaction, channelId);
            if (result.messages?.length) void drain();
            if (result.pairing?.channelId === channelId) await completePairing(result.pairing);
          }
          if (result.contentType) reply.type(result.contentType);
          return reply.code(result.status).send(result.body);
        },
      });
    });
  }

  return {
    registerRoutes,
    drain,
    close,
    replaceTransport,
    ownerChannel,
    paired: () => pairedChannels().length > 0,
    status,
    react,
    async notice(
      client: Pick<PoolClient, 'query'>,
      message: { text: string; literal?: string; fallback: string },
    ) {
      if (closed || replacing) return false;
      const { rows } = await client.query<ChannelIdentity & { source_id: string }>(
        `SELECT i.source_id,i.provider,i.account_id,i.sender_id FROM channel_inbox i
         WHERE i.owner_id=$1 AND i.state='submitted'
         ORDER BY i.received_at DESC LIMIT 20`,
        [ownerId],
      );
      const source = rows.find((row) => permitted(row));
      if (!source) return false;
      const literal =
        message.literal === undefined ||
        (channelText(message.text).text === message.text.trim() &&
          (transport.canDeliverLiteral?.({
            channelId: source.provider,
            text: message.text,
            literal: message.literal,
          }) ??
            false));
      await saveReply(client, source.source_id, null, {
        text: literal ? message.text : message.fallback,
      });
      afterCommit(client, () => void drain());
      return true;
    },
    async pairing() {
      if (closed || replacing || !transport.pairing) throw new Error('QR pairing is unavailable.');
      return transport.pairing();
    },
    async unlink() {
      if (closed || replacing) throw new Error('Channel configuration is unavailable.');
      await transport.unlink?.();
    },
    async cancelPairing(pairingId: string, restart = false) {
      if (closed || replacing) return false;
      return (await transport.cancelPairing?.(pairingId, restart)) ?? false;
    },
  };
}
