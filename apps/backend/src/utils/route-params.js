// decodeURIComponent throws a URIError on malformed percent-encoding (e.g. "%ZZ").
// Route parsers call it directly on path segments taken straight from the client,
// so a client typo turns into an uncaught exception that the top-level handler
// reports as a 500 — the request is malformed input, not a server fault, and
// should be a 400. RouteDecodeError carries a statusCode the top-level handler
// can read instead of defaulting every uncaught error to 500.
export class RouteDecodeError extends Error {
  constructor(message = "Malformed request path") {
    super(message);
    this.name = "RouteDecodeError";
    this.statusCode = 400;
  }
}

export function decodeRouteParam(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new RouteDecodeError();
  }
}
