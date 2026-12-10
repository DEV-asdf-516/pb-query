/**
 * Global names declared by the types.d.ts that PocketBase 0.40.6 generates for JSVM hooks and migrations
 * (top-level `declare var/function/class/namespace` entries, on* hook registrations included), plus `require` and
 * `console`: the JSVM runtime provides both (CommonJS loading and logging) but types.d.ts does not declare them.
 */
export const JSVM_GLOBALS: readonly string[] = [
  "$apis", "$app", "$dbx", "$filepath", "$filesystem", "$http", "$mails", "$os", "$security", "$template",
  "ApiError", "AppleClientSecretCreateForm", "AutodateField", "BadRequestError", "BoolField", "Collection", "Command", "Context",
  "Cookie", "DateField", "DateTime", "DynamicModel", "EditorField", "EmailField", "Field", "FieldsList", "FileField",
  "ForbiddenError", "GeoPointField", "InternalServerError", "JSONField", "MailerMessage", "Middleware", "NotFoundError",
  "NumberField", "PasswordField", "Record", "RecordUpsertForm", "RelationField", "RequestInfo", "SelectField",
  "SubscriptionMessage", "TestEmailSendForm", "TestS3FilesystemForm", "TextField", "Timezone", "TooManyRequestsError",
  "URLField", "UnauthorizedError", "ValidationError", "__hooks", "arrayOf", "cronAdd", "cronRemove", "migrate", "nullArray",
  "nullBool", "nullFloat", "nullInt", "nullObject", "nullString", "readerToString", "routerAdd", "routerUse", "sleep",
  "toBytes", "toString", "unmarshal",
  "require", "console",
  "onBackupCreate", "onBackupRestore", "onBatchRequest", "onBootstrap", "onBootstrapClear",
  "onCollectionAfterCreateError", "onCollectionAfterCreateSuccess", "onCollectionAfterDeleteError",
  "onCollectionAfterDeleteSuccess", "onCollectionAfterUpdateError", "onCollectionAfterUpdateSuccess", "onCollectionCreate",
  "onCollectionCreateExecute", "onCollectionCreateRequest", "onCollectionDelete", "onCollectionDeleteExecute",
  "onCollectionDeleteRequest", "onCollectionUpdate", "onCollectionUpdateExecute", "onCollectionUpdateRequest",
  "onCollectionValidate", "onCollectionViewRequest", "onCollectionsImportRequest", "onCollectionsListRequest",
  "onFileDownloadRequest", "onFileTokenRequest", "onMailerRecordAuthAlertSend", "onMailerRecordEmailChangeSend",
  "onMailerRecordOTPSend", "onMailerRecordPasswordResetSend", "onMailerRecordVerificationSend", "onMailerSend",
  "onModelAfterCreateError", "onModelAfterCreateSuccess", "onModelAfterDeleteError", "onModelAfterDeleteSuccess",
  "onModelAfterUpdateError", "onModelAfterUpdateSuccess", "onModelCreate", "onModelCreateExecute", "onModelDelete",
  "onModelDeleteExecute", "onModelUpdate", "onModelUpdateExecute", "onModelValidate", "onRealtimeConnectRequest",
  "onRealtimeMessageSend", "onRealtimeSubscribeRequest", "onRecordAfterCreateError", "onRecordAfterCreateSuccess",
  "onRecordAfterDeleteError", "onRecordAfterDeleteSuccess", "onRecordAfterUpdateError", "onRecordAfterUpdateSuccess",
  "onRecordAuthRefreshRequest", "onRecordAuthRequest", "onRecordAuthWithOAuth2Request", "onRecordAuthWithOTPRequest",
  "onRecordAuthWithPasswordRequest",
  "onRecordConfirmEmailChangeRequest", "onRecordConfirmPasswordResetRequest", "onRecordConfirmVerificationRequest",
  "onRecordCreate", "onRecordCreateExecute", "onRecordCreateRequest", "onRecordDelete", "onRecordDeleteExecute",
  "onRecordDeleteRequest", "onRecordEnrich", "onRecordRequestEmailChangeRequest", "onRecordRequestOTPRequest",
  "onRecordRequestPasswordResetRequest", "onRecordRequestVerificationRequest", "onRecordUpdate", "onRecordUpdateExecute",
  "onRecordUpdateRequest", "onRecordValidate", "onRecordViewRequest", "onRecordsListRequest", "onSettingsListRequest",
  "onSettingsReload", "onSettingsUpdateRequest", "onTerminate",
];
