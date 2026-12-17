export {
  BirClient,
  checkBaseUrl,
  type BirClientConfig,
  type BirSession,
  type DocResult,
  type InquiryResult,
  type SubmitReceipt,
} from './client.js';
export { BirError, classifyRequestError, classifyResultCode, type Action } from './errors.js';
export { loadSigningKey, signDocument } from './jws.js';
export {
  CORRECTION_CODE,
  buildEDocument,
  type BirEDocument,
  type EDocInput,
  type EDocLine,
} from './payload.js';
export {
  CLOCK_WINDOW_MS,
  MAX_DOCS_PER_SUBMIT,
  MAX_LINES_PER_DOC,
  aesDecrypt,
  aesEncrypt,
  newSubmitId,
  parsePhDatetime,
  phDatetime,
  phIssueDtm,
} from './protocol.js';
export {
  birClientConfig,
  birSettingsFromEnv,
  birUrlFor,
  checkSigningKeyPem,
  type BirEnv,
  type BirSettings,
  type CompanyForBir,
  type CredentialForClient,
} from './settings.js';
