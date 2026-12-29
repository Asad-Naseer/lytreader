import type { Dropbox, files } from "dropbox";
import { clearDropboxAuth, DropboxAuthError } from "./dropbox";
import { getBookMimeType, isSupportedBookFilename, type BookFormat } from "./bookFormat";
import {
  CHUNK_SIZE,
  DROPBOX_BOOKS_DIR,
  DROPBOX_DATA_PATH,
  SINGLE_UPLOAD_LIMIT,
  type CloudData,
} from "./syncTypes";

export const isDropboxNotFoundError = (err: unknown): boolean => {
  const e = err as any;
  if (e?.status !== 409) return false;
  const summary: string = e?.error?.error_summary ?? "";
  if (summary.includes("not_found")) return true;
  const inner = e?.error?.error ?? e?.error;
  return (
    inner?.path?.[".tag"] === "not_found" ||
    inner?.path_lookup?.[".tag"] === "not_found"
  );
};

export const isDropboxConflictError = (err: unknown): boolean => {
  const e = err as any;
  if (e?.status !== 409) return false;
  const summary: string = e?.error?.error_summary ?? "";
  if (summary.includes("conflict")) return true;
  const inner = e?.error?.error ?? e?.error;
  return inner?.[".tag"] === "path" && inner?.reason?.[".tag"] === "conflict";
};

export const handleAuthFailureIfAny = (err: unknown): never => {
  const e = err as any;
  if (e instanceof DropboxAuthError) {
    throw e;
  }
  if (e?.status === 401) {
    clearDropboxAuth();
    throw new DropboxAuthError("Dropbox session expired. Please reconnect Dropbox.");
  }
  throw err;
};

export const readDownloadedBlob = (result: any): Blob => {
  if (result.fileBlob instanceof Blob) return result.fileBlob;
  if (result.fileBinary instanceof Blob) return result.fileBinary;
  return new Blob([result.fileBinary]);
};

export const downloadCloudData = async (
  dbx: Dropbox,
): Promise<{ data: CloudData | null; rev: string | null }> => {
  try {
    const res = await dbx.filesDownload({ path: DROPBOX_DATA_PATH });
    const result = res.result as any;
    const blob = readDownloadedBlob(result);
    const text = await blob.text();
    const parsed = JSON.parse(text) as CloudData;
    return { data: parsed, rev: result.rev ?? null };
  } catch (err) {
    if (isDropboxNotFoundError(err)) {
      return { data: null, rev: null };
    }
    return handleAuthFailureIfAny(err);
  }
};

export const listRemoteBooks = async (
  dbx: Dropbox,
): Promise<files.FileMetadataReference[]> => {
  const entries: files.FileMetadataReference[] = [];

  try {
    let res = await dbx.filesListFolder({ path: DROPBOX_BOOKS_DIR });
    for (const entry of res.result.entries) {
      if (entry[".tag"] === "file" && isSupportedBookFilename(entry.name)) {
        entries.push(entry);
      }
    }

    while (res.result.has_more) {
      res = await dbx.filesListFolderContinue({ cursor: res.result.cursor });
      for (const entry of res.result.entries) {
        if (entry[".tag"] === "file" && isSupportedBookFilename(entry.name)) {
          entries.push(entry);
        }
      }
    }
  } catch (err) {
    if (isDropboxNotFoundError(err)) {
      return [];
    }
    return handleAuthFailureIfAny(err);
  }

  return entries;
};

export const deleteRemoteBookBinary = async (
  dbx: Dropbox,
  path: string,
): Promise<boolean> => {
  try {
    await dbx.filesDeleteV2({ path });
    return true;
  } catch (err) {
    if (isDropboxNotFoundError(err)) {
      return false;
    }
    return handleAuthFailureIfAny(err);
  }
};

export const uploadBookBinary = async (
  dbx: Dropbox,
  path: string,
  buffer: ArrayBuffer,
  format: BookFormat = "epub",
) => {
  const blob = new Blob([buffer], { type: getBookMimeType(format) });

  try {
    if (blob.size <= SINGLE_UPLOAD_LIMIT) {
      await dbx.filesUpload({
        path,
        contents: blob,
        mode: { ".tag": "add" },
        autorename: false,
      });
      return;
    }

    // Chunked upload session for books larger than 140 MB
    let offset = 0;
    const firstChunk = blob.slice(0, CHUNK_SIZE);
    const startRes = await dbx.filesUploadSessionStart({
      close: false,
      contents: firstChunk,
    });
    const sessionId = startRes.result.session_id;
    offset += firstChunk.size;

    while (offset + CHUNK_SIZE < blob.size) {
      const chunk = blob.slice(offset, offset + CHUNK_SIZE);
      await dbx.filesUploadSessionAppendV2({
        cursor: { session_id: sessionId, offset },
        close: false,
        contents: chunk,
      });
      offset += chunk.size;
    }

    const lastChunk = blob.slice(offset);
    await dbx.filesUploadSessionFinish({
      cursor: { session_id: sessionId, offset },
      commit: {
        path,
        mode: { ".tag": "add" },
        autorename: false,
      },
      contents: lastChunk,
    });
  } catch (err) {
    if (isDropboxConflictError(err)) {
      // Already uploaded by another device
      return;
    }
    return handleAuthFailureIfAny(err);
  }
};
