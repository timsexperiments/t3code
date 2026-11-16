export class ProxySignInRequiredError extends Error {
  constructor() {
    super("Sign in to this environment again.");
  }
}
