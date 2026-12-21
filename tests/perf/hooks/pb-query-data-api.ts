// pb-query side of the data-* fixtures: the JSVM finders, related data, live metadata, filters, writes and bypasses. Only sources
// whose pb-query/jsvm exports createUnsafeRecords bundle this entry; it keeps every feature_006 fixture. No SDK code runs here: the
// cost of pb-query/sdk is measured in Node by src/sdk-cost.ts.
import { and, asc, collection, dynamicCollection, f, not, or } from "pb-query";
import { compileRecordQuery } from "pb-query/compiler/record";
import { anyEq, anyNe, collectionRef, compileRule, each, eq, gt, gte, jsonPath, length, like, lower, lt, macro, ne, path, strftime, via } from "pb-query/filter";
import { createAuthRecords, createCollections, createRecords, createUnsafeRecords, getField, setField, type JsvmWritableRecord } from "pb-query/jsvm";
import { EVENTS, ITEMS, OWNERS, app } from "./pb-query.js";
import { fixtures as feature } from "./pb-query-feature.js";
import { deletedEventId, itemIds, wideItem, widePatch, type Ctx, type Fixtures } from "./shared.js";
import { COVER, EMAIL, FINGERPRINT, LINKED_IDS, codeOf, guestInfo, itemOf, loadedAt, modified, ownerOf, withSetups } from "./vanilla-data-api.js";

const SUPERUSERS = collection("_superusers", "auth", { id: f.text({ required: true }), email: f.email({ required: true }) });
const EXTERNAL_AUTHS = collection("_externalAuths", "base", { provider: f.text({ required: true }) });
const FILES = collection("pf_files", "base", { id: f.text({ required: true }), title: f.text(), cover: f.file() });
const FILE_VIEWS = collection("pf_file_views", "view", { id: f.text({ required: true }), cover: f.file() });

/** pf_items as code that learns the name and the fields at run time only sees it. */
const DYNAMIC_ITEMS = dynamicCollection("pf_items", "base", ["title", "score"]);

const loaded = (state: unknown, i: number) => loadedAt(state, i) as unknown as JsvmWritableRecord;
const records = (ctx: Ctx) => createRecords(app(ctx));
const relations = [ITEMS.owner, via(EVENTS.item)] as const;

const grammar = () =>
  and(
    gte(ITEMS.score, 10),
    lt(ITEMS.score, 90),
    or(eq(ITEMS.status, "live"), like(ITEMS.title, "Item 1%")),
    not(eq(ITEMS.note, "x")),
    ne(ITEMS.category, "cat1"),
    anyNe(ITEMS.tags, "c"),
    eq(path(ITEMS.owner, OWNERS.tier), 2),
  );
const operands = (code: string) =>
  and(
    eq(lower(ITEMS.code), code),
    gt(length(ITEMS.tags), 0),
    anyEq(each(ITEMS.tags), "b"),
    ne(jsonPath(ITEMS.payload, "label"), "none"),
    eq(strftime("%Y", ITEMS.starts), "2026"),
    lt(ITEMS.starts, macro.now),
    anyEq(collectionRef(OWNERS)(OWNERS.id), ITEMS.owner),
  );
const rule = () => and(eq(ITEMS.active, true), gte(path(ITEMS.owner, OWNERS.tier), 0));
const sorts = () => [ITEMS.score.desc(), asc(lower(ITEMS.title)), ITEMS.id.asc()] as const;
const compiled = (ctx: Ctx, condition: ReturnType<typeof grammar> | ReturnType<typeof operands>) =>
  compileRecordQuery(records(ctx).from(ITEMS).where(condition).orderBy(...sorts()).query as never, "jsvm");

