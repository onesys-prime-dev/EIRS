/**
 * The description of /v1 that client developers read (OpenAPI 3.1), written by hand. A test
 * checks that every /v1 route is here.
 */
import { DISCOUNT_CATEGORIES, TAX_TYPES } from '@eirs/shared';
import { MEMO_REASONS } from '../memos/memo.schema.js';

const str = (description?: string) => ({ type: 'string', ...(description && { description }) });
const money = str('Decimal string with up to 2 decimals, e.g. "1120.00"');
const quantity = str('Decimal string with up to 4 decimals');
const uuid = { type: 'string', format: 'uuid' };
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object) => ({ 'application/json': { schema } });
const body = (name: string, example: object) => ({
  required: true,
  content: { 'application/json': { schema: ref(name), example } },
});
const ok = (description: string, schema?: object) => ({
  description,
  ...(schema && { content: json(schema) }),
});
const errors = {
  '401': ok('API_KEY_INVALID', ref('Error')),
  '403': ok('ACTION_NOT_ALLOWED', ref('Error')),
  '429': ok('RATE_LIMITED, with a Retry-After header in seconds', ref('Error')),
};
const invalid = { '422': ok('VALIDATION_FAILED', ref('Error')) };
const tooLarge = { '413': ok('VALIDATION_FAILED: the request is too large', ref('Error')) };

/** Made-up sales that the server accepts; a test checks them against the request rules. */
export const EXAMPLES = {
  sale: {
    posReference: 'POS1-000123',
    soldAt: '2026-12-16T14:30:00+08:00',
    lines: [{ productCode: 'COF-1', qty: '2' }],
    expectedTotals: { totalAmountDue: '224.00', vatAmount: '24.00', vatableSales: '200.00' },
  },
  cancel: { reason: 'The customer left before paying' },
  creditMemo: {
    posReference: 'POS1-R-000045',
    reasonCode: 'RETURN',
    reason: 'One bag returned unopened',
    lines: [{ lineNo: 1, qty: '1' }],
  },
};
const idParam = { name: 'id', in: 'path', required: true, schema: uuid };
const queryParam = (name: string) => ({
  name,
  in: 'query',
  required: true,
  schema: { type: 'string' },
});

