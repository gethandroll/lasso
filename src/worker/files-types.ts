import type { Attachment } from '../shared/records';

/** A run of a file's bytes. */
export type Part = { offset: number; length: number };

/** Where attachments are kept. `put` refuses a type outside FILE_TYPES or a size over FILE_MAX_BYTES with a Refused. */
export interface Files {
  put(key: string, bytes: ArrayBuffer, type: string, name?: string): Promise<Attachment>;
  /** A file's size in bytes, or null when none is kept under the key. */
  size(key: string): Promise<number | null>;
  /** A file, or the one `part` of it. */
  get(key: string, part?: Part): Promise<{ bytes: ReadableStream | ArrayBuffer; type: string } | null>;
}
