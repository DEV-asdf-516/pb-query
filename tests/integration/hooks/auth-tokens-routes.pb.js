/* global routerAdd, onMailerSend, onMailerRecordOTPSend, __hooks, require */
// No mail leaves the test server; the password of an OTP is kept for the spec instead.
onMailerSend(() => {});
onMailerRecordOTPSend((e) => {
  e.app.store().set(`pbq_otp:${e.meta.otpId}`, e.meta.password);
});

routerAdd("POST", "/api/pb-query-test/auth-tokens/{kind}", (e) => {
  const { collection, email, newEmail } = e.requestInfo().body;
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const { confirmationToken } = require(`${__hooks}/auth-tokens.js`);
  return e.json(200, { token: confirmationToken(e.app, e.request.pathValue("kind"), collection, email, newEmail) });
});

routerAdd("GET", "/api/pb-query-test/auth-tokens/otp/{id}", (e) => {
  return e.json(200, { password: e.app.store().get(`pbq_otp:${e.request.pathValue("id")}`) || "" });
});
