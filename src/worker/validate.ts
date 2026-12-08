import { z } from "zod";

const id = z.string().min(1).max(64);
const nullableId = z.string().min(1).max(64).nullable();

export const nameField = z.string().min(1).max(255);

/** Optional share configuration accepted when creating a folder. */
export const folderShareInputSchema = z.object({
  enabled: z.boolean().optional(),
  password: z.string().min(10).max(128).optional(),
  allowDownloads: z.boolean().optional(),
});

export const createProjectSchema = z.object({
  name: nameField,
  description: z.string().max(2000).optional(),
});

export const updateProjectSchema = z
  .object({
    name: nameField.optional(),
    description: z.string().max(2000).nullable().optional(),
  })
  .refine((v) => v.name !== undefined || v.description !== undefined, {
    message: "Nothing to update.",
  });

export const createFolderSchema = z.object({
  name: nameField,
  projectId: nullableId.optional(),
  folderId: nullableId.optional(),
  share: folderShareInputSchema.optional(),
});

export const updateFolderSchema = z
  .object({
    name: nameField.optional(),
    // Presence of these keys (even as null) triggers a move.
    projectId: nullableId.optional(),
    folderId: nullableId.optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined || v.projectId !== undefined || v.folderId !== undefined,
    { message: "Nothing to update." },
  );

export const updateFileSchema = z
  .object({
    name: nameField.optional(),
    title: z.string().min(1).max(255).optional(),
    projectId: nullableId.optional(),
    folderId: nullableId.optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.title !== undefined ||
      v.projectId !== undefined ||
      v.folderId !== undefined,
    { message: "Nothing to update." },
  );

export const intentSchema = z.object({
  uploadId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "Invalid uploadId."),
  name: nameField,
  size: z.number().int().positive().max(5 * 1024 * 1024 * 1024),
  mime: z.string().max(255).optional(),
  projectId: nullableId.optional(),
  folderId: nullableId.optional(),
});

export const partsSchema = z.object({
  partNumbers: z.array(z.number().int().min(1).max(10_000)).min(1).max(200),
});

export const completeSchema = z.object({
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(10_000),
        etag: z.string().min(1).max(512),
      }),
    )
    .min(1)
    .optional(),
  durationMs: z.number().int().positive().max(24 * 60 * 60 * 1000).nullable().optional(),
});

export const authorizeDownloadsSchema = z
  .object({
    fileIds: z.array(id).max(2000).optional(),
    folderId: nullableId.optional(),
    projectId: nullableId.optional(),
  })
  .refine(
    (v) => v.fileIds !== undefined || v.folderId !== undefined || v.projectId !== undefined,
    { message: "Specify files, a folder or a project." },
  );

export const restoreSchema = z.object({
  type: z.enum(["file", "folder", "project"]),
  id,
});

export const bootstrapSchema = z.object({
  // Login identity (user-facing). Same rules as Better Auth's Username
  // plugin: 3-30 chars, alphanumeric/underscore/dot, stored normalized.
  username: z
    .string()
    .min(3)
    .max(30)
    .regex(/^[a-zA-Z0-9_.]+$/),
  email: z.email().max(254),
  password: z.string().min(10).max(128),
  name: z.string().min(1).max(100).optional(),
});

// ---------------------------------------------------------------------------
// Folder sharing (Phase B)
// ---------------------------------------------------------------------------

export const shareSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    allowDownloads: z.boolean().optional(),
  })
  .refine((v) => v.enabled !== undefined || v.allowDownloads !== undefined, {
    message: "Nothing to update.",
  });

export const sharePasswordSchema = z.object({
  // null removes password protection entirely.
  password: z.string().min(10).max(128).nullable(),
});

export const unlockSchema = z.object({
  password: z.string().min(1).max(128),
});

export const sharePlaybackSchema = z.object({ fileId: id });

// ---------------------------------------------------------------------------
// Folder cover art
// ---------------------------------------------------------------------------

/** Presign request: the browser names the image type it is about to PUT. */
export const artworkUploadSchema = z.object({
  mime: z.string().min(1).max(255),
});

/**
 * Confirm request: the byte count the browser actually uploaded. The server
 * HEADs the object and fails closed when it is missing or a different size.
 */
export const artworkConfirmSchema = z.object({
  size: z.number().int().positive(),
});

export const shareAuthorizeSchema = z
  .object({
    fileIds: z.array(id).max(2000).optional(),
    folderId: nullableId.optional(),
  })
  .refine((v) => v.fileIds !== undefined || v.folderId !== undefined, {
    message: "Specify files or a folder.",
  });
