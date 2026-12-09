import { InvalidIdentifierError } from "../ast/errors.js";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function assertIdentifier(name: string, what: string): void {
  if (!IDENTIFIER.test(name)) {
    throw new InvalidIdentifierError(`Invalid ${what} ${JSON.stringify(name)}: must match ${IDENTIFIER.source}`);
  }
}
