/**
 * Guardia de red para los tests. Se carga con `node --import`.
 * Bloquea cualquier fetch que no vaya a localhost/127.0.0.1 y hace fallar el proceso
 * si hubo algún intento, aunque el código lo haya capturado y degradado en silencio.
 */
const blocked = [];
const realFetch = globalThis.fetch;

globalThis.fetch = async function guardedFetch(input, init) {
  const url = typeof input === "string" ? input : (input?.url || String(input));
  let host = "";
  try { host = new URL(url).hostname; } catch { host = "invalid-url"; }
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") {
    return realFetch(input, init);
  }
  blocked.push(host);
  throw new Error(`NETWORK_BLOCKED_IN_TESTS: ${host}`);
};

process.on("exit", () => {
  if (blocked.length > 0) {
    process.stderr.write(`\n[network-guard] Llamadas externas bloqueadas: ${[...new Set(blocked)].join(", ")} (${blocked.length})\n`);
    process.exitCode = 1;
  }
});
