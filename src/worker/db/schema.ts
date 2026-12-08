import { relations, sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

// ---------------------------------------------------------------------------
// Better Auth core tables (generated with `npx auth@latest generate
// --adapter drizzle --dialect sqlite`). Do not edit by hand — regenerate and
// reconcile if the Better Auth version changes.
// ---------------------------------------------------------------------------

export const user = sqliteTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    // Login name from the Better Auth Username plugin (internal email is
    // never used for sign-in and never exposed publicly).
    username: text("username"),
    emailVerified: integer("email_verified", { mode: "boolean" })
      .default(false)
      .notNull(),
    image: text("image"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [uniqueIndex("user_username_idx").on(table.username)],
);

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", {
      mode: "timestamp_ms",
    }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", {
      mode: "timestamp_ms",
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

// ---------------------------------------------------------------------------
// Application tables
// ---------------------------------------------------------------------------

/**
 * A personal workspace project. Projects and folders are distinguishable
 * entities; files may live at the workspace root, in a project root, or in a
 * (possibly nested) folder.
 */
export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("projects_owner_deleted_idx").on(table.ownerId, table.deletedAt),
    index("projects_updated_idx").on(table.ownerId, table.updatedAt),
  ],
);

/**
 * Nested folders. `projectId` is denormalized (always matches the project of
 * `parent_id`) so project-scoped queries never need recursive walks.
 * `parent_id IS NULL` with a `project_id` means the project root; with no
 * `project_id` it would mean workspace root — workspace root is implicit and
 * never stored as a row.
 */
export const folders = sqliteTable(
  "folders",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    parentId: text("parent_id").references(
      (): AnySQLiteColumn => folders.id,
      { onDelete: "cascade" },
    ),
    name: text("name").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    /**
     * One stable object key for the folder/playlist cover art (NULL = none).
     * Only the provider-neutral key is stored — the bytes live in whichever
     * storage provider `STORAGE_PROVIDER` selects, at a deterministic path
     * (`users/<owner>/artwork/<folder>`), so replaces overwrite in place.
     */
    artworkKey: text("artwork_key"),
  },
  (table) => [
    index("folders_container_idx").on(
      table.ownerId,
      table.projectId,
      table.parentId,
      table.deletedAt,
    ),
    index("folders_updated_idx").on(table.ownerId, table.updatedAt),
  ],
);

/** Files reference D1 only for metadata; binaries live in R2 (`objectKey`). */
export const files = sqliteTable(
  "files",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Client-generated upload intent id; UNIQUE makes completion idempotent. */
    uploadId: text("upload_id"),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    folderId: text("folder_id").references(() => folders.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    /** Editable display title; defaults to the file name. */
    title: text("title").notNull(),
    objectKey: text("object_key").notNull().unique(),
    size: integer("size").notNull(),
    mime: text("mime").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("files_upload_id_idx").on(table.uploadId),
    index("files_container_idx").on(
      table.ownerId,
      table.projectId,
      table.folderId,
      table.deletedAt,
    ),
    index("files_updated_idx").on(table.ownerId, table.updatedAt),
    index("files_name_idx").on(table.ownerId, table.name),
    index("files_deleted_idx").on(table.ownerId, table.deletedAt),
  ],
);

/**
 * Extra per-file metadata (duration for audio, etc.). Kept separate from
 * `files` so future metadata history can evolve without touching the core
 * file row.
 */
export const fileMetadata = sqliteTable("file_metadata", {
  fileId: text("file_id")
    .primaryKey()
    .references(() => files.id, { onDelete: "cascade" }),
  durationMs: integer("duration_ms"),
  extraJson: text("extra_json"),
});

/**
 * Persistent upload intents. Created before bytes hit R2; the expected size is
 * reserved against the storage quota until the intent completes, aborts or
 * expires. This is what makes upload completion idempotent and prevents quota
 * races.
 */
