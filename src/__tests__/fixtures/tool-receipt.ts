export function* fixtureToolReceipt(input: { runId: string; userId: string },
  event: Record<string, unknown> & { type: string; name: string }) {
  const toolCallId = `fixture-call-${event.name}`;
  yield { type: "tool_call", name: event.name, params: {}, toolCallId };
  yield { ...event, toolCallId, binding: { runId: input.runId, userId: input.userId, toolName: event.name,
    attemptId: `fixture-attempt-${event.name}`, argsHash: "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a" } };
}
