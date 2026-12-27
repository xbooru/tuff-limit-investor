/**
 * Attachment ingestion policy.
 *
 * Local files belong to the user: Lava does not scan or block attachments
 * while they are added to the local vault. Content moderation belongs to the
 * future sharing/publication boundary, not to local ingestion.
 */

/** Message from the old fail-closed gate; kept for compatibility, no longer shown for local adds. */
export const ATTACHMENT_VERIFICATION_UNAVAILABLE_MESSAGE =
  'Не удалось проверить файл — добавление временно недоступно';

/**
 * Single policy check for every path that adds a local attachment. Returns a
 * refusal message only when ingestion is deliberately blocked; null means the
 * asset is allowed. Local photo/video/file adds are allowed again; moderation
 * is deferred to the future sharing gate and must not scan local vault files.
 */
export function attachmentIngestBlockedMessage(): string | null {
  return null;
}

/** Kept for the future moderation gate; local attachment ingestion does not throw it. */
export class AttachmentVerificationUnavailableError extends Error {
  constructor(message: string = ATTACHMENT_VERIFICATION_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'AttachmentVerificationUnavailableError';
  }
}
