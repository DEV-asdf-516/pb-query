// REQ-001: live collection rules against the published declarations, without casts or type arguments.
import { collection, f, table } from "pb-query";
import { createCollections, type JsvmApp, type LiveCollection, type LiveRule } from "pb-query/jsvm";

const CHARTS = collection("charts", "base", { id: f.text({ required: true }) }, { id: "pbc_charts" });
const USERS = collection("users", "auth", { id: f.text({ required: true }) }, { id: "_pb_users_auth_" });
const STATS = collection("stats", "view", { id: f.text({ required: true }) });

/** The charts call site: null is locked, "" is public, anything else is a condition. */
export function chartsArePublic(app: JsvmApp): boolean {
  return createCollections(app).rules(CHARTS).viewRule === "";
}

export function inTransaction(app: JsvmApp): void {
  app.runInTransaction((txApp) => {
    const rule: string | null = createCollections(txApp).rules(STATS).listRule;
    void rule;
  });
}

export function authRules(app: JsvmApp): LiveRule[] {
  const { listRule, viewRule, createRule, updateRule, deleteRule, authRule, manageRule, mfaRule } = createCollections(app).rules(USERS);
  return [listRule, viewRule, createRule, updateRule, deleteRule, authRule, manageRule, mfaRule];
}

export const live = (app: JsvmApp): LiveCollection => createCollections(app).get(CHARTS);

export function refused(app: JsvmApp): void {
  const collections = createCollections(app);
  // @ts-expect-error: a base collection has no auth rule
  void collections.rules(CHARTS).authRule;
  // @ts-expect-error: a base collection has no manage rule
  void collections.rules(CHARTS).manageRule;
  // @ts-expect-error: a view collection has no MFA rule
  void collections.rules(STATS).mfaRule;
  // @ts-expect-error: a rule can be null
  void collections.rules(CHARTS).viewRule.length;
  // @ts-expect-error: an SQL table has no rules
  collections.rules(table("charts", { id: f.text() }));
}
