import type { MockSnapshot } from "./mock";
import { createMockTransport } from "./mock";
import type { Env } from "./types";
import { isRecord } from "./types";
/** Separate durable synthetic upstream. Never registered against a real endpoint. */
export class MockUpstream {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;
  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
  fetch(request: Request): Promise<Response> {
    if (this.env.RUN_MODE !== "mock") {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return this.ctx.blockConcurrencyWhile(async () => {
      const state = await this.ctx.storage.get<MockSnapshot>("state");
      const mock = createMockTransport({ keyCount: 5, sse: true, state });
      if (new URL(request.url).pathname === "/__test/state") {
        return Response.json(mock.snapshot());
      }
      if (new URL(request.url).pathname === "/__test/control") {
        const input: unknown = await request.json();
        if (!isRecord(input) || typeof input.keyId !== "string") {
          return new Response(null, { status: 400 });
        }
        if (
          [
            "auth",
            "rate",
            "timeout",
            "unavailable",
            "session",
            "wrong-id",
          ].includes(String(input.failure))
        ) {
          mock.failNext(
            input.keyId,
            input.failure as
              | "auth"
              | "rate"
              | "timeout"
              | "unavailable"
              | "session"
              | "wrong-id"
          );
        }
        if (Array.isArray(input.models)) {
          mock.setModels(
            input.keyId,
            input.models as { id: string; label: string; sizes: string[] }[]
          );
        }
        await this.ctx.storage.put("state", mock.snapshot());
        return Response.json({ ok: true });
      }
      let response: Response;
      try {
        response = await mock.fetch(request);
      } catch {
        response = new Response(null, { status: 408 });
      }
      await this.ctx.storage.put("state", mock.snapshot());
      return response;
    });
  }
}