export const uploadIntents = sqliteTable(
  "upload_intents",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    objectKey: text("object_key").notNull(),
    fileName: text("file_name").notNull(),
    mime: text("mime").notNull(),
    expectedSize: integer("expected_size").notNull(),
    reservedBytes: integer("reserved_bytes").notNull(),
    projectId: text("project_id"),
    folderId: text("folder_id"),
    mode: text("mode", { enum: ["single", "multipart"] }).notNull(),
    multipartId: text("multipart_id"),
    status: text("status", {
      enum: ["pending", "completed", "aborted"],
    }).notNull(),
    fileId: text("file_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("upload_intents_owner_status_idx").on(
      table.ownerId,
      table.status,
      table.expiresAt,
    ),
    index("upload_intents_expiry_idx").on(table.status, table.expiresAt),
  ],
);

/**
 * Folder share settings. One row per shared folder. `tokenHash` stores only
 * the SHA-256 of the raw share token (returned exactly once at generation);
 * NULL means no active link (not yet issued, or revoked). `tokenEncrypted`
 * is the owner-recoverable AES-256-GCM copy of the same token (never sent
 * to public callers); NULL for rows minted before recovery existed.
 */
export const folderShares = sqliteTable(
  "folder_shares",
  {
    id: text("id").primaryKey(),
    folderId: text("folder_id")
      .notNull()
      .references(() => folders.id, { onDelete: "cascade" }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash"),
    tokenEncrypted: text("token_encrypted"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    passwordHash: text("password_hash"),
    passwordUpdatedAt: integer("password_updated_at", {
      mode: "timestamp_ms",
    }),
    allowDownloads: integer("allow_downloads", { mode: "boolean" })
      .notNull()
      .default(false),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("folder_shares_folder_idx").on(table.folderId),
    uniqueIndex("folder_shares_token_idx").on(table.tokenHash),
  ],
);

/**
 * Password-unlocked visitor grants. The cookie carries an opaque random
 * token; only its SHA-256 is stored. Scoped to a single share so password
 * changes and revocation can invalidate every grant at once.
 */
export const shareSessions = sqliteTable(
  "share_sessions",
  {
    id: text("id").primaryKey(),
    shareId: text("share_id")
      .notNull()
      .references(() => folderShares.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    unlockedAt: integer("unlocked_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("share_sessions_token_idx").on(table.tokenHash),
    index("share_sessions_share_idx").on(table.shareId, table.expiresAt),
    index("share_sessions_expiry_idx").on(table.expiresAt),
  ],
);

/**
 * Durable attempt counters (owner sign-in, share unlock). Keys embed an
 * HMAC of the client IP so raw addresses are never stored.
 */
export const rateLimits = sqliteTable(
  "rate_limits",
  {
    key: text("key").primaryKey(),
    windowStart: integer("window_start").notNull(),
    count: integer("count").notNull(),
  },
  (table) => [index("rate_limits_window_idx").on(table.windowStart)],
);

// ---------------------------------------------------------------------------
// Relations (used by drizzle `with` queries where helpful)
// ---------------------------------------------------------------------------

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  projects: many(projects),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const projectRelations = relations(projects, ({ one, many }) => ({
  owner: one(user, {
    fields: [projects.ownerId],
    references: [user.id],
  }),
  folders: many(folders),
  files: many(files),
}));

export const folderRelations = relations(folders, ({ one, many }) => ({
  project: one(projects, {
    fields: [folders.projectId],
    references: [projects.id],
  }),
  parent: one(folders, {
    fields: [folders.parentId],
    references: [folders.id],
    relationName: "folderTree",
  }),
  children: many(folders, { relationName: "folderTree" }),
  files: many(files),
}));

export const fileRelations = relations(files, ({ one }) => ({
  project: one(projects, {
    fields: [files.projectId],
    references: [projects.id],
  }),
  folder: one(folders, {
    fields: [files.folderId],
    references: [folders.id],
  }),
  metadata: one(fileMetadata, {
    fields: [files.id],
    references: [fileMetadata.fileId],
  }),
}));

export const schema = {
  user,
  session,
  account,
  verification,
  projects,
  folders,
  files,
  fileMetadata,
  uploadIntents,
  folderShares,
  shareSessions,
  rateLimits,
};
