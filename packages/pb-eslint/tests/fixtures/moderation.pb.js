onRecordUpdateRequest((e) => {
  const { decide } = require(`${__hooks}/lib/moderate.cjs`);
  let decided;
  e.app.runInTransaction((txApp) => {
    decided = decide(txApp, e.record.id);
    if (decided.kind === "decided") {
      e.app = txApp;
      e.next();
    }
  });
  if (decided.kind === "alreadyReviewed") {
    throw new BadRequestError("already_reviewed");
  }
}, "reviews");
