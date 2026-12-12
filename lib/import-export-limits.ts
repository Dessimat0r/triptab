// The local preview can read a bounded account export, but one selected trip
// is still subject to the smaller server request limit.
export const TRIPTAB_EXPORT_FILE_BYTES = 8 * 1024 * 1024;
export const TRIPTAB_IMPORT_REQUEST_BYTES = 2_000_000;
export const TRIPTAB_IMPORT_PREVIEW_TRIPS = 200;

export function requireImportRequestFits(body: string) {
  if (new TextEncoder().encode(body).byteLength > TRIPTAB_IMPORT_REQUEST_BYTES)
    throw Error('The selected trip is too large to import (2 MB maximum). Choose a smaller trip.');
}
