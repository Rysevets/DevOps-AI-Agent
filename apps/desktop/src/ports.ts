import net from "node:net";

export async function findFreePort(host = "127.0.0.1", start = 49152, end = 65535): Promise<number> {
  for (let port = start; port <= end; port += 1) {
    if (await isPortFree(port, host)) return port;
  }
  throw new Error(`No free ports available on ${host} in ${start}-${end}`);
}

export async function isPortFree(port: number, host = "127.0.0.1") {
  return new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}
