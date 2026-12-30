import { v2 as cloudinary } from "cloudinary";
import { and, eq, inArray } from "drizzle-orm";
import pLimit from "p-limit";
import { db } from "../../db";
import { importImagesTable } from "../../db/schema/importer";
import { logger } from "../../lib/logger";

let configured = false;

const ensureCloudinaryConfigured = () => {
  if (configured) return;
  cloudinary.config({
    cloud_name: Bun.env.CLOUDINARY_CLOUD_NAME,
    api_key: Bun.env.CLOUDINARY_API_KEY,
    api_secret: Bun.env.CLOUDINARY_API_SECRET,
  });
  configured = true;
};

export const isCloudinaryConfigured = () =>
  Boolean(
    Bun.env.CLOUDINARY_CLOUD_NAME &&
      Bun.env.CLOUDINARY_API_KEY &&
      Bun.env.CLOUDINARY_API_SECRET,
  );

export const syncSingleImage = async (
  sourceKey: string,
  sourceUrl: string,
  folderSuffix = "products",
): Promise<string | null> => {
  const cleanUrl = sourceUrl.trim();
  if (!cleanUrl) return null;

  const [existing] = await db
    .select()
    .from(importImagesTable)
    .where(
      and(
        eq(importImagesTable.sourceKey, sourceKey),
        eq(importImagesTable.sourceUrl, cleanUrl),
      ),
    )
    .limit(1);

  if (existing?.status === "uploaded" && existing.cloudinaryUrl) {
    return existing.cloudinaryUrl;
  }

  if (!isCloudinaryConfigured()) {
    // Keep local development usable without Cloudinary credentials.
    return cleanUrl;
  }

  ensureCloudinaryConfigured();
  const attempts = (existing?.attempts ?? 0) + 1;

  try {
    const uploaded = await cloudinary.uploader.upload(cleanUrl, {
      folder: `imported/${sourceKey}/${folderSuffix}`,
      resource_type: "image",
      unique_filename: true,
    });

    await db
      .insert(importImagesTable)
      .values({
        sourceKey,
        sourceUrl: cleanUrl,
        cloudinaryUrl: uploaded.secure_url,
        cloudinaryPublicId: uploaded.public_id,
        status: "uploaded",
        attempts,
        lastError: null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [importImagesTable.sourceKey, importImagesTable.sourceUrl],
        set: {
          cloudinaryUrl: uploaded.secure_url,
          cloudinaryPublicId: uploaded.public_id,
          status: "uploaded",
          attempts,
          lastError: null,
          updatedAt: new Date(),
        },
      });

    return uploaded.secure_url;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(
      { sourceKey, sourceUrl: cleanUrl, err: message },
      "importer_image_upload_failed",
    );

    await db
      .insert(importImagesTable)
      .values({
        sourceKey,
        sourceUrl: cleanUrl,
        status: "failed",
        attempts,
        lastError: message,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [importImagesTable.sourceKey, importImagesTable.sourceUrl],
        set: {
          status: "failed",
          attempts,
          lastError: message,
          updatedAt: new Date(),
        },
      });

    return null;
  }
};

export const syncImagesBatch = async (
  sourceKey: string,
  sourceUrls: string[],
  folderSuffix = "products",
  concurrency = 3,
): Promise<string[]> => {
  const uniqueUrls = [...new Set(sourceUrls.map((url) => url.trim()).filter(Boolean))];
  if (uniqueUrls.length === 0) return [];

  const cached = await db
    .select()
    .from(importImagesTable)
    .where(
      and(
        eq(importImagesTable.sourceKey, sourceKey),
        inArray(importImagesTable.sourceUrl, uniqueUrls),
        eq(importImagesTable.status, "uploaded"),
      ),
    );

  const urlMap = new Map<string, string>();
  for (const row of cached) {
    if (row.cloudinaryUrl) urlMap.set(row.sourceUrl, row.cloudinaryUrl);
  }

  const missing = uniqueUrls.filter((url) => !urlMap.has(url));
  if (missing.length > 0) {
    const limit = pLimit(Math.max(1, concurrency));
    await Promise.all(
      missing.map((url) =>
        limit(async () => {
          const uploadedUrl = await syncSingleImage(sourceKey, url, folderSuffix);
          if (uploadedUrl) urlMap.set(url, uploadedUrl);
        }),
      ),
    );
  }

  return uniqueUrls
    .map((url) => urlMap.get(url))
    .filter((url): url is string => Boolean(url));
};
