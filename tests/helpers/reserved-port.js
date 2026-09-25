import { createServer as createNetServer } from "node:net";

/**
 * Reserve an ephemeral loopback port and keep the listening handle open so a
 * child process can inherit it (C-16). Closing-then-rebind races another
 * process stealing the port between allocateFreePort() and child.listen().
 *
 * Usage:
 *   const reserved = await reserveListeningPort();
 *   const child = spawn(cmd, args, {
 *     stdio: ["ignore", "pipe", "pipe", reserved.handle],
 *     env: { ...env, LISTEN_FD: "3", PORT: String(reserved.port) }
 *   });
 *   await reserved.release(); // drop the parent reference after spawn
 */
export async function reserveListeningPort({ host = "127.0.0.1" } = {}) {
  const server = createNetServer();
  server.unref();

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const handle = server._handle;

  if (!port || !handle) {
    await closeServer(server);
    throw new Error("Could not reserve a listening port handle.");
  }

  return {
    port,
    handle,
    async release() {
      // Closing the parent server drops this process's reference to the
      // listening socket. The child keeps the duplicated fd from stdio[3].
      await closeServer(server);
    }
  };
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}
