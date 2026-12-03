/**
 * server.mjs — Flow Studio independiente (`npm run flow-studio`, FLOW_STUDIO_PORT, 3002 por defecto).
 *
 * Sirve flow_studio/public y los mismos handlers de render que el Agent Hub
 * (plantillas, preview y generación). No llama a IA ni guarda nada.
 * Los flujos guardados viven en el Agent Hub: /api/flow-studio/saved-flows se reenvía
 * a AGENT_HUB_URL (por defecto http://127.0.0.1:PORT) con el mismo token Bearer.
 * Escucha solo en 127.0.0.1 salvo que FLOW_STUDIO_HOST diga otra cosa.
 */
import express from "express";
import path from "path";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { flowTemplatesHandler, flowPreviewHandler, flowGenerateHandler } from "./routes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env.local") });
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const PORT = parseInt(process.env.FLOW_STUDIO_PORT, 10) || 3002;
const HOST = process.env.FLOW_STUDIO_HOST || "127.0.0.1";
const HUB_URL = process.env.AGENT_HUB_URL || `http://127.0.0.1:${process.env.PORT || 3000}`;

export const app = express();
app.use(express.json({ limit: "2mb" }));

app.get("/api/flow-studio/templates", flowTemplatesHandler);
app.get("/api/flow-studio/preview", flowPreviewHandler);
app.post("/api/flow-studio/generate", flowGenerateHandler);

app.get("/api/health", (req, res) => {
  res.json({ status: "OK", service: "flow-studio-standalone", hub: HUB_URL });
});

// Los flujos guardados requieren sesión y base de datos: se delegan al Agent Hub.
app.all(["/api/flow-studio/saved-flows", "/api/flow-studio/saved-flows/*"], async (req, res) => {
  try {
    const target = new URL(req.originalUrl, HUB_URL);
    const hubRes = await fetch(target, {
      method: req.method,
      headers: {
        "Content-Type": "application/json",
        ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {})
      },
      body: ["GET", "HEAD"].includes(req.method) ? undefined : JSON.stringify(req.body || {})
    });
    res.status(hubRes.status);
    res.setHeader("Content-Type", hubRes.headers.get("content-type") || "application/json");
    res.send(Buffer.from(await hubRes.arrayBuffer()));
  } catch (err) {
    res.status(503).json({ error: "El Agent Hub no responde. Los flujos guardados necesitan `npm start`.", hub: HUB_URL });
  }
});

app.use(express.static(path.resolve(__dirname, "public")));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  app.listen(PORT, HOST, () => {
    console.log(`[Flow Studio] Independiente en http://${HOST}:${PORT} (flujos guardados vía ${HUB_URL})`);
  });
}