export function openApi(version: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'EIRS client API',
      version,
      description:
        'For a POS or accounting system. Send the API key as "Authorization: Bearer <key>". ' +
        'The key decides the company, the branch and whether it is a test or a live key. ' +
        'posReference makes a request safe to repeat: the same reference with the same content ' +
        'returns the invoice already issued; with other content it is refused.',
    },
    security: [{ apiKey: [] }],
    paths: {
      '/v1/invoices': {
        post: {
          summary: 'Issue an invoice for a sale (action invoice.issue)',
          requestBody: body('Sale', EXAMPLES.sale),
          responses: {
            '201': ok('Issued', ref('Invoice')),
            '200': ok('This posReference was already issued', ref('Invoice')),
            '409': ok(
              'DUPLICATE_REFERENCE_CONFLICT, SERIES_NOT_SET, SERIES_EXHAUSTED or COMPANY_READ_ONLY',
              ref('Error'),
            ),
            '422': ok('VALIDATION_FAILED, TOTALS_MISMATCH or UNKNOWN_PRODUCT', ref('Error')),
            ...tooLarge,
            ...errors,
          },
        },
        get: {
          summary: 'Find an invoice by your reference (action invoice.read)',
          parameters: [queryParam('posReference')],
          responses: {
            '200': ok('The invoice', ref('Invoice')),
            '404': ok('NOT_FOUND'),
            ...invalid,
            ...errors,
          },
        },
      },
      '/v1/invoices/{id}': {
        get: {
          summary: 'Read an invoice (action invoice.read)',
          parameters: [idParam],
          responses: {
            '200': ok('The invoice', ref('Invoice')),
            '404': ok('NOT_FOUND'),
            ...invalid,
            ...errors,
          },
        },
      },
      '/v1/invoices/{id}/pdf': {
        get: {
          summary:
            'Download the invoice PDF (action invoice.pdf). Copies after the first say REPRINT.',
          parameters: [idParam],
          responses: {
            '200': {
              description: 'The PDF',
              content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
            },
            '404': ok('NOT_FOUND'),
            ...invalid,
            ...errors,
          },
        },
      },
      '/v1/invoices/{id}/cancel': {
        post: {
          summary: 'Cancel an invoice not yet sent to BIR (action invoice.cancel)',
          parameters: [idParam],
          requestBody: body('Cancel', EXAMPLES.cancel),
          responses: {
            '200': ok('Cancelled', ref('Invoice')),
            '409': ok(
              'CANCEL_NOT_ALLOWED, DOCUMENT_ALREADY_CANCELLED or COMPANY_READ_ONLY',
              ref('Error'),
            ),
            ...invalid,
            ...errors,
          },
        },
      },
      '/v1/invoices/{id}/memos': {
        post: {
          summary: 'Credit memo for returned goods or a lower price (action memo.issue)',
          parameters: [idParam],
          requestBody: body('CreditMemo', EXAMPLES.creditMemo),
          responses: {
            '201': ok('Issued', ref('Memo')),
            '200': ok('This posReference was already issued', ref('Memo')),
            '409': ok('DUPLICATE_REFERENCE_CONFLICT, CONFLICT or COMPANY_READ_ONLY', ref('Error')),
            '422': ok('VALIDATION_FAILED or TOTALS_MISMATCH', ref('Error')),
            ...tooLarge,
            ...errors,
          },
        },
      },
      '/v1/products': {
        get: {
          summary: 'Look up a product by its code (action product.read)',
          parameters: [queryParam('code')],
          responses: {
            '200': ok('The product', ref('Product')),
            '404': ok('NOT_FOUND'),
            ...invalid,
            ...errors,
          },
        },
      },
      '/v1/status': {
        get: {
          summary: 'Check the key and the system (any valid key)',
          responses: { '200': ok('Status', ref('Status')), ...errors },
        },
      },
      '/v1/openapi.json': {
        get: {
          summary: 'This description',
          security: [],
          responses: { '200': ok('OpenAPI 3.1') },
        },
      },
    },
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer' } },
      schemas: {
        Sale: {
          type: 'object',
          required: ['posReference', 'lines', 'expectedTotals'],
          additionalProperties: false,
          properties: {
            posReference: str('Your own number for this sale, up to 100 characters'),
            soldAt: {
              type: 'string',
              format: 'date-time',
              description: 'When the sale happened; left out, now',
            },
            customer: {
              type: 'object',
              properties: { name: str(), address: str(), tin: str() },
            },
            lines: {
              type: 'array',
              minItems: 1,
              maxItems: 1000,
              items: {
                type: 'object',
                required: ['productCode', 'qty'],
                properties: {
                  productCode: str(),
                  qty: quantity,
                  unitPrice: quantity,
                  lineDiscount: money,
                },
              },
            },
            discountClaims: {
              type: 'array',
              items: {
                type: 'object',
                required: ['category', 'idType', 'idNumber', 'holderName', 'lineNos'],
                properties: {
                  category: { enum: DISCOUNT_CATEGORIES },
                  idType: str(),
                  idNumber: str(),
                  holderName: str(),
                  childName: str('Required for SP'),
                  lineNos: { type: 'array', items: { type: 'integer', minimum: 1 } },
                  diners: { type: 'integer', description: 'How many shared the meal' },
                },
              },
            },
            expectedTotals: {
              type: 'object',
              required: ['totalAmountDue'],
              description: 'Your totals. More than 0.01 apart from ours is refused.',
              properties: {
                totalAmountDue: money,
                vatAmount: money,
                vatableSales: money,
                vatExemptSales: money,
                zeroRatedSales: money,
              },
            },
            notes: str(),
          },
        },
        Invoice: {
          type: 'object',
          properties: {
            id: uuid,
            status: { enum: ['issued', 'cancelled'] },
            serialNo: str(),
            branchCode: str(),
            posReference: str(),
            saleAt: { type: 'string', format: 'date-time' },
            issuedAt: { type: 'string', format: 'date-time' },
            buyerName: str(),
            totals: { type: 'object', additionalProperties: money },
            eisDocuments: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  transClass: str(),
                  eisUniqueId: str(),
                  status: str('Where it is on the way to BIR'),
                  birReference: str(),
                },
              },
            },
            memos: {
              type: 'array',
              items: {
                type: 'object',
                properties: { id: uuid, serialNo: str(), total: money, status: str() },
              },
            },
          },
        },
        Cancel: {
          type: 'object',
          required: ['reason'],
          properties: { reason: str() },
        },
        CreditMemo: {
          type: 'object',
          required: ['posReference', 'reasonCode', 'reason', 'lines'],
          additionalProperties: false,
          properties: {
            posReference: str('Your own number for this return'),
            reasonCode: { enum: Object.keys(MEMO_REASONS) },
            reason: str(),
            lines: {
              type: 'array',
              description: 'For each line of the invoice: a quantity returned or an amount off',
              items: {
                type: 'object',
                required: ['lineNo'],
                properties: { lineNo: { type: 'integer' }, qty: quantity, amount: money },
              },
            },
            expectedTotal: money,
          },
        },
        Memo: {
          type: 'object',
          properties: {
            id: uuid,
            serialNo: str(),
            invoiceId: uuid,
            posReference: str(),
            total: money,
            status: str(),
          },
        },
        Product: {
          type: 'object',
          properties: {
            code: str(),
            description: str(),
            unit: str(),
            unitPrice: money,
            priceIncludesVat: { type: 'boolean' },
            taxType: { enum: TAX_TYPES },
          },
        },
        Status: {
          type: 'object',
          properties: {
            name: str(),
            version: str(),
            environment: { enum: ['test', 'live'] },
            companyAccess: { enum: ['active', 'read_only', 'closed'] },
            bir: {
              type: 'object',
              properties: { sending: str(), waiting: { type: 'integer' } },
            },
            keyExpiresAt: { type: 'string', format: 'date-time' },
            actions: { type: 'array', items: str() },
          },
        },
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: {
                code: str(),
                message: str(),
                field: { type: ['string', 'null'] },
                requestId: str(),
                totals: {
                  type: 'array',
                  description: 'TOTALS_MISMATCH only',
                  items: {
                    type: 'object',
                    properties: { field: str(), sent: money, computed: money },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}
