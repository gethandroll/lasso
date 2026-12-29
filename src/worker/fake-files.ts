import { FILE_MAX_BYTES, FILE_TYPES, type Attachment } from '../shared/records';
import type { Files } from './files-types';
import { Refused } from './store/types';

/** Throws a Refused for a file Lasso does not keep. Every Files implementation calls it first. */
export function checkFile(bytes: ArrayBuffer, type: string) {
  if (!(FILE_TYPES as readonly string[]).includes(type)) throw new Refused(`type ${type} is not kept; one of ${FILE_TYPES.join(', ')}`);
  if (bytes.byteLength > FILE_MAX_BYTES) throw new Refused(`over ${FILE_MAX_BYTES} bytes`);
}

/** Attachments in memory, for rows built before the R2 bucket's. */
export class FakeFiles implements Files {
  private readonly kept = new Map<string, { bytes: ArrayBuffer; type: string }>();
  async put(key: string, bytes: ArrayBuffer, type: string, name = key.split('/').at(-1)!): Promise<Attachment> {
    checkFile(bytes, type);
    this.kept.set(key, { bytes, type });
    return { name, type, key };
  }
  async size(key: string) {
    return this.kept.get(key)?.bytes.byteLength ?? null;
  }
  async get(key: string) {
    return this.kept.get(key) ?? null;
  }
}
