const MAX_CAUSE_DEPTH = 5;

/** Chuỗi hoá error kèm chuỗi cause (giới hạn độ sâu để chịu được cause tròn). */
function describeError(error: unknown, depth = 0): string {
  if (depth >= MAX_CAUSE_DEPTH) {
    return "…";
  }
  if (error instanceof Error) {
    if (error.cause === undefined) {
      return error.message;
    }
    return `${error.message}; caused by ${describeError(error.cause, depth + 1)}`;
  }
  return String(error);
}

/** Log lỗi hệ thống/dịch vụ ngoài ra stderr: ai-backend [scope] message[: error]. */
export function logError(scope: string, message: string, error?: unknown): void {
  if (error === undefined) {
    console.error(`ai-backend [${scope}] ${message}`);
    return;
  }
  console.error(`ai-backend [${scope}] ${message}: ${describeError(error)}`);
}
