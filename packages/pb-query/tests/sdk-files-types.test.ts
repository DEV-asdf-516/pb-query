import PocketBase, { type CommonOptions, type FileOptions } from "pocketbase";
import { describe, expectTypeOf, it } from "vitest";
import { path } from "../src/filter.js";
import { alias, collection, f, table, type AnyRecordCollection, type RecordCollection } from "../src/index.js";
import { createFiles, createRecords, type ReadOf, type SdkClient, type SdkFilesClient, type SdkFileUrlOptions } from "../src/sdk.js";

const FIELDS = {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  cover: f.file({ thumbs: ["40x20", "40x20t", "40x20b", "40x20f", "0x20", "40x0"] }),
  documents: f.file({ multi: true }),
  contract: f.file({ protected: true }),
  parent: f.relation("items"),
};
const ITEMS = collection("items", "base", FIELDS, { id: "pbc_items" });
const MANUAL = collection("items", "base", FIELDS);
const OTHERS = collection("others", "base", { id: f.text({ required: true }), cover: f.file() }, { id: "pbc_others" });
const STATS = collection("item_stats", "view", { id: f.text({ required: true }), cover: f.file() }, { id: "pbc_stats" });

declare const pb: PocketBase;
/** The SDK does not export the class; the client creates its instance. */
type FileService = PocketBase["files"];

describe("createFiles types with the installed SDK", () => {
  it("takes a record ID or a response and a file field of the collection [api:sdk.Client.files] [api:sdk.FileService.getURL]", () => {
    // Type-only: never executed.
    const check = async () => {
      const files = createFiles(pb);
      const records = createRecords(pb);
      const item = await records.from(ITEMS).getOne("i1");
      expectTypeOf(files.url(ITEMS, "i1", ITEMS.cover, "a.png")).toEqualTypeOf<string>();
      files.url(ITEMS, item, ITEMS.cover, item.cover);
      for (const name of item.documents) files.url(ITEMS, item, ITEMS.documents, name);
      files.url(ITEMS, await records.select(ITEMS.id, ITEMS.cover).from(ITEMS).getOne("i1"), ITEMS.cover, "a.png");
      files.url(STATS, "i1", STATS.cover, "a.png");
      const I = alias(ITEMS, "i");
      files.url(I, "i1", I.cover, "a.png");
      // @ts-expect-error the response has no id
      files.url(ITEMS, await records.select(ITEMS.cover).from(ITEMS).getOne("i1"), ITEMS.cover, "a.png");
      // @ts-expect-error not a file field
      files.url(ITEMS, item, ITEMS.title, "a.png");
      // @ts-expect-error a field of another collection
      files.url(ITEMS, item, OTHERS.cover, "a.png");
      // @ts-expect-error a field behind a relation
      files.url(ITEMS, item, path(ITEMS.parent, ITEMS.cover), "a.png");
      // @ts-expect-error a field name
      files.url(ITEMS, item, "cover", "a.png");
      // @ts-expect-error one name, not the list of a multiple field
      files.url(ITEMS, item, ITEMS.documents, item.documents);
      // @ts-expect-error an SQL table has no files
      files.url(table("items", FIELDS), item, ITEMS.cover, "a.png");
    };
    void check;
  });

  it("needs the collectionId of the response when the declaration has no ID", () => {
    // Type-only: never executed.
    const check = async (any: AnyRecordCollection) => {
      const files = createFiles(pb);
      const item: ReadOf<typeof MANUAL> = await createRecords(pb).from(MANUAL).getOne("i1");
      files.url(MANUAL, item, MANUAL.cover, item.cover);
      // @ts-expect-error no ID in the declaration or the record
      files.url(MANUAL, "i1", MANUAL.cover, "a.png");
      // @ts-expect-error a selection without collectionId
      files.url(MANUAL, await createRecords(pb).select(MANUAL.id, MANUAL.cover).from(MANUAL).getOne("i1"), MANUAL.cover, "a.png");
      const GENERATED_0_6: RecordCollection<"items", "base", typeof FIELDS> = MANUAL;
      // @ts-expect-error the annotation of a 0.6.0 module declares no ID
      files.url(GENERATED_0_6, "i1", GENERATED_0_6.cover, "a.png");
      // @ts-expect-error the collection may lack an ID
      files.url(any, "i1", ITEMS.cover, "a.png");
    };
    void check;
  });

  it("takes the thumb sizes of the field, download and a token [api:sdk.FileOptions.thumb] [api:sdk.FileOptions.download] [api:sdk.file.thumb-default] [api:sdk.file.thumb-crop] [api:sdk.file.thumb-fit] [api:sdk.file.thumb-resize] [api:sdk.file.download-false] [api:sdk.file.token]", () => {
    expectTypeOf<SdkFileUrlOptions<typeof ITEMS.cover>["thumb"]>().toEqualTypeOf<"100x100" | "40x20" | "40x20t" | "40x20b" | "40x20f" | "0x20" | "40x0" | undefined>();
    expectTypeOf<SdkFileUrlOptions<typeof ITEMS.documents>["thumb"]>().toEqualTypeOf<"100x100" | undefined>();
    // Type-only: never executed.
    const check = async () => {
      const files = createFiles(pb);
      files.url(ITEMS, "i1", ITEMS.cover, "a.png", { thumb: "40x20f", download: false });
      files.url(ITEMS, "i1", ITEMS.documents, "a.png", { thumb: "100x100", download: true });
      files.url(ITEMS, "i1", ITEMS.contract, "a.pdf", { token: await files.token() });
      // @ts-expect-error not a size of the field
      files.url(ITEMS, "i1", ITEMS.cover, "a.png", { thumb: "50x50" });
      // @ts-expect-error the field has no sizes of its own
      files.url(ITEMS, "i1", ITEMS.documents, "a.png", { thumb: "40x20" });
      // @ts-expect-error download is a boolean
      files.url(ITEMS, "i1", ITEMS.cover, "a.png", { download: "yes" });
      // @ts-expect-error an option PocketBase does not read
      files.url(ITEMS, "i1", ITEMS.cover, "a.png", { width: 40 });
    };
    void check;
  });

  it("requests a token with the SDK's own options [api:sdk.FileService.getToken]", () => {
    // Type-only: never executed.
    const check = async (options: CommonOptions) => {
      const files = createFiles(pb);
      expectTypeOf(files.token()).toEqualTypeOf<Promise<string>>();
      await files.token(options);
      await files.token({ requestKey: null, headers: { a: "1" } });
      // @ts-expect-error requestKey is a string or null
      await files.token({ requestKey: 1 });
    };
    void check;
  });

  it("takes FormData as the data of record writes [api:sdk.request.body-form-data]", () => {
    // Type-only: never executed.
    const check = async (form: FormData, params: URLSearchParams) => {
      const records = createRecords(pb);
      expectTypeOf(await records.create(ITEMS, form)).toEqualTypeOf<ReadOf<typeof ITEMS>>();
      expectTypeOf(await records.update(ITEMS, "i1", form, { requestKey: null })).toEqualTypeOf<ReadOf<typeof ITEMS>>();
      expectTypeOf(await records.select(ITEMS.id).from(ITEMS).create(form)).toEqualTypeOf<{ id: string }>();
      expectTypeOf(await records.select(ITEMS.id).from(ITEMS).update("i1", form)).toEqualTypeOf<{ id: string }>();
      // @ts-expect-error not a FormData
      await records.create(ITEMS, params);
      // @ts-expect-error title is still required in plain data
      await records.create(ITEMS, { documents: [] });
      // @ts-expect-error a view takes no writes
      await records.from(STATS).create(form);
    };
    void check;
  });
});

