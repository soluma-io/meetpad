import { z } from "zod";
import type { ApiScope } from "./keys";
import type { ApiErrorCode } from "./respond";

/**
 * OpenAPI 3.1 builder (API-008). Each API task writes a fragment (paths with zod schemas); this
 * turns the fragments into one document with `z.toJSONSchema`, wrapping every answer in the
 * `{ data, error, meta }` envelope.
 */

type Method = "get" | "post" | "patch" | "put" | "delete";
const METHODS: Method[] = ["get", "post", "patch", "put", "delete"];

export type OpenApiOperation = {
  summary: string;
  scope: ApiScope | null;
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  response: z.ZodType;
  list?: boolean;
  /** Who may call it beyond the scope, appended to the description. */
  note?: string;
  /** No app secret needed; the operation carries no security requirement. */
  public?: boolean;
  /** The success status; 200 when omitted. */
  status?: number;
  idempotent?: "required" | "optional";
  errors: ApiErrorCode[];
};

export type OpenApiFragment = { tag: string; paths: Record<string, Partial<Record<Method, OpenApiOperation>>> };

const ERROR_STATUS: Record<ApiErrorCode, number> = {
  validation_failed: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  slot_unavailable: 409,
  booking_paused: 403,
  idempotency_conflict: 409,
  rate_limited: 429,
  not_configured: 501,
  integration_error: 502,
  internal: 500,
};

type Json = Record<string, unknown>;

function schemaOf(schema: z.ZodType, io: "input" | "output"): Json {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: "any" }) as Json;
  return rest;
}

function parametersOf(location: "path" | "query", shape: z.ZodObject): Json[] {
  const json = schemaOf(shape, "input") as { properties?: Record<string, Json>; required?: string[] };
  const required = new Set(json.required ?? []);
  return Object.entries(json.properties ?? {}).map(([name, schema]) => ({ name, in: location, required: location === "path" || required.has(name), schema }));
}

const errorEnvelope: Json = {
  type: "object",
  required: ["data", "error", "meta"],
  properties: {
    data: { type: "null" },
    error: {
      type: "object",
      required: ["code", "message"],
      properties: {
        code: { type: "string" },
        message: { type: "string" },
        reason: { type: "string", description: "A stable reason next to the code, where the API gives one (act_as_required, not_in_app_audience)" },
        details: { type: "array", items: { type: "object", required: ["path", "issue"], properties: { path: { type: "string" }, issue: { type: "string" } } } },
      },
    },
    meta: { type: "object", required: ["requestId"], properties: { requestId: { type: "string" } } },
  },
};

function successEnvelope(data: Json, list: boolean): Json {
  const meta: Json = { requestId: { type: "string" } };
  if (list) {
    meta.nextCursor = { type: ["string", "null"] };
    meta.limit = { type: "integer" };
  }
  return {
    type: "object",
    required: ["data", "error", "meta"],
    properties: { data, error: { type: "null" }, meta: { type: "object", required: ["requestId"], properties: meta } },
  };
}

const jsonContent = (schema: Json) => ({ "application/json": { schema } });

/** The person an app acts for, sent with every authenticated request. */
const ACT_AS_HEADER: Json = {
  name: "Meetpad-Act-As",
  in: "header",
  required: true,
  description: "The person the app acts for: their OIDC subject, or the verified email address of their account. The request runs with that person's rights, never with admin rights. The older name LibreCal-Act-As is still accepted.",
  schema: { type: "string", minLength: 1 },
};

/** What authentication can answer on any operation that needs an app secret, by error code. */
const AUTH_ANSWERS: Partial<Record<ApiErrorCode, string>> = {
  validation_failed: "validation_failed (reason act_as_required: no Meetpad-Act-As header)",
  unauthorized: "unauthorized (an unknown, revoked or rotated app secret)",
  forbidden: "forbidden (reason not_in_app_audience: no such active person; without a reason: the app lacks the scope)",
};
const AUTH_CODES = Object.keys(AUTH_ANSWERS) as ApiErrorCode[];
const operationId = (summary: string) =>
  summary
    .toLowerCase()
    .replace(/[^a-z0-9]+(.)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : ""))
    .replace(/^./, (c) => c.toLowerCase());

