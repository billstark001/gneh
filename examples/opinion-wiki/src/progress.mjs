import { defineAction } from '@gneh/runtime';

/** The story owns completion data. The surrounding UI reads it after a successful action. */
export const markRead = defineAction((ctx, topic) => {
  const { completed } = ctx.state;
  if (!Array.isArray(completed)) throw new TypeError('Expected a list of completed topics.');
  if (!completed.includes(topic)) completed.push(topic);
});
