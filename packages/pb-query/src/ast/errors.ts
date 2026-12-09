export class PbQueryError extends Error {
  override name = "PbQueryError";
}

export class NoRowsError extends PbQueryError {
  override name = "NoRowsError";
}

export class TooManyRowsError extends PbQueryError {
  override name = "TooManyRowsError";
}

export class UnsafeWriteError extends PbQueryError {
  override name = "UnsafeWriteError";
}

export class InvalidIdentifierError extends PbQueryError {
  override name = "InvalidIdentifierError";
}
