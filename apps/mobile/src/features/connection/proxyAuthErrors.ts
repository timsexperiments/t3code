// @effect-diagnostics-next-line extendsNativeError:off -- Native fetch reports this failure outside the Effect error channel.
export class ProxySignInRequiredError extends Error {
  constructor() {
    super("Sign in to this environment again.");
  }
}
