# DocVault Security Specification (Phase 0)

## 1. Data Invariants
1. **Identity Ownership**: Every `VaultFolder` and `VaultDocument` must have `ownerId == request.auth.uid`, and `request.auth.token.email_verified == true` is required for all writes.
2. **PII Isolation**: `/users/{userId}` documents contain user email addresses and must never be readable (`get` or `list`) or writable by any other user. `list` on `/users` is completely forbidden.
3. **Immutability**: `ownerId`, `uid`, and `createdAt` can never be changed after document creation.
4. **Temporal Integrity**: `createdAt` (on create) and `updatedAt` (on create and update) must equal `request.time`.
5. **Relational Integrity**: When a `VaultDocument` specifies a `folderId` other than `"unfiled"`, that folder must exist in `/folders/{folderId}` and belong to `request.auth.uid`.
6. **Volumetric Boundaries**: All strings, IDs, and arrays are strictly bounded (`title <= 160`, `summary <= 4000`, `extractedText <= 60000`, `tags.size() <= 10`, `keyFacts.size() <= 12`, `actionItems.size() <= 15`) to prevent Denial-of-Wallet attacks.
7. **Strict Key Allowlists**: Every `create` checks `hasAll` + `hasOnly` and every `update` branch checks `affectedKeys().hasOnly(...)` so shadow fields are always rejected.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Read/Write**: Attempt to `get` or `create` `/documents/doc_1` without `request.auth`. -> `PERMISSION_DENIED`.
2. **Unverified Email Spoof**: Authenticated token with `email_verified: false` attempts to `create` a document. -> `PERMISSION_DENIED`.
3. **Cross-Tenant Ownership Spoof**: User A (`uid: "userA"`) creates a `VaultDocument` with `ownerId: "userB"`. -> `PERMISSION_DENIED`.
4. **Cross-Tenant List Scraping**: User A runs an unfiltered `list` query on `/documents` without `where("ownerId", "==", "userA")`. -> `PERMISSION_DENIED`.
5. **PII Cross-User Read**: User A attempts `get` on `/users/userB` or `list` on `/users`. -> `PERMISSION_DENIED`.
6. **Shadow Field Injection on Create**: User A creates `/documents/doc_1` with an extra ghost key `isAdmin: true`. -> `PERMISSION_DENIED`.
7. **Shadow Field Injection on Update**: User A updates `/documents/doc_1` adding `ghostFlag: true` alongside `starred: true`. -> `PERMISSION_DENIED`.
8. **Immutable Field Mutation**: User A updates `/documents/doc_1` changing `ownerId` or `createdAt`. -> `PERMISSION_DENIED`.
9. **Client Timestamp Forgery**: User A creates `/documents/doc_1` with a hardcoded past `createdAt` instead of `request.time`. -> `PERMISSION_DENIED`.
10. **Orphan / Foreign Folder Reference**: User A creates `/documents/doc_1` with `folderId: "folder_owned_by_B"` or non-existent folder. -> `PERMISSION_DENIED`.
11. **Path ID Poisoning**: User A attempts `create` at `/documents/invalid id with spaces & 200 chars...`. -> `PERMISSION_DENIED`.
12. **Array & String Exhaustion**: User A submits `tags` with 11 items or `title` with 500 characters or `tags[0]` as an integer. -> `PERMISSION_DENIED`.
