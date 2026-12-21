interface AuthRecord {
  newVerificationToken(): string;
  newPasswordResetToken(): string;
  newEmailChangeToken(email: string): string;
}
interface App {
  findAuthRecordByEmail(collection: string, email: string): AuthRecord;
}

/** The token PocketBase would mail for a confirmation, so that a spec can confirm without reading mail. */
export function confirmationToken(app: App, kind: string, collection: string, email: string, newEmail: string): string {
  const record = app.findAuthRecordByEmail(collection, email);
  switch (kind) {
    case "verification":
      return record.newVerificationToken();
    case "password-reset":
      return record.newPasswordResetToken();
    case "email-change":
      return record.newEmailChangeToken(newEmail);
    default:
      throw new Error(`unknown confirmation ${kind}`);
  }
}
