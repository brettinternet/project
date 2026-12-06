// Replace this small runnable example with your project's application command.
export function parsePort(raw: string | undefined): number {
  const value = raw === undefined ? 3000 : Number(raw.trim());
  if (!raw?.trim() && raw !== undefined) {
    throw new Error("APP_PORT must not be empty");
  }
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`Invalid APP_PORT "${raw}" (expected integer 1..65535)`);
  }
  return value;
}

if (import.meta.main) {
  const hostname = process.env.APP_BIND_HOST || "127.0.0.1";
  const port = parsePort(process.env.APP_PORT);
  const server = Bun.serve({
    hostname,
    port,
    fetch(request) {
      if (new URL(request.url).pathname === "/readyz") return new Response("ready\n");
      return Response.json({
        envId: process.env.DEV_ENV_ID,
        project: process.env.COMPOSE_PROJECT_NAME,
        appUrl: process.env.APP_URL ?? server.url.toString(),
        brokerUrl: process.env.BROKER_URL,
        databaseConfigured: Boolean(process.env.DATABASE_URL),
        checkout: process.cwd(),
      });
    },
  });

  const shutdown = () => {
    server.stop(true);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  console.log(`App ready at ${server.url}`);
}
