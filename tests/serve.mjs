// Local static server for the E2E harness (default port 8787).
import { serve } from "bun";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const port = Number(process.env.PORT || 8787);

serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname);
    if (rel === "/") return Response.redirect("/tests/fixture/harness.html", 302);
    const target = path.resolve(root, "." + rel);
    if (!target.startsWith(root)) return new Response("forbidden", { status: 403 });
    const file = Bun.file(target);
    if (!(await file.exists())) return new Response("not found: " + rel, { status: 404 });
    return new Response(file);
  },
});

console.log(`serving ${root} on http://localhost:${port}`);
