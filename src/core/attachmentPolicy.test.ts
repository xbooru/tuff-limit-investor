import { describe, expect, it } from 'vitest';
import { attachmentIngestBlockedMessage } from './attachmentPolicy';

describe('attachment ingest gate', () => {
  it('allows local photo, video and file attachments again', () => {
    expect(attachmentIngestBlockedMessage()).toBeNull();
  });
});
