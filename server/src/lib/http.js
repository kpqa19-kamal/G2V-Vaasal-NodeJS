"use strict";
/* Vaasal — HTTP errors and request validation with the same JSON shapes as the FastAPI backend:
     HTTPException       -> { "detail": "message" }            (any status)
     validation failure  -> 422 { "detail": first message, "errors": { field: message } }
   The front-end (js/api.js) reads `detail` and `errors`. */
class HttpError extends Error {
  constructor(status, detail, headers) {
    super(typeof detail === "string" ? detail : "Error");
    this.status = status;
    this.detail = detail;
    this.headers = headers || null;
  }
}
const fail = (status, detail, headers) => { throw new HttpError(status, detail, headers); };

class ValidationError extends Error {
  constructor(errors) {
    const first = Object.values(errors)[0];
    super(first || "Invalid request");
    this.status = 422;
    this.errors = errors;
  }
}
// a field validator signals a bad value with ValueError (message = what the user sees)
class ValueError extends Error {}

/* Schema: { field: spec } where spec = { type, required, default, nullable, check(v) }
   type: "str" | "int" | "float" | "bool" | "list" | "dict" | "any". Mirrors pydantic's lax coercion. */
const S = {
  str: (o) => Object.assign({ type: "str" }, o),
  int: (o) => Object.assign({ type: "int" }, o),
  float: (o) => Object.assign({ type: "float" }, o),
  bool: (o) => Object.assign({ type: "bool" }, o),
  list: (o) => Object.assign({ type: "list" }, o),
  dict: (o) => Object.assign({ type: "dict" }, o),
  any: (o) => Object.assign({ type: "any" }, o),
};

function coerce(type, v) {
  switch (type) {
    case "str":
      if (typeof v === "string") return v;
      if (typeof v === "number" || typeof v === "boolean") return String(v);
      throw new ValueError("Input should be a valid string");
    case "int": {
      if (typeof v === "boolean") return v ? 1 : 0;
      const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
      if (typeof n === "number" && Number.isFinite(n) && Number.isInteger(n)) return n;
      throw new ValueError("Input should be a valid integer");
    }
    case "float": {
      const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
      if (typeof n === "number" && Number.isFinite(n)) return n;
      throw new ValueError("Input should be a valid number");
    }
    case "bool":
      if (typeof v === "boolean") return v;
      if (v === 1 || v === 0) return !!v;
      if (typeof v === "string" && ["true", "1", "yes", "on"].includes(v.toLowerCase())) return true;
      if (typeof v === "string" && ["false", "0", "no", "off"].includes(v.toLowerCase())) return false;
      throw new ValueError("Input should be a valid boolean");
    case "list":
      if (Array.isArray(v)) return v;
      throw new ValueError("Input should be a valid list");
    case "dict":
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
      throw new ValueError("Input should be a valid dictionary");
    default:
      return v;
  }
}

// Validate `body` against `schema`; returns a new object with defaults applied. Unknown keys are ignored.
function parse(schema, body) {
  body = body && typeof body === "object" ? body : {};
  const out = {}, errors = {};
  for (const [k, spec] of Object.entries(schema)) {
    let v = body[k];
    try {
      if (v === undefined) {
        if (spec.required) throw new ValueError("Field required");
        v = typeof spec.default === "function" ? spec.default() : (spec.default === undefined ? null : spec.default);
        out[k] = v;
        continue;
      }
      if (v === null) {
        if (!spec.nullable && spec.default !== null) throw new ValueError(`Input should be a valid ${({ str: "string", int: "integer", float: "number", bool: "boolean", list: "list", dict: "dictionary" })[spec.type] || "value"}`);
        out[k] = null;
        continue;
      }
      v = coerce(spec.type, v);
      if (spec.items && Array.isArray(v)) v = v.map((x) => coerce(spec.items, x));
      if (spec.check) v = spec.check(v);
      out[k] = v;
    } catch (e) {
      if (e instanceof ValueError || e instanceof HttpError) errors[k] = e.message;
      else throw e;
    }
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  out.__set = new Set(Object.keys(body).filter((k) => k in schema));     // like pydantic's model_fields_set
  return out;
}

// Express helpers ---------------------------------------------------------
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).then((out) => {
  if (res.headersSent || out === undefined) return;
  res.json(out);
}).catch(next);

function errorHandler(err, req, res, _next) {
  if (err instanceof ValidationError) return res.status(422).json({ detail: err.message, errors: err.errors });
  if (err instanceof HttpError) {
    if (err.headers) res.set(err.headers);
    return res.status(err.status).json({ detail: err.detail });
  }
  if (err && err.type === "entity.parse.failed") return res.status(422).json({ detail: "Invalid JSON body", errors: {} });
  if (err && err.type === "entity.too.large") return res.status(413).json({ detail: "Request is too large" });
  console.error("[error]", req.method, req.originalUrl, err && err.stack || err);
  return res.status(500).json({ detail: "Internal Server Error" });
}

module.exports = { HttpError, fail, ValidationError, ValueError, S, parse, wrap, errorHandler };
