/** The examples that client developers copy must be requests the server accepts. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CancelBody } from '../invoices/invoice.schema.js';
import { EXAMPLES } from './openapi.js';
import { ApiMemoBody, SaleBody } from './schema.js';

const rules = { sale: SaleBody, cancel: CancelBody, creditMemo: ApiMemoBody };
// eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed file in this repository
const guide = readFileSync(
  fileURLToPath(new URL('../../../../../docs/client-api.md', import.meta.url)),
  'utf8',
);

describe('client API examples', () => {
  for (const [name, rule] of Object.entries(rules)) {
    it(`${name}: valid, and the same in the guide`, () => {
      const example = EXAMPLES[name as keyof typeof EXAMPLES];
      expect(rule.safeParse(example).error).toBeUndefined();
      // The first json block after the marker.
      const after = guide.split(`<!-- example: ${name} -->`)[1]!;
      const block = after.split('```')[1]!;
      expect(JSON.parse(block.slice('json'.length))).toEqual(example);
    });
  }
});