describe("createFiles types with other clients", () => {
  it("needs only the file service, and getToken only for token()", () => {
    // Type-only: never executed.
    const check = (crud: SdkClient, minimal: SdkFilesClient) => {
      createRecords(crud);
      // @ts-expect-error a CRUD client has no file service
      createFiles(crud);
      createFiles(minimal).url(ITEMS, "i1", ITEMS.cover, "a.png");
      const urls = createFiles({ files: { getURL: (record: { id: string }, name: string) => `${record.id}/${name}` } });
      urls.url(ITEMS, "i1", ITEMS.cover, "a.png");
      // @ts-expect-error the client has no getToken
      void urls.token();
    };
    void check;
  });
});

describe("the SDK's own file members next to createFiles", () => {
  it("keeps their types [api:sdk.FileService.getUrl] [api:sdk.FileService.client] [api:sdk.FileService.constructor] [api:sdk.Client.getFileUrl]", () => {
    // Type-only: never executed.
    const check = (options: FileOptions) => {
      createFiles(pb);
      const service: FileService = pb.files;
      expectTypeOf(service.client).toEqualTypeOf<PocketBase>();
      expectTypeOf(service.getUrl({ id: "i1" }, "a.png", options)).toEqualTypeOf<string>();
      expectTypeOf(pb.getFileUrl({ id: "i1" }, "a.png", options)).toEqualTypeOf<string>();
      expectTypeOf(new PocketBase("http://pb.test").files).toEqualTypeOf<FileService>();
    };
    void check;
  });
});
