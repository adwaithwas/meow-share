/**
 * Minimal S3-compatible server for testing the Supabase Storage provider
 * without a real Supabase project. Runs in Node (vitest globalSetup); the
 * workerd tests reach it over loopback. Implements just the operations the
 * provider uses: PUT/GET/HEAD/DELETE objects, ranged GETs, presigned
 * `response-content-disposition`, and multipart create/part/complete/abort.
 * Auth is presence-based: a request must carry SigV4 credentials for
 * MOCK_ACCESS_KEY (wrong key → 403, missing → 403); signatures themselves are
 * not verified — that is aws4fetch's job, covered by URL-structure assertions.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import {
  MOCK_ACCESS_KEY,
  MOCK_S3_PORT,
} from "./s3-mock-config";

interface StoredObject {
  body: Buffer;
  contentType: string;
}
interface UploadSession {
  key: string;
  contentType: string;
  parts: Map<number, { body: Buffer; etag: string }>;
}

const objects = new Map<string, StoredObject>();
const uploads = new Map<string, UploadSession>();
/** Every request seen, for diagnostics: "METHOD /path". */
const requestLog: string[] = [];

function etagOf(body: Buffer): string {
  return `"${createHash("md5").update(body).digest("hex")}"`;
}

function stripQuotes(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replaceAll('"', "");
}

function xmlError(res: ServerResponse, status: number, code: string, message: string): void {
  res.writeHead(status, { "content-type": "application/xml" });
  res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`);
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${MOCK_S3_PORT}`);
  if (url.pathname === "/__requests") {
    if (req.method === "DELETE") {
      requestLog.length = 0;
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(requestLog));
    return;
  }
  requestLog.push(`${req.method ?? "?"} ${url.pathname}${url.search}`);
  const prefix = "/storage/v1/s3/";
  if (!url.pathname.startsWith(prefix)) {
    res.writeHead(404).end();
    return;
  }
  const storeKey = url.pathname.slice(prefix.length); // bucket/key
  if (!storeKey.includes("/")) {
    res.writeHead(400).end();
    return;
  }

  const authHeader = req.headers.authorization ?? "";
  const queryCred = url.searchParams.get("X-Amz-Credential") ?? "";
  const authorized =
    authHeader.includes(`Credential=${MOCK_ACCESS_KEY}/`) ||
    queryCred.startsWith(`${MOCK_ACCESS_KEY}/`);
  if (!authorized) {
    xmlError(res, 403, "AccessDenied", "Access denied.");
    return;
  }

  const method = req.method ?? "GET";
  const uploadId = url.searchParams.get("uploadId");
  const partNumber = Number(url.searchParams.get("partNumber"));

  if (method === "HEAD") {
    const obj = objects.get(storeKey);
    if (!obj) {
      res.writeHead(404, { "content-length": "0" });
      res.end();
      return;
    }
    res.writeHead(200, {
      "content-length": String(obj.body.length),
      "content-type": obj.contentType,
      etag: etagOf(obj.body),
    });
    res.end();
    return;
  }

  if (method === "PUT" && uploadId && Number.isFinite(partNumber)) {
    const session = uploads.get(uploadId);
    if (!session) {
      xmlError(res, 404, "NoSuchUpload", "The specified multipart upload does not exist.");
      return;
    }
    const body = await readBody(req);
    const etag = etagOf(body);
    session.parts.set(partNumber, { body, etag });
    const contentType = req.headers["content-type"];
    if (typeof contentType === "string" && contentType) session.contentType = contentType;
    res.writeHead(200, { etag });
    res.end();
    return;
  }

  if (method === "PUT") {
    const body = await readBody(req);
    const contentType =
      typeof req.headers["content-type"] === "string" && req.headers["content-type"]
        ? req.headers["content-type"]
        : "application/octet-stream";
    objects.set(storeKey, { body, contentType });
    res.writeHead(200, { etag: etagOf(body) });
    res.end();
    return;
  }

  if (method === "POST" && url.searchParams.has("uploads")) {
    const id = randomUUID();
    uploads.set(id, { key: storeKey, contentType: "application/octet-stream", parts: new Map() });
    res.writeHead(200, { "content-type": "application/xml" });
    res.end(
      `<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult><Bucket>${storeKey.split("/")[0]}</Bucket><Key>${storeKey.split("/").slice(1).join("/")}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
    );
    return;
  }

  if (method === "POST" && uploadId) {
    const session = uploads.get(uploadId);
    if (!session) {
      xmlError(res, 404, "NoSuchUpload", "The specified multipart upload does not exist.");
      return;
    }
    const xml = (await readBody(req)).toString("utf8");
    const refs = [
      ...xml.matchAll(/<Part><PartNumber>(\d+)<\/PartNumber><ETag>([^<]+)<\/ETag><\/Part>/g),
    ];
    if (!refs.length) {
      xmlError(res, 400, "InvalidRequest", "No parts in complete request.");
      return;
    }
    const chunks: Buffer[] = [];
    for (const [, num, etag] of refs) {
      const part = session.parts.get(Number(num));
      if (!part || stripQuotes(part.etag) !== stripQuotes(etag)) {
        xmlError(res, 400, "InvalidPart", `Part ${num} is missing or its ETag does not match.`);
        return;
      }
      chunks.push(part.body);
    }
    const body = Buffer.concat(chunks);
    objects.set(session.key, { body, contentType: session.contentType });
    uploads.delete(uploadId);
    res.writeHead(200, { "content-type": "application/xml" });
    res.end(
      `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUploadResult><Location>mock</Location><Bucket>${storeKey.split("/")[0]}</Bucket><Key>${storeKey.split("/").slice(1).join("/")}</Key><ETag>${etagOf(body)}</ETag></CompleteMultipartUploadResult>`,
    );
    return;
  }

  if (method === "DELETE" && uploadId) {
    uploads.delete(uploadId);
    res.writeHead(204);
    res.end();
    return;
  }

  if (method === "DELETE") {
    objects.delete(storeKey);
    res.writeHead(204);
    res.end();
    return;
  }

  if (method === "GET") {
    const obj = objects.get(storeKey);
    if (!obj) {
      xmlError(res, 404, "NoSuchKey", "The specified key does not exist.");
      return;
    }
    const headers: Record<string, string> = {
      "content-type": obj.contentType,
      "accept-ranges": "bytes",
      etag: etagOf(obj.body),
    };
    const disposition = url.searchParams.get("response-content-disposition");
    if (disposition) headers["content-disposition"] = disposition;

    const range = req.headers.range;
    const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
    if (match) {
      const total = obj.body.length;
      let start: number;
      let end: number;
      if (match[1] === "") {
        const suffix = Number(match[2]);
        start = Math.max(0, total - suffix);
        end = total - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === "" ? total - 1 : Math.min(Number(match[2]), total - 1);
      }
      if (start > end || start >= total) {
        res.writeHead(416, { "content-range": `bytes */${total}` });
        res.end();
        return;
      }
      const slice = obj.body.subarray(start, end + 1);
      res.writeHead(206, {
        ...headers,
        "content-length": String(slice.length),
        "content-range": `bytes ${start}-${end}/${total}`,
      });
      res.end(slice);
      return;
    }
    res.writeHead(200, { ...headers, "content-length": String(obj.body.length) });
    res.end(obj.body);
    return;
  }

  res.writeHead(405).end();
}

export default async function setup(): Promise<() => void> {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error("s3 mock handler error:", err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(MOCK_S3_PORT, "127.0.0.1", resolve);
  });
  console.log(`s3 mock listening on 127.0.0.1:${MOCK_S3_PORT}`);
  return () => {
    server.close();
  };
}
