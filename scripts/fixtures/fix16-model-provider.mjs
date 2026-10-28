const database = new URL(process.env.DATABASE_URL || "http://invalid");
if (database.hostname !== "127.0.0.1" || database.port !== "45441" || !/^\/fix16_answer_\d+_[a-f0-9]{8}$/.test(database.pathname)) {
  throw new Error("FIX-16 provider can only run against its isolated synthetic database");
}
const originalFetch = globalThis.fetch;
globalThis.fetch = async (resource, options) => {
  if (!String(resource).startsWith("https://api.deepseek.com/")) return originalFetch(resource, options);
  const body = JSON.parse(String(options?.body || "{}"));
  const messages = body.messages || [];
  const requestText = JSON.stringify(messages);
  if (!body.stream) return Response.json({ choices: [{ message: { content: JSON.stringify({ primaryTask: requestText.includes("FIX16_READ_RESUME") ? "resume_query" : "general_chat", confidence: "high" }) } }] });
  let content = "<think>FIX16_STREAM_PRIVATE</think>公开答案。\n```xml\n<think>literal code</think>\n```";
  if (requestText.includes("FIX16_READ_RESUME")) {
    content = requestText.includes("FIX16_SAVED_RESUME")
      ? "简历原文说：我协助 SQL 核对。"
      : '<｜DSML｜tool_calls><｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">"我的简历"</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>';
  } else if (requestText.includes("FIX16_HIDDEN_ONLY")) content = "<think>FIX16_STREAM_PRIVATE</think>";
  else if (requestText.includes("FIX16_CREDENTIAL")) content = "sk-fix16_dummy_credential_not_a_real_key";
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({ start(controller) {
    for (const character of content) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: character } }] })}\n\n`));
    controller.enqueue(encoder.encode("data: [DONE]\n\n"));
    controller.close();
  } }), { headers: { "Content-Type": "text/event-stream" } });
};
