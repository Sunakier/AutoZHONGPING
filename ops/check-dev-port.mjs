import net from "node:net";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";

const checkPortInUse = (targetPort, targetHost) => {
  return new Promise((resolve) => {
    const socket = new net.Socket();

    const finalize = (inUse) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(inUse);
    };

    socket.setTimeout(800);
    socket.once("connect", () => finalize(true));
    socket.once("timeout", () => finalize(false));
    socket.once("error", () => finalize(false));
    socket.connect(targetPort, targetHost);
  });
};

const isInUse = await checkPortInUse(port, host);
if (isInUse) {
  console.error(`[dev:all] port ${port} is already in use on ${host}.`);
  console.error("[dev:all] stop existing backend first, then rerun.");
  console.error("[dev:all] Windows tip: netstat -ano | findstr :3000");
  process.exit(1);
}
