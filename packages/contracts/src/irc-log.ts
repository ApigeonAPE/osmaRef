import { z } from 'zod';

/**
 * One message observed at the wire level.
 *
 * The adapter only reports what crossed the socket; `self` is added by the main
 * process because only it knows the configured IRC username.
 */
export const IrcWireMessageSchema = z.object({
  at: z.string().min(1),
  channel: z.string().min(1),
  direction: z.enum(['in', 'out']),
  command: z.enum(['PRIVMSG', 'NOTICE']),
  nick: z.string().min(1),
  target: z.string().min(1),
  /** Wire text; CTCP ACTION keeps its wrapper. */
  text: z.string(),
  action: z.boolean().default(false),
});
export type IrcWireMessage = z.infer<typeof IrcWireMessageSchema>;

/** Line written to `logs/irc/<channel>.ndjson`. */
export const IrcChannelRecordSchema = IrcWireMessageSchema.extend({
  self: z.boolean().default(false),
});
export type IrcChannelRecord = z.infer<typeof IrcChannelRecordSchema>;