function buildOperation(tag: string, op: OpenApiOperation, success: number): Json {
  const parameters: Json[] = [...(op.params ? parametersOf("path", op.params) : []), ...(op.query ? parametersOf("query", op.query) : [])];
  if (!op.public) parameters.push(ACT_AS_HEADER);
  if (op.idempotent) {
    parameters.push({
      name: "Idempotency-Key",
      in: "header",
      required: op.idempotent === "required",
      description: "A unique key (at most 255 characters). A retry with the same key and body within 24 hours returns the first answer.",
      schema: { type: "string", minLength: 1, maxLength: 255 },
    });
  }
  const responses: Record<string, Json> = {
    [String(success)]: { description: "Success", content: jsonContent(successEnvelope(schemaOf(op.response, "output"), op.list === true)) },
  };
  const codes = op.public ? op.errors : [...new Set([...op.errors, ...AUTH_CODES])];
  for (const code of codes) {
    const status = String(ERROR_STATUS[code]);
    const existing = responses[status];
    const answer = (!op.public && AUTH_ANSWERS[code]) || code;
    responses[status] = { description: existing ? `${existing.description}, ${answer}` : answer, content: jsonContent(errorEnvelope) };
  }
  const scope = op.scope ? `Requires the \`${op.scope}\` scope.` : "Any scope.";
  return {
    operationId: operationId(op.summary),
    summary: op.summary,
    tags: [tag],
    ...(op.public
      ? { description: "No app secret needed.", security: [] }
      : { description: op.note ? `${scope} ${op.note}` : scope, security: [{ bearerAuth: [] }] }),
    ...(parameters.length > 0 && { parameters }),
    ...(op.body && { requestBody: { required: true, content: jsonContent(schemaOf(op.body, "input")) } }),
    responses,
  };
}

export function buildOpenApi(fragments: OpenApiFragment[], info: { version: string; serverUrl: string }): object {
  const paths: Record<string, Record<string, Json>> = {};
  const tags = new Set<string>();
  for (const fragment of fragments) {
    tags.add(fragment.tag);
    for (const [path, ops] of Object.entries(fragment.paths)) {
      for (const method of METHODS) {
        const op = ops[method];
        if (!op) continue;
        (paths[path] ??= {})[method] = buildOperation(fragment.tag, op, op.status ?? 200);
      }
    }
  }
  return {
    openapi: "3.1.0",
    info: { title: "MeetPad API", version: info.version },
    servers: [{ url: info.serverUrl }],
    tags: [...tags].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description:
            "An app secret, `mp_app_<appId>_<secret>`, shown once when an admin installs the app (secrets issued before 0.21 start with `lc_app_` and still work). Send it with the `Meetpad-Act-As` header naming the person the app acts for. Answers: 400 `act_as_required` without the header; 403 `not_in_app_audience` for an unknown, ambiguous or disabled person; 401 for an unknown, revoked or rotated secret.",
        },
      },
    },
  };
}

/** Problems that would make the document wrong: repeated operation ids, undeclared path parameters, empty responses. */
export function assertValidDocument(doc: object): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const paths = ((doc as { paths?: Record<string, Record<string, Json>> }).paths ?? {}) as Record<string, Record<string, Json>>;
  for (const [path, ops] of Object.entries(paths)) {
    for (const [method, op] of Object.entries(ops)) {
      const where = `${method.toUpperCase()} ${path}`;
      const id = op.operationId as string;
      if (seen.has(id)) problems.push(`duplicate operationId ${id} (${where})`);
      seen.add(id);
      const declared = new Set(((op.parameters as Json[] | undefined) ?? []).filter((p) => p.in === "path").map((p) => p.name));
      for (const match of path.matchAll(/\{([^}]+)\}/g)) {
        if (!declared.has(match[1])) problems.push(`${where}: path parameter ${match[1]} is not declared in params`);
      }
      if (Object.keys((op.responses as object | undefined) ?? {}).length === 0) problems.push(`${where}: no responses`);
    }
  }
  return problems;
}
