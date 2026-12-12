"use strict";

const config = require("./config");
const { createApplication } = require("./app");

async function main() {
  const application = await createApplication(config);
  application.server.listen(config.port, config.host, () => {
    const address = application.server.address();
    const port = typeof address === "object" && address ? address.port : config.port;
    console.log(`Campus Circle running at http://localhost:${port}`);
  });

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n${signal} received, closing server...`);
    try {
      await application.close();
      process.exit(0);
    } catch (error) {
      console.error("Graceful shutdown failed", error);
      process.exit(1);
    }
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("uncaughtException", (error) => {
    console.error("Uncaught exception", error);
    shutdown("uncaughtException");
  });
  process.on("unhandledRejection", (error) => {
    console.error("Unhandled rejection", error);
  });
}

main().catch((error) => {
  console.error("Failed to start Campus Circle", error);
  process.exit(1);
});