const fixtures: Fixtures = {
  ...feature,
  ...withSetups({
    "data-find-id": (ctx, i) => records(ctx).findById(ITEMS, itemOf(ctx, i)),
    "data-find-id-filter": (ctx, i) => records(ctx).findById(ITEMS, itemOf(ctx, i), ITEMS.score.gte(0), (query) => query.where(ITEMS.rank.gte(0)).orderBy(ITEMS.title.asc())),
    "data-find-ids-20": (ctx, i) => records(ctx).findByIds(ITEMS, itemIds(ctx.scale, 20, i)),
    "data-find-ids-filter": (ctx, i) => records(ctx).findByIds(ITEMS, itemIds(ctx.scale, 20, i), ITEMS.score.gt(20), (query) => query.orderBy(ITEMS.score.desc(), ITEMS.id.asc()).limit(5)),
    "data-find-all": (ctx, i) => records(ctx).findAll(ITEMS, ITEMS.owner.eq(ownerOf(ctx, i + 1)), ITEMS.active.eq(true)),
    "data-find-by-data": (ctx, i) => records(ctx).findFirstByData(ITEMS, ITEMS.code, codeOf(ctx, i)),
    "data-find-first-filter": (ctx, i) => records(ctx).findFirstByFilter(ITEMS, ITEMS.code.eq(codeOf(ctx, i)).and(ITEMS.score.gte(0))),
    "data-find-filter": (ctx, i) => records(ctx).findByFilter(ITEMS, ITEMS.score.gt(i % 50), { orderBy: [ITEMS.score.desc(), ITEMS.id.asc()], limit: 20, offset: 20 }),
    "data-find-partial": (ctx, i) => records(ctx).select(ITEMS.id, ITEMS.title, ITEMS.score).findById(ITEMS, itemOf(ctx, i)),
    "data-find-partial-20": (ctx, i) => records(ctx).select(ITEMS.id, ITEMS.title, ITEMS.score).findByIds(ITEMS, itemIds(ctx.scale, 20, i)),
    "data-count": (ctx, i) => records(ctx).count(ITEMS, ITEMS.owner.eq(ownerOf(ctx, i + 1))),
    "data-find-view-file": (ctx) => records(ctx).findByViewFile(FILE_VIEWS, FILE_VIEWS.cover, COVER),
    "data-find-email": (ctx) => records(ctx).findByEmail(SUPERUSERS, EMAIL),
    "data-find-token": (ctx, _, token) => records(ctx).findByToken(SUPERUSERS, token as string, "auth"),
    "data-expand-1": (ctx, i) => {
      const record = records(ctx).findById(ITEMS, itemOf(ctx, i));
      return [record, Object.keys(records(ctx).expand(ITEMS, record, relations))];
    },
    "data-expand-20": (ctx, i) => {
      const found = records(ctx).findByIds(ITEMS, itemIds(ctx.scale, 20, i));
      return [found, Object.keys(records(ctx).expand(ITEMS, found, relations))];
    },
    "data-query-expand": (ctx, i) =>
      records(ctx)
        .select(ITEMS.id, ITEMS.title)
        .from(ITEMS)
        .where(ITEMS.score.gt(i % 50))
        .expand(ITEMS.owner, { select: [OWNERS.id, OWNERS.name] })
        .orderBy(ITEMS.score.desc(), ITEMS.id.asc())
        .fetchAll({ limit: 20 }),
    "data-dynamic-select": (ctx, i) =>
      records(ctx)
        .select(DYNAMIC_ITEMS.title, DYNAMIC_ITEMS.score)
        .from(DYNAMIC_ITEMS)
        .where(gt(DYNAMIC_ITEMS.score, i % 50))
        .orderBy(DYNAMIC_ITEMS.score.desc(), DYNAMIC_ITEMS.id.asc())
        .fetchAll({ limit: 20 }),
    "data-collection-get": (ctx, i) => [records(ctx).findById(OWNERS, ownerOf(ctx, i)), createCollections(app(ctx)).get(ITEMS)],
    "data-collection-rules": (ctx, i) => {
      const record = records(ctx).findById(ITEMS, itemOf(ctx, i));
      const rules = createCollections(app(ctx)).rules(ITEMS);
      return [rules, records(ctx).canAccess(record, guestInfo(), rules.viewRule)];
    },
    "data-access-rule": (ctx, i) => records(ctx).canAccess(records(ctx).findById(ITEMS, itemOf(ctx, i)), guestInfo(), rule()),
    "data-filter-grammar": (ctx) => records(ctx).findByFilter(ITEMS, grammar(), { orderBy: sorts(), limit: 20 }),
    "data-filter-operands": (ctx, i) => records(ctx).findByFilter(ITEMS, operands(codeOf(ctx, 2 * i).toLowerCase()), { orderBy: sorts(), limit: 20 }),
    "data-fields": (ctx, i) => {
      const record = records(ctx).findById(ITEMS, itemOf(ctx, i));
      setField(record, ITEMS.score, 2, "add");
      setField(record, ITEMS.note, "set");
      return [getField(record, ITEMS.title), getField(record, ITEMS.score), getField(record, ITEMS.active), getField(record, ITEMS.tags), getField(record, ITEMS.payload), getField(record, ITEMS.starts), getField(record, ITEMS.note)];
    },
    "data-build-save": (ctx, i) => {
      const record = records(ctx).build(ITEMS, wideItem(i));
      records(ctx).save(ITEMS, record);
      return record;
    },
    "data-load-save": (ctx, i, state) => {
      const record = loaded(state, i);
      records(ctx).load(ITEMS, record, widePatch(i));
      records(ctx).validate(ITEMS, record);
      records(ctx).save(ITEMS, record);
      return record;
    },
    "data-modifiers": (ctx, i) => records(ctx).update(ITEMS, itemOf(ctx, i), modified, { returning: "none" }),
    "data-delete-id": (ctx, i) => records(ctx).delete(EVENTS, deletedEventId(i)),
    "data-delete-record": (ctx, i, state) => records(ctx).delete(EVENTS, loaded(state, i)),
    "data-unsafe-save": (ctx, i, state) => {
      const record = loaded(state, i);
      record.set("title", "");
      createUnsafeRecords(app(ctx)).saveNoValidate(ITEMS, record);
    },
    "data-unsafe-read": (ctx, i) => {
      const record = records(ctx).findById(ITEMS, itemOf(ctx, i));
      const unsafe = createUnsafeRecords(app(ctx));
      unsafe.hide(ITEMS, record, ITEMS.title, ITEMS.body);
      return [record, unsafe.fieldsData(ITEMS, record), unsafe.getRaw(ITEMS, record, ITEMS.tags)];
    },
    "data-truncate": (ctx) => createUnsafeRecords(app(ctx)).truncate(FILES),
    "data-auth-linked-record": (ctx, _, state) => {
      const auth = createAuthRecords(app(ctx));
      const superuser = state as JsvmWritableRecord;
      return [auth.findAllExternalAuthsByRecord(SUPERUSERS, superuser), auth.findAllMFAsByRecord(SUPERUSERS, superuser), auth.findAllOTPsByRecord(SUPERUSERS, superuser), auth.findAllAuthOriginsByRecord(SUPERUSERS, superuser)];
    },
    "data-auth-linked-collection": (ctx) => {
      const auth = createAuthRecords(app(ctx));
      return [auth.findAllExternalAuthsByCollection(SUPERUSERS), auth.findAllMFAsByCollection(SUPERUSERS), auth.findAllOTPsByCollection(SUPERUSERS), auth.findAllAuthOriginsByCollection(SUPERUSERS)];
    },
    "data-auth-linked-one": (ctx, _, state) => {
      const auth = createAuthRecords(app(ctx));
      return [
        auth.findFirstExternalAuthByExpr(EXTERNAL_AUTHS.provider.eq("oidc")),
        auth.findMFAById(LINKED_IDS.mfa),
        auth.findOTPById(LINKED_IDS.otp),
        auth.findAuthOriginById(LINKED_IDS.origin),
        auth.findAuthOriginByRecordAndFingerprint(SUPERUSERS, state as JsvmWritableRecord, FINGERPRINT),
      ];
    },
    "data-auth-linked-delete": (ctx, _, state) => {
      const auth = createAuthRecords(app(ctx));
      const superuser = state as JsvmWritableRecord;
      auth.deleteAllExternalAuthsByRecord(SUPERUSERS, superuser);
      auth.deleteAllMFAsByRecord(SUPERUSERS, superuser);
      auth.deleteAllOTPsByRecord(SUPERUSERS, superuser);
      auth.deleteAllAuthOriginsByRecord(SUPERUSERS, superuser);
      auth.deleteExpiredMFAs();
      auth.deleteExpiredOTPs();
    },
    "data-filter-grammar~compile": (ctx) => compiled(ctx, grammar()),
    "data-filter-operands~compile": (ctx, i) => compiled(ctx, operands(codeOf(ctx, 2 * i).toLowerCase())),
    "data-access-rule~compile": () => compileRule(ITEMS, "view", rule()),
  }),
};

export { fixtures };
