/* global onRecordCreateRequest, onRecordUpdateRequest */
// Copies the request-only body field "reason" into the audit field of sdk_notes, so specs can see what hooks received.
function copyReason(e) {
  const reason = e.requestInfo().body.reason;
  if (reason !== undefined) e.record.set("audit", `reason:${reason}`);
  return e.next();
}
onRecordCreateRequest(copyReason, "sdk_notes");
onRecordUpdateRequest(copyReason, "sdk_notes");
