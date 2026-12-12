import { createServer } from 'node:http';
import express, { type Router } from 'express';

/**
 * A route harness.
 *
 * The routers are the one layer with no unit tests, because their whole job is
 * HTTP — status codes, one error shape, and what a body looks like on the wire.
 * Calling a handler directly would test none of that, so this mounts the real
 * router on a real ephemeral port and speaks to it over `fetch`.
 *
 * Deliberately no supertest: express plus `node:http` plus the platform's own
 * fetch is the same thing minus a dependency, and the port is chosen by the OS so
 * two test workers cannot collide.
 *
 * It lives under `src/` rather than `test/` because the build's `rootDir` is
 * `src`: a test helper outside it cannot be imported from a test that `tsc` also
 * compiles.
 */

/** The parsed body. `any` on purpose: a test asserting a wire shape should fail
 * on the assertion, not on a hand-written interface for every response. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

export interface HttpResult {
  status: number;
  type: string;
  text: string;
  body: Body;
}

export interface RouteHarness {
  /** Base URL, mount path included. */
  url: string;
  get: (path: string) => Promise<HttpResult>;
  post: (path: string, body?: unknown) => Promise<HttpResult>;
  patch: (path: string, body?: unknown) => Promise<HttpResult>;
  del: (path: string) => Promise<HttpResult>;
  close: () => Promise<void>;
}

export async function mount(mountPath: string, router: Router): Promise<RouteHarness> {
  const app = express();
  app.use(express.json());
  app.use(mountPath, router);

  const server = createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('the harness could not learn which port it was given');
  }
  const base = `http://127.0.0.1:${address.port}${mountPath}`;

  async function request(method: string, path: string, body?: unknown): Promise<HttpResult> {
    const res = await fetch(`${base}${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return {
      status: res.status,
      type: res.headers.get('content-type') ?? '',
      text,
      // Not every response is JSON, and a non-JSON one is a result to assert on
      // rather than a parse error to throw.
      body: text === '' ? null : (() => {
        try {
          return JSON.parse(text);
        } catch {
          return null;
        }
      })(),
    };
  }

  return {
    url: base,
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body),
    patch: (path, body) => request('PATCH', path, body),
    del: (path) => request('DELETE', path),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

/** A JSON reply, for stubbing the bus. */
export function jsonOk(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
