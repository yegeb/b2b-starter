import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { buildDatabaseDriverOptions } from "../database-tls";

// The pg client of the application, with its TLS handling (issue #183).
const { Client } = require("pg") as {
  Client: new (config: object) => { connect(): Promise<void>; end(): Promise<void> };
};

/**
 * Connects the application's pg client, with the TLS options of
 * buildDatabaseDriverOptions, to a TLS server that answers the PostgreSQL
 * SSLRequest like a real server. The server certificate names only the IP
 * address 127.0.0.1, as the certificate of the PostgreSQL VM names only its
 * IP address and a host name that pods cannot resolve.
 *
 * The test records whether the TLS handshake succeeded: after it the server
 * closes the connection, so the client never authenticates.
 */

const openssl = (dir: string, ...args: string[]) =>
  execFileSync("openssl", args, { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });

// A test CA and a server certificate for subjectAltName `altnames` that it
// signs, both valid for one day, in `dir`.
function issue(dir: string, name: string, altnames: string) {
  writeFileSync(join(dir, `${name}.ext`), `[san]\nsubjectAltName=${altnames}\n`);
  openssl(dir, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
    "-keyout", `${name}-ca.key`, "-out", `${name}-ca.crt`, "-days", "1", "-subj", `/CN=${name} test CA`);
  openssl(dir, "req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
    "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", "/CN=test server");
  openssl(dir, "x509", "-req", "-in", `${name}.csr`, "-CA", `${name}-ca.crt`, "-CAkey", `${name}-ca.key`,
    "-CAcreateserial", "-out", `${name}.crt`, "-days", "1", "-extfile", `${name}.ext`, "-extensions", "san");
  return { ca: join(dir, `${name}-ca.crt`), key: join(dir, `${name}.key`), cert: join(dir, `${name}.crt`) };
}

describe("verified PostgreSQL TLS to an IP address with the pg client", () => {
  let dir: string;
  let certs: Record<"ip" | "other", ReturnType<typeof issue>>;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "database-tls-connection-"));
    certs = {
      ip: issue(dir, "ip", "IP:127.0.0.1"),
      other: issue(dir, "other", "IP:127.0.0.2, DNS:localhost"),
    };
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // Accept one connection: answer the SSLRequest with S, then do the TLS
  // handshake with the given certificate and close.
  async function server(cert: { key: string; cert: string }) {
    const handshakes: string[] = [];
    const srv: Server = createServer((socket) => {
      socket.once("data", () => {
        socket.write("S");
        const tls = new TLSSocket(socket, {
          isServer: true,
          key: readFileSync(cert.key),
          cert: readFileSync(cert.cert),
        });
        tls.on("secure", () => {
          handshakes.push("secure");
          tls.end();
        });
        tls.on("error", () => handshakes.push("error"));
      });
    });
    await new Promise<void>((done) => srv.listen(0, "127.0.0.1", done));
    return { port: (srv.address() as AddressInfo).port, handshakes, close: () => srv.close() };
  }

  async function connect(ca: string, port: number) {
    const url = `postgres://b2b_app:pw@127.0.0.1:${port}/medusa`;
    const options = buildDatabaseDriverOptions({ DATABASE_CA_CERT_FILE: ca, DATABASE_URL: url })!;
    const client = new Client({ connectionString: url, ssl: options.connection.ssl });
    try {
      await client.connect();
      await client.end();
      return "connected";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code ?? (error as Error).message;
    }
  }

  it("completes the handshake with a certificate that names the IP address", async () => {
    const srv = await server(certs.ip);
    try {
      const result = await connect(certs.ip.ca, srv.port);
      expect(result).not.toMatch(/ERR_TLS|CERT|certificate/i);
      expect(srv.handshakes).toContain("secure");
    } finally {
      srv.close();
    }
  });

  it("refuses a certificate that names another address, even when it names localhost", async () => {
    const srv = await server(certs.other);
    try {
      expect(await connect(certs.other.ca, srv.port)).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
      expect(srv.handshakes).not.toContain("secure");
    } finally {
      srv.close();
    }
  });

  it("refuses a certificate from another CA", async () => {
    const srv = await server(certs.ip);
    try {
      expect(await connect(certs.other.ca, srv.port)).toMatch(/SELF_SIGNED|UNABLE_TO_VERIFY|unable to verify|self-signed/i);
      expect(srv.handshakes).not.toContain("secure");
    } finally {
      srv.close();
    }
  });
});
