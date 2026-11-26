/**
 * Phase 0: Dirty Dozen Security Assertion Suite for DocVault Firestore Rules.
 * Intended to be run against a local Firestore emulator via @firebase/rules-unit-testing
 * when validating security assertions.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  collection: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expected: 'PERMISSION_DENIED';
  description: string;
  payload?: Record<string, unknown>;
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Document Create',
    collection: 'documents',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    description: 'Unauthenticated request must be rejected by master gate.',
    payload: { ownerId: 'anon', title: 'Leak' },
  },
  {
    id: 2,
    name: 'Unverified Email Write',
    collection: 'documents',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    description: 'Token with email_verified: false must be rejected.',
    payload: { ownerId: 'userA', title: 'Spoofed' },
  },
  {
    id: 3,
    name: 'Cross-Tenant Owner Spoof',
    collection: 'documents',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    description: 'User A attempting to create a document claiming ownerId: userB.',
    payload: { ownerId: 'userB', folderId: 'unfiled', title: 'Forged' },
  },
  {
    id: 4,
    name: 'Unscoped Collection List',
    collection: 'documents',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
    description: 'Query without ownerId == request.auth.uid constraint must fail.',
  },
  {
    id: 5,
    name: 'PII User Profile Cross-Read',
    collection: 'users',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
    description: 'User A reading /users/userB must be rejected.',
  },
  {
    id: 6,
    name: 'Shadow Field on Create',
    collection: 'documents',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    description: 'Injecting undeclared key isAdmin: true must fail hasOnly check.',
    payload: { ownerId: 'userA', isAdmin: true },
  },
  {
    id: 7,
    name: 'Shadow Field on Update',
    collection: 'documents',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    description: 'Adding undeclared key during star toggle must fail affectedKeys check.',
    payload: { starred: true, ghostFlag: true },
  },
  {
    id: 8,
    name: 'Immutable Owner Mutation',
    collection: 'documents',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    description: 'Attempting to change ownerId or createdAt after creation.',
    payload: { ownerId: 'userB' },
  },
  {
    id: 9,
    name: 'Client Timestamp Forgery',
    collection: 'folders',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    description: 'Supplying arbitrary createdAt != request.time must fail.',
    payload: { ownerId: 'userA', name: 'Tax', color: '#2563EB', createdAt: '2020-01-01T00:00:00Z' },
  },
  {
    id: 10,
    name: 'Foreign Folder Reference',
    collection: 'documents',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    description: 'Referencing a folderId owned by another user or non-existent.',
    payload: { ownerId: 'userA', folderId: 'folder_belonging_to_userB' },
  },
  {
    id: 11,
    name: 'Invalid Path Document ID',
    collection: 'documents',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    description: 'Document ID containing invalid characters or exceeding 128 chars.',
  },
  {
    id: 12,
    name: 'Oversized Array / Type Poisoning',
    collection: 'documents',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    description: 'Submitting tags with >10 entries or non-string element.',
    payload: { tags: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  },
];
