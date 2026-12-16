import type { GmailReviewItem } from './gmail-read';

/** Review mail exists only until the local web process restarts or the next scan replaces it. */
let current: GmailReviewItem[] = [];

export const setGmailReviewItems = (items: GmailReviewItem[]): void => { current = items; };
export const gmailReviewItems = (): readonly GmailReviewItem[] => current;
/** Disconnecting must also forget every transient piece of mail content. */
export const clearGmailReviewItems = (): void => { current = []; };
