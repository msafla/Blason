export const BODY_LIMIT_BYTES = 256 * 1024;
export const UPLOAD_LIMIT_BYTES = 5 * 1024 * 1024;
export const PAGE_SIZE_MAX = 100;
export const DEFAULT_PAGE_SIZE = 50;
export const PREVIEW_TTL_MS = 15 * 60 * 1000;
export const IMPORT_TTL_MS = 30 * 60 * 1000;
export const IMPORT_MAX_ROWS = 2_000;
export const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_PENDING_PROPOSALS = 20;
export const MAX_BATCH_ITEMS = 50;
export const MAX_CODE_CHARS = 40_000;
/** Approving an AI proposal asks for the local code again after this delay. */
export const CODE_CONFIRM_TTL_MS = 15 * 60 * 1000;
export const LOCAL_CODE_MIN_LENGTH = 10;
/** Alerts for one destination above this count are merged into one message. */
export const GROUP_ABOVE = 5;
/** An acknowledgement silences the repeats of an expired key for at most this long. */
export const ACK_MAX_DAYS = 14;
