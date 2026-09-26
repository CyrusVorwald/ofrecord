/** Development adapters: the local profile's ports (docs/deployment-profiles.md). */
export {
  type LocalDocumentProcessingOptions,
  localDocumentProcessing,
} from "./document-processing.ts";
export {
  contentTypeFor,
  type LocalFolderSourceOptions,
  localFolderSource,
} from "./folder-source.ts";
export { type LocalKmsOptions, localKms, secretEnvName, secretNamePattern } from "./kms.ts";
export {
  type MailpitAddress,
  type MailpitMessage,
  type MailpitOptions,
  type MailpitSummary,
  mailpitEmail,
  mailpitInbox,
} from "./mailpit.ts";
export { type LocalStorageOptions, localStorage } from "./storage.ts";
