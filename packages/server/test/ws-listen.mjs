import { createRequire } from "node:module";
import WebSocket from "ws";

const req = createRequire(import.meta.url);
const [itemId, cookie] = process.argv.slice(2);
const ws = new WebSocket(`ws://127.0.0.1:8420/ws?item=${itemId}`, {
  headers: { cookie: `cch_session=${cookie}` },
});
ws.on("message", (data) => {
  const env = JSON.parse(data.toString());
  if (env.type === "agent_event") {
    const p = env.payload;
    if (p?.type === "tool_execution_end" && (p.isError || p.toolName === "ocr_page")) {
      console.log("RESULT:", JSON.stringify(p.result)?.slice(0, 500));
    }
    if (p?.type === "agent_end") {
      console.log("AGENT_END");
      process.exit(0);
    }
  }
});
setTimeout(() => process.exit(0), 60000);
